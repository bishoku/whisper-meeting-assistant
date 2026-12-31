//! Interleave microphone (left) and system audio (right) on a 16 kHz clock.
use crate::{
    state::{AudioChannel, RecordingSession},
    Result, WhisperError,
};
use std::{collections::VecDeque, time::Instant};

const RATE: usize = 16000;
pub(crate) fn frame_time(origin: Instant, end: Instant) -> usize {
    (end.saturating_duration_since(origin).as_micros() * RATE as u128 / 1_000_000) as usize
}

#[derive(Default)]
pub(crate) struct Stereo {
    tracks: [VecDeque<i16>; 2],
    written: usize,
    started: [bool; 2],
}
impl Stereo {
    fn queue(&mut self, channel: AudioChannel, data: &[f32], end: usize) {
        let id = usize::from(channel == AudioChannel::System);
        let track = &mut self.tracks[id];
        let cursor = self.written + track.len();
        let observed = end.saturating_sub(data.len());
        // Use sample counts during normal callback jitter. Re-anchor after a
        // missing source or a gap, without playing late data twice.
        let start =
            if self.started[id] && cursor.abs_diff(observed) < RATE / 10 {
                cursor
            } else {
                observed
            };
        self.started[id] = true;
        track.extend(std::iter::repeat_n(0, start.saturating_sub(cursor)));
        track.extend(
            data.iter()
                .skip(cursor.saturating_sub(start))
                .copied()
                .map(pcm),
        );
    }
    fn ready(&self, flush: bool) -> usize {
        let [a, b] = self.tracks.each_ref().map(VecDeque::len);
        if flush {
            a.max(b)
        } else {
            a.min(b).max(a.max(b).saturating_sub(RATE))
        }
    }
    fn pop(&mut self) -> [i16; 2] {
        self.written += 1;
        self.tracks
            .each_mut()
            .map(|t| t.pop_front().unwrap_or_default())
    }
}
fn pcm(x: f32) -> i16 {
    (x.clamp(-1., 1.) * i16::MAX as f32) as i16
}
fn wav_error(e: hound::Error) -> WhisperError {
    WhisperError::InferenceFailed(format!("WAV write error: {e}"))
}
impl RecordingSession {
    pub(crate) fn write_audio(
        &mut self,
        channel: AudioChannel,
        data: &[f32],
        end: Instant,
    ) -> Result<()> {
        let before = self.sample_count;
        if let Some(stereo) = self.stereo.as_mut() {
            stereo.queue(channel, data, frame_time(self.started_at, end));
            self.drain_stereo(false)?;
        } else {
            for &v in data {
                self.writer.write_sample(pcm(v)).map_err(wav_error)?;
                self.sample_count += 1;
            }
        }
        // Checkpoint the WAV header so an interrupted session remains readable.
        if before / 80_000 != self.sample_count / 80_000 {
            self.writer.flush().map_err(wav_error)?;
        }
        Ok(())
    }
    pub(crate) fn drain_stereo(&mut self, flush: bool) -> Result<()> {
        if let Some(stereo) = self.stereo.as_mut() {
            for _ in 0..stereo.ready(flush) {
                for v in stereo.pop() {
                    self.writer.write_sample(v).map_err(wav_error)?;
                }
                self.sample_count += 1;
            }
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use AudioChannel::*;
    #[test]
    fn checkpoint_is_readable_before_recording_finishes() {
        let path = std::env::temp_dir().join(format!("wma-checkpoint-{}.wav", std::process::id()));
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut session = RecordingSession {
            file_path: path.clone(),
            writer: hound::WavWriter::create(&path, spec).unwrap(),
            sample_count: 0,
            stereo: None,
            write_error: None,
            started_at: Instant::now(),
        };
        session.write_audio(Mic, &vec![0.5; 80001], Instant::now()).unwrap();
        assert_eq!(hound::WavReader::open(&path).unwrap().duration(), 80001);
        session.write_audio(Mic, &[0.25; 2], Instant::now()).unwrap();
        session.writer.finalize().unwrap();
        assert_eq!(hound::WavReader::open(&path).unwrap().duration(), 80003);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn interleaves_a_minute_without_doubling_duration() {
        let mut s = Stereo::default();
        for i in 1..=300 {
            s.queue(System, &[-1.; 3200], 3200 * i);
            s.queue(Mic, &[1.; 3200], 3200 * i);
            for _ in 0..s.ready(false) {
                assert_eq!(s.pop(), [32767, -32767]);
            }
        }
        assert_eq!(s.written, 60 * RATE);
        assert_eq!(s.ready(true), 0);
    }
    #[test]
    fn delayed_channel_gaps_and_tail() {
        let mut s = Stereo::default();
        s.queue(Mic, &[1.; 4], 4);
        s.queue(System, &[-1.; 2], 5);
        assert_eq!(s.ready(false), 4);
        for _ in 0..3 {
            assert_eq!(s.pop(), [32767, 0]);
        }
        assert_eq!(s.pop(), [32767, -32767]);
        assert_eq!(s.ready(true), 1);
        assert_eq!(s.pop(), [0, -32767]);
        s.queue(System, &[1.; 2], RATE * 2);
        assert_eq!(s.ready(false), RATE - 5);
    }
}
