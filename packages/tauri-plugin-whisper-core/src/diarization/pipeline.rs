use super::sortformer::{History, Sortformer};
use crate::error::Result;
use std::path::Path;

#[derive(Debug, Clone)]
pub struct SpeakerSegment {
    pub speaker_id: usize,
    pub start_ms: i64,
    pub end_ms: i64,
    pub confidence: f32,
}

/// Implementations receive continuous 16 kHz mono PCM. Return a speaker slot
/// for each completed 10 ms frame, or -1 for silence. Empty input may flush.
pub trait StreamingDiarizer: Send {
    fn reset(&mut self);
    fn push(&mut self, pcm: &[f32], finish: bool) -> Result<Vec<i8>>;
}

enum Engine {
    Sortformer {
        model: Box<Sortformer>,
        live: History,
    },
    Continuous {
        model: Box<dyn StreamingDiarizer>,
        timeline: Timeline,
    },
}

#[derive(Default)]
struct Timeline {
    frames: usize,
    turns: std::collections::VecDeque<SpeakerSegment>,
}

impl Timeline {
    fn append(&mut self, labels: &[i8]) {
        for &label in labels {
            let start_ms = self.frames as i64 * 10;
            self.frames += 1;
            if label < 0 {
                continue;
            }
            let speaker_id = label as usize;
            if let Some(last) = self
                .turns
                .back_mut()
                .filter(|last| last.end_ms == start_ms && last.speaker_id == speaker_id)
            {
                last.end_ms += 10;
            } else {
                self.turns.push_back(SpeakerSegment {
                    speaker_id,
                    start_ms,
                    end_ms: start_ms + 10,
                    confidence: 1.0,
                });
            }
        }
    }

    fn interval(&self, start: i64, end: i64) -> Vec<SpeakerSegment> {
        self.turns
            .iter()
            .filter(|t| t.end_ms > start && t.start_ms < end)
            .map(|t| SpeakerSegment {
                start_ms: t.start_ms.max(start) - start,
                end_ms: t.end_ms.min(end) - start,
                ..t.clone()
            })
            .collect()
    }
}

pub struct DiarizationPipeline(Engine);

impl DiarizationPipeline {
    pub fn new(dir: &Path) -> Result<Self> {
        Ok(Self(Engine::Sortformer {
            model: Box::new(Sortformer::load(dir)?),
            live: History::default(),
        }))
    }

    pub fn streaming(model: impl StreamingDiarizer + 'static) -> Self {
        Self(Engine::Continuous {
            model: Box::new(model),
            timeline: Timeline::default(),
        })
    }

    pub fn reset(&mut self) {
        match &mut self.0 {
            Engine::Sortformer { live, .. } => *live = History::default(),
            Engine::Continuous { model, timeline } => {
                model.reset();
                *timeline = Timeline::default();
            }
        }
    }

    // Absolute decoder time, independent of the recorder clock. Keep more
    // history than the 32 s decoder window plus the streaming lookahead.
    pub fn feed(&mut self, pcm: &[f32], finish: bool) -> Result<Option<i64>> {
        let Engine::Continuous { model, timeline } = &mut self.0 else {
            return Ok(None);
        };
        let labels = model.push(pcm, finish)?;
        timeline.append(&labels);
        let ready = timeline.frames as i64 * 10;
        while timeline
            .turns
            .front()
            .is_some_and(|turn| turn.end_ms < ready - 40_000)
        {
            timeline.turns.pop_front();
        }
        Ok(Some(ready))
    }

    pub fn interval(&self, start: i64, end: i64) -> Option<Vec<SpeakerSegment>> {
        match &self.0 {
            Engine::Continuous { timeline, .. } => Some(timeline.interval(start, end)),
            _ => None,
        }
    }

    pub fn diarize(&mut self, pcm: &[f32]) -> Result<Vec<SpeakerSegment>> {
        match &mut self.0 {
            Engine::Sortformer { model, live } => model.run(pcm, live),
            Engine::Continuous { .. } => self.diarize_meeting(pcm),
        }
    }

    pub fn diarize_meeting(&mut self, pcm: &[f32]) -> Result<Vec<SpeakerSegment>> {
        self.diarize_with_progress(pcm, |_| true)
    }

    pub(crate) fn diarize_with_progress(
        &mut self,
        pcm: &[f32],
        progress: impl Fn(f64) -> bool,
    ) -> Result<Vec<SpeakerSegment>> {
        match &mut self.0 {
            Engine::Sortformer { model, .. } => model.run(pcm, &mut History::default()),
            Engine::Continuous { model, .. } => {
                model.reset();
                let mut full = Timeline::default();
                for (i, chunk) in pcm.chunks(16000).enumerate() {
                    if !progress(100.0 * (i * 16000) as f64 / pcm.len() as f64) {
                        return Err(crate::WhisperError::InferenceFailed("Cancelled".into()));
                    }
                    full.append(&model.push(chunk, false)?);
                }
                full.append(&model.push(&[], true)?);
                Ok(full.interval(0, pcm.len().div_ceil(16) as i64))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeline_keeps_silence_and_clips_to_local_time() {
        let mut timeline = Timeline::default();
        timeline.append(&[7, 7, -1, 7]);
        timeline.append(&[7, 0, 0]);
        let turns = timeline.interval(5, 65);
        let times: Vec<_> = turns
            .iter()
            .map(|t| (t.speaker_id, t.start_ms, t.end_ms))
            .collect();
        assert_eq!(times, [(7, 0, 15), (7, 25, 45), (0, 45, 60)]);
        assert!(timeline.interval(20, 30).is_empty());
    }

    // Point SORTFORMER_FIXTURES at a 16 kHz PCM16 test set with aba.wav
    // (A 11s, B 6s, A 11s) and three.wav (A B C B A C).
    #[test]
    #[ignore = "requires the two local ONNX files and synthesized speech"]
    fn sortformer_live_and_batch() {
        let dir = std::env::var("SORTFORMER_DIR").unwrap();
        let fixtures = std::env::var("SORTFORMER_FIXTURES").unwrap();
        let read = |name: &str| {
            hound::WavReader::open(Path::new(&fixtures).join(name))
                .unwrap()
                .samples::<i16>()
                .map(|x| x.unwrap() as f32 / 32768.)
                .collect::<Vec<_>>()
        };
        let mut pipe = DiarizationPipeline::new(Path::new(&dir)).unwrap();
        assert!(pipe.diarize(&[]).unwrap().is_empty());
        assert!(pipe.diarize(&[0.; 16000]).unwrap().is_empty());
        pipe.reset();
        let aba = read("aba.wav");
        let mut live = vec![];
        for piece in aba.chunks(16000 * 4) {
            live.extend(
                pipe.diarize(piece)
                    .unwrap()
                    .into_iter()
                    .map(|s| s.speaker_id),
            );
        }
        live.dedup();
        assert_eq!(live, [0, 1, 0]);
        let three = read("three.wav");
        let turns = pipe.diarize_meeting(&three.repeat(7)).unwrap();
        assert!(turns.windows(2).all(|w| w[0].end_ms <= w[1].start_ms));
        for repeat in 0..7 {
            for (t, id) in [
                (2000, 0),
                (6000, 1),
                (9500, 2),
                (13000, 1),
                (16000, 0),
                (19500, 2),
            ] {
                let t = t + (repeat * three.len() / 16) as i64;
                assert_eq!(
                    turns
                        .iter()
                        .find(|s| s.start_ms <= t && t < s.end_ms)
                        .map(|s| s.speaker_id),
                    Some(id),
                    "at {t} ms"
                );
            }
        }
        pipe.reset();
        let first = pipe.diarize(&aba[11500 * 16..17000 * 16]).unwrap();
        assert_eq!(first[0].speaker_id, 0);
    }
}
