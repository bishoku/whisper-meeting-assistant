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

/// Model sessions can be reused, but speaker slots only belong to one meeting.
pub struct DiarizationPipeline {
    model: Sortformer,
    live: History,
}
impl DiarizationPipeline {
    pub fn new(dir: &Path) -> Result<Self> {
        Ok(Self {
            model: Sortformer::load(dir)?,
            live: History::default(),
        })
    }
    pub fn reset(&mut self) {
        self.live = History::default();
    }
    /// Live timestamps are relative to the submitted audio, like ASR words.
    pub fn diarize(&mut self, pcm: &[f32]) -> Result<Vec<SpeakerSegment>> {
        self.model.run(pcm, &mut self.live)
    }
    pub fn diarize_meeting(&mut self, pcm: &[f32]) -> Result<Vec<SpeakerSegment>> {
        self.model.run(pcm, &mut History::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
