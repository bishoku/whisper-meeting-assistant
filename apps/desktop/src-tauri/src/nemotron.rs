use std::{
    ffi::{c_char, c_void, CString},
    path::Path,
    ptr::NonNull,
};
use tauri_plugin_whisper_core::{
    diarization::pipeline::{DiarizationPipeline, StreamingDiarizer},
    Result, WhisperError,
};

extern "C" {
    fn meeting_nemotron_new(path: *const c_char) -> *mut c_void;
    fn meeting_nemotron_reset(handle: *mut c_void);
    fn meeting_nemotron_free(handle: *mut c_void);
    fn meeting_nemotron_push(
        handle: *mut c_void,
        samples: *const f32,
        count: usize,
        finish: i32,
        labels: *mut i8,
        capacity: usize,
    ) -> isize;
}

struct Nemotron {
    handle: NonNull<c_void>,
    finished: bool,
    unlabelled_samples: usize,
}

// SAFETY: the retained Swift instance has no thread affinity. Every access is
// exclusive through &mut self, behind the plugin's existing pipeline mutex.
unsafe impl Send for Nemotron {}

impl Drop for Nemotron {
    fn drop(&mut self) {
        unsafe { meeting_nemotron_free(self.handle.as_ptr()) }
    }
}

pub fn load(dir: &Path) -> Result<DiarizationPipeline> {
    let path = CString::new(dir.as_os_str().as_encoded_bytes())
        .map_err(|_| WhisperError::ModelLoadFailed("Nemotron path".into()))?;
    let handle = NonNull::new(unsafe { meeting_nemotron_new(path.as_ptr()) })
        .ok_or_else(|| WhisperError::ModelLoadFailed("Nemotron 3 Fast32 CoreML".into()))?;
    Ok(DiarizationPipeline::streaming(Nemotron {
        handle,
        finished: false,
        unlabelled_samples: 0,
    }))
}

impl StreamingDiarizer for Nemotron {
    fn reset(&mut self) {
        unsafe { meeting_nemotron_reset(self.handle.as_ptr()) }
        self.finished = false;
        self.unlabelled_samples = 0;
    }
    fn push(&mut self, pcm: &[f32], finish: bool) -> Result<Vec<i8>> {
        if self.finished {
            return Err(WhisperError::InferenceFailed(
                "Nemotron stream closed".into(),
            ));
        }
        // 288 buffered frames plus the new audio and two frames of rounding.
        let mut labels = Vec::<i8>::with_capacity(pcm.len().div_ceil(160) + 290);
        let count = unsafe {
            meeting_nemotron_push(
                self.handle.as_ptr(),
                pcm.as_ptr(),
                pcm.len(),
                i32::from(finish),
                labels.as_mut_ptr(),
                labels.capacity(),
            )
        };
        self.finished = finish || count < 0;
        if count < 0 || count as usize > labels.capacity() {
            return Err(WhisperError::InferenceFailed("Nemotron 3 CoreML".into()));
        }
        // SAFETY: the synchronous bridge wrote precisely count labels and
        // does not retain either buffer.
        unsafe { labels.set_len(count as usize) };
        // Center-padded mel extraction may return an extra frame at EOF.
        self.unlabelled_samples += pcm.len();
        if finish {
            labels.truncate(self.unlabelled_samples.div_ceil(160));
        }
        self.unlabelled_samples = self.unlabelled_samples.saturating_sub(labels.len() * 160);
        Ok(labels)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packaged() -> DiarizationPipeline {
        load(&Path::new(&std::env::var("PACKAGED_RESOURCES").unwrap()).join("nemotron")).unwrap()
    }

    #[test]
    #[ignore = "requires PACKAGED_RESOURCES on macOS"]
    fn packaged_stream() {
        let mut pipe = packaged();
        for n in [40, 5, 0] {
            pipe.reset();
            for i in 0..n {
                let ready = pipe.feed(&[0.; 1600], false).unwrap().unwrap();
                if i == 39 {
                    assert_eq!(ready, 2560);
                }
            }
            let end = pipe.feed(&[], true).unwrap().unwrap();
            assert!((end - 100 * n).abs() <= 10, "end={end} n={n}");
        }
    }

    #[test]
    #[ignore = "requires PACKAGED_RESOURCES and an eight-speaker PCM16 mono 16 kHz NEMOTRON_TEST_PCM"]
    fn eight_speakers() {
        let mut pipe = packaged();
        let data = std::fs::read(std::env::var("NEMOTRON_TEST_PCM").unwrap()).unwrap();
        let samples: Vec<_> = data
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.)
            .collect();
        let mut live = [0i64; 8];
        let mut start = 0;
        for pcm in samples.chunks(1600).chain(std::iter::once(&[][..])) {
            let end = pipe.feed(pcm, pcm.is_empty()).unwrap().unwrap();
            if end > start {
                for turn in pipe.interval(start, end).unwrap() {
                    live[turn.speaker_id] += turn.end_ms - turn.start_ms;
                }
                start = end;
            }
        }
        let mut batch = [0i64; 8];
        for turn in pipe.diarize_meeting(&samples).unwrap() {
            batch[turn.speaker_id] += turn.end_ms - turn.start_ms;
        }
        eprintln!("live={live:?} batch={batch:?}");
        assert!(live.iter().chain(&batch).all(|&ms| ms > 2000));
        assert_eq!(start, samples.len().div_ceil(160) as i64 * 10);
    }
}
