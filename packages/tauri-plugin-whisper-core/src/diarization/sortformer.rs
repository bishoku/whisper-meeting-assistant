//! Native inference for the two-graph Streaming Sortformer 4spk v2.1 export.
use super::pipeline::SpeakerSegment;
use crate::error::{Result, WhisperError};
use ort::{session::Session, value::Tensor};
use std::path::Path;

const FRAME: usize = 1280; // 8 mel frames at 16 kHz
const CHUNK: usize = 340;
const RIGHT: usize = 40;
const FIFO: usize = 40;
const CACHE: usize = 188;
const DIM: usize = 512;
pub(super) const SLOTS: usize = 4;

pub(super) fn session(path: &Path) -> Result<Session> {
    let err = |e: String| WhisperError::ModelLoadFailed(format!("{}: {e}", path.display()));
    Session::builder()
        .map_err(|e| err(e.to_string()))?
        .with_intra_threads(4)
        .map_err(|e| err(e.to_string()))?
        .commit_from_file(path)
        .map_err(|e| err(e.to_string()))
}

pub(super) struct Sortformer {
    mel: Session,
    step: Session,
}

#[derive(Default)]
pub(super) struct History {
    cache: Vec<f32>,
    fifo: Vec<f32>,
    labels: Vec<f32>,
}

impl History {
    // Keep recent frames in order. Compress older frames by retaining confident
    // examples from each slot in chronological order, including quieter speakers.
    fn update(&mut self, scores: &[f32], embeddings: &[f32]) {
        let history = self.labels.len();
        self.labels
            .extend_from_slice(&scores[history..history + embeddings.len() / DIM * SLOTS]);
        let mut all = std::mem::take(&mut self.cache);
        all.append(&mut self.fifo);
        all.extend_from_slice(embeddings);
        let older = (all.len() / DIM).saturating_sub(FIFO);
        self.fifo = all.split_off(older * DIM);
        if older <= CACHE {
            self.cache = all;
            return;
        }
        // Sortformer numbers people by first appearance. Keep the original
        // slot order across compactions, with silence between speaker blocks.
        const BLOCK: usize = CACHE / SLOTS;
        const SILENCE: usize = 3;
        let mut groups: [Vec<(usize, f32)>; SLOTS] = Default::default();
        let mut silence = vec![0.; DIM];
        let mut n = 0;
        for (i, row) in self.labels.chunks_exact(SLOTS).take(older).enumerate() {
            let (slot, p) = winner(row);
            let sum = row.iter().sum::<f32>();
            if p > 0.25 {
                groups[slot].push((i, p - (sum - p)));
            } else if sum < 0.2 {
                n += 1;
                for (v, x) in silence.iter_mut().zip(&all[i * DIM..(i + 1) * DIM]) {
                    *v += x;
                }
            }
        }
        if n > 0 {
            for v in &mut silence {
                *v /= n as f32;
            }
        }
        let mut labels = Vec::with_capacity((CACHE + FIFO) * SLOTS);
        self.cache = Vec::with_capacity(CACHE * DIM);
        for group in &mut groups {
            group.sort_by(|a, b| b.1.total_cmp(&a.1));
            group.truncate(BLOCK - SILENCE);
            group.sort_by_key(|x| x.0);
            for &(i, _) in group.iter() {
                self.cache.extend_from_slice(&all[i * DIM..(i + 1) * DIM]);
                labels.extend_from_slice(&self.labels[i * SLOTS..(i + 1) * SLOTS]);
            }
            for _ in group.len()..BLOCK {
                self.cache.extend_from_slice(&silence);
                labels.extend_from_slice(&[0.; SLOTS]);
            }
        }
        labels.extend_from_slice(&self.labels[older * SLOTS..]);
        self.labels = labels;
    }
}

fn winner(row: &[f32]) -> (usize, f32) {
    row.iter()
        .copied()
        .enumerate()
        .fold((0, 0.), |best, x| if x.1 > best.1 { x } else { best })
}

impl Sortformer {
    pub(super) fn load(dir: &Path) -> Result<Self> {
        Ok(Self {
            mel: session(&dir.join("sortformer-mel.onnx"))?,
            step: session(&dir.join("sortformer-step.onnx"))?,
        })
    }
    pub(super) fn run(
        &mut self,
        audio: &[f32],
        history: &mut History,
    ) -> Result<Vec<SpeakerSegment>> {
        let mut turns: Vec<SpeakerSegment> = Vec::new();
        let err = |e: String| WhisperError::InferenceFailed(format!("Sortformer: {e}"));
        for start in (0..audio.len()).step_by(CHUNK * FRAME) {
            let source = &audio[start..audio.len().min(start + (CHUNK + RIGHT) * FRAME)];
            let count = source.len().div_ceil(FRAME).min(CHUNK);
            let mut padded = source.to_vec();
            // Give a truncated last word 800 ms of right context. Do not
            // include this synthetic silence in the cache or output timeline.
            padded.resize(
                (source.len().div_ceil(FRAME) + 10).min(CHUNK + RIGHT) * FRAME,
                0.,
            );
            let input =
                Tensor::from_array(([1, padded.len()], padded)).map_err(|e| err(e.to_string()))?;
            let outputs = self
                .mel
                .run(ort::inputs!["audio"=>input])
                .map_err(|e| err(e.to_string()))?;
            let (shape, mel) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| err(e.to_string()))?;
            if shape.len() != 3 || shape[0] != 1 || shape[1] != 128 || shape[2] <= 0 {
                return Err(err("invalid mel shape".into()));
            }
            let n = shape[2] as usize;
            let mut data = Vec::with_capacity(mel.len());
            for t in 0..n {
                for k in 0..128 {
                    data.push(mel[k * n + t]);
                }
            }
            let chunk = Tensor::from_array(([1, n, 128], data)).map_err(|e| err(e.to_string()))?;
            let lengths =
                Tensor::from_array(([1], vec![n as i64])).map_err(|e| err(e.to_string()))?;
            let state = |v: &Vec<f32>| {
                Tensor::from_array(([1, v.len() / DIM, DIM], v.clone()))
                    .map_err(|e| err(e.to_string()))
            };
            let past = (history.cache.len() + history.fifo.len()) / DIM;
            let out = self
                .step
                .run(ort::inputs!["chunk"=>chunk,"chunk_lengths"=>lengths,
                "spkcache"=>state(&history.cache)?,"fifo"=>state(&history.fifo)?])
                .map_err(|e| err(e.to_string()))?;
            let (_, scores) = out[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| err(e.to_string()))?;
            let (_, emb) = out[1]
                .try_extract_tensor::<f32>()
                .map_err(|e| err(e.to_string()))?;
            if scores.len() < (past + count) * SLOTS || emb.len() < count * DIM {
                return Err(err("incomplete step output".into()));
            }
            for (i, row) in scores[past * SLOTS..]
                .chunks_exact(SLOTS)
                .take(count)
                .enumerate()
            {
                let (speaker_id, confidence) = winner(row);
                let from = start + i * FRAME;
                let start_ms = (from / 16) as i64;
                let end_ms = ((from + FRAME).min(audio.len()) / 16) as i64;
                if confidence <= 0.5 || end_ms <= start_ms {
                    continue;
                }
                if let Some(prev) = turns
                    .last_mut()
                    .filter(|t| t.end_ms == start_ms && t.speaker_id == speaker_id)
                {
                    prev.end_ms = end_ms;
                    prev.confidence = prev.confidence.min(confidence);
                } else {
                    turns.push(SpeakerSegment {
                        speaker_id,
                        start_ms,
                        end_ms,
                        confidence,
                    });
                }
            }
            // Right context belongs to the next call; never commit it twice.
            history.update(scores, &emb[..count * DIM]);
        }
        Ok(turns)
    }
}

#[test]
fn history_retains_rare_speakers_and_bounds_memory() {
    let mut h = History::default();
    let mut scores = vec![0.; CHUNK * SLOTS];
    for i in 0..CHUNK {
        scores[i * SLOTS + i.min(3)] = 0.9;
    }
    let emb: Vec<_> = (0..CHUNK * DIM).map(|i| (i / DIM) as f32).collect();
    h.update(&scores, &emb);
    assert_eq!(h.fifo.len(), FIFO * DIM);
    assert_eq!(h.fifo[0], 300.);
    assert!(h.cache.len() <= CACHE * DIM);
    assert_eq!(h.cache[DIM * 2 * (CACHE / SLOTS)], 2.);
}
