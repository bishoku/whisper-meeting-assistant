//! Batch transcription worker for pre-recorded audio files.
//!
//! This module implements the "record-then-transcribe" pipeline:
//! 1. Read a WAV file (16 kHz, mono, i16) into memory.
//! 2. Split into overlapping windows (default: 5-minute windows with 5s overlap)
//!    to keep peak RAM under control even for very long recordings.
//! 3. Transcribe each window with the selected speech backend.
//! 4. Run Sortformer with a fresh speaker cache for this recording.
//! 5. Merge STT segments with diarization segments and emit the final transcript.
//!
//! Progress events (`whisper-recording-transcribe-progress`) are emitted after
//! each window so the frontend can show a progress bar.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[cfg(any(feature = "diarization", feature = "vad"))]
use log::warn;
use log::{error, info};
use tauri::{AppHandle, Emitter, Runtime};

use crate::asr_backend::AsrBackend;
use crate::error::{Result, WhisperError};
use crate::state::RecordingTranscribeProgressPayload;

// ── Constants ────────────────────────────────────────────────────────────────

/// Sample rate expected throughout the pipeline.
const SAMPLE_RATE: u32 = 16_000;

/// Window size in seconds for chunked STT inference.
const WINDOW_SECS: usize = 300; // 5 minutes
/// Overlap between consecutive windows to avoid cutting words at boundaries.
const OVERLAP_SECS: usize = 5;

// ── Public output types ───────────────────────────────────────────────────────

/// A single segment in the final recording transcript.
#[derive(Debug, Clone, serde::Serialize)]
pub struct RecordingTranscriptSegment {
    /// Speaker label, e.g. "speaker_1", "speaker_2", …
    pub speaker_id: String,
    pub text: String,
    /// Offset from the start of the recording, in milliseconds.
    pub start_ms: i64,
    pub end_ms: i64,
}

/// The complete transcript returned by `transcribe_recording`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct RecordingTranscript {
    pub segments: Vec<RecordingTranscriptSegment>,
    /// Total duration of the source recording in milliseconds.
    pub duration_ms: u64,
    /// Wall-clock time spent in transcription, in milliseconds.
    pub processing_time_ms: u64,
    /// Number of distinct speakers detected.
    pub num_speakers: usize,
}

use crate::asr_backend::TranscriptSegment;

// ── Main entry point ──────────────────────────────────────────────────────────

/// Read `wav_path`, transcribe and optionally diarize, return transcript.
///
/// This function is **synchronous** and is intended to be called from a dedicated
/// `tokio::task::spawn_blocking` block so it doesn't block the async runtime.
pub fn run_batch_transcription<R: Runtime>(
    wav_path: &Path,
    language: Option<&str>,
    backend: Arc<Mutex<Option<Box<dyn AsrBackend>>>>,
    #[cfg(feature = "diarization")] diarization: Arc<
        Mutex<Option<crate::diarization::pipeline::DiarizationPipeline>>,
    >,
    #[cfg(feature = "vad")] vad_model_path: Option<String>,
    app_handle: &AppHandle<R>,
) -> Result<RecordingTranscript> {
    let wall_start = Instant::now();
    info!(
        "recording_worker: starting batch transcription of {:?}",
        wav_path
    );

    // ── 1. Load WAV file ──────────────────────────────────────────────────────
    let (all_samples, mic) = read_wav_as_f32(wav_path)?;
    transcribe_samples(
        &all_samples,
        mic.as_deref(),
        language,
        backend,
        #[cfg(feature = "diarization")]
        diarization,
        #[cfg(feature = "vad")]
        vad_model_path,
        wall_start,
        WINDOW_SECS,
        &|event| {
            if let BatchProgress::Speech(p) = event {
                let _ = app_handle.emit("whisper-core-recording-transcribe-progress", p);
            }
            true
        },
    )
}

pub enum BatchProgress {
    Speech(RecordingTranscribeProgressPayload),
    Speakers(f64),
}

/// Mono, 16 kHz. Returning false cancels at a window or speaker chunk boundary.
pub fn transcribe_import(
    samples: &[f32],
    language: &str,
    state: &crate::WhisperPluginState,
    progress: &dyn Fn(BatchProgress) -> bool,
) -> Result<RecordingTranscript> {
    transcribe_samples(
        samples,
        None,
        Some(language),
        state.backend.clone(),
        #[cfg(feature = "diarization")]
        state.diarization.clone(),
        #[cfg(feature = "vad")]
        state.vad_model_path.lock().unwrap().clone(),
        Instant::now(),
        30,
        progress,
    )
}

#[allow(clippy::too_many_arguments)]
fn transcribe_samples(
    all_samples: &[f32],
    mic: Option<&[f32]>,
    language: Option<&str>,
    backend: Arc<Mutex<Option<Box<dyn AsrBackend>>>>,
    #[cfg(feature = "diarization")] diarization: Arc<
        Mutex<Option<crate::diarization::pipeline::DiarizationPipeline>>,
    >,
    #[cfg(feature = "vad")] vad_model_path: Option<String>,
    wall_start: Instant,
    window_secs: usize,
    progress: &dyn Fn(BatchProgress) -> bool,
) -> Result<RecordingTranscript> {
    let total_samples = all_samples.len();
    let duration_ms = (total_samples as f64 / SAMPLE_RATE as f64 * 1000.0) as u64;
    info!(
        "recording_worker: loaded {} samples ({:.1}s)",
        total_samples,
        duration_ms as f64 / 1000.0
    );

    if total_samples == 0 {
        return Ok(RecordingTranscript {
            segments: vec![],
            duration_ms: 0,
            processing_time_ms: 0,
            num_speakers: 0,
        });
    }

    // Only app-generated dual recordings have channel semantics. Ordinary
    // stereo imports retain the historical downmix behaviour.
    let tracks = if mic.is_some() { 2 } else { 1 };
    let raw_segments = transcribe_track(
        all_samples,
        language,
        &backend,
        #[cfg(feature = "vad")]
        &vad_model_path,
        progress,
        window_secs,
        0,
        tracks,
    )?;
    let mic_segments = match mic {
        Some(samples) => transcribe_track(
            samples,
            language,
            &backend,
            #[cfg(feature = "vad")]
            &vad_model_path,
            progress,
            window_secs,
            1,
            tracks,
        )?,
        None => Vec::new(),
    };

    // If we have no text at all, return early.
    if raw_segments.is_empty() && mic_segments.is_empty() {
        return Ok(RecordingTranscript {
            segments: vec![],
            duration_ms,
            processing_time_ms: wall_start.elapsed().as_millis() as u64,
            num_speakers: 0,
        });
    }

    // ── 3. Global batch diarization ───────────────────────────────────────────
    // Analyze only the remote track, preserving the known microphone identity.
    #[cfg(feature = "diarization")]
    let final_segments = {
        let mut diar_guard = diarization.lock().expect("diarization mutex poisoned");
        if let Some(pipeline) = diar_guard.as_mut() {
            match pipeline
                .diarize_with_progress(all_samples, |pct| progress(BatchProgress::Speakers(pct)))
            {
                Ok(speaker_segs) => {
                    info!(
                        "recording_worker: diarization returned {} speaker segments",
                        speaker_segs.len()
                    );
                    merge_stt_with_diarization(&raw_segments, &speaker_segs)
                }
                Err(e) => {
                    warn!("recording_worker: diarization failed ({e}), falling back to no-speaker labels");
                    raw_segments
                        .into_iter()
                        .map(|s| RecordingTranscriptSegment {
                            speaker_id: "speaker_unknown".into(),
                            text: s.text,
                            start_ms: s.start_ms,
                            end_ms: s.end_ms,
                        })
                        .collect()
                }
            }
        } else {
            // Diarization not loaded — label everything as speaker_unknown.
            raw_segments
                .into_iter()
                .map(|s| RecordingTranscriptSegment {
                    speaker_id: "speaker_unknown".into(),
                    text: s.text,
                    start_ms: s.start_ms,
                    end_ms: s.end_ms,
                })
                .collect()
        }
    };

    #[cfg(not(feature = "diarization"))]
    let final_segments: Vec<RecordingTranscriptSegment> = raw_segments
        .into_iter()
        .map(|s| RecordingTranscriptSegment {
            speaker_id: "speaker_unknown".into(),
            text: s.text,
            start_ms: s.start_ms,
            end_ms: s.end_ms,
        })
        .collect();

    let mut final_segments = final_segments;
    final_segments.extend(
        mic_segments
            .into_iter()
            .map(|s| RecordingTranscriptSegment {
                speaker_id: "Sen".into(),
                text: s.text,
                start_ms: s.start_ms,
                end_ms: s.end_ms,
            }),
    );
    final_segments.sort_by_key(|s| s.start_ms);
    let num_speakers = {
        let mut ids: Vec<&str> = final_segments
            .iter()
            .map(|s| s.speaker_id.as_str())
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids.len()
    };

    let processing_time_ms = wall_start.elapsed().as_millis() as u64;
    info!(
        "recording_worker: done. {} segments, {} speakers, {:.1}s processing time",
        final_segments.len(),
        num_speakers,
        processing_time_ms as f64 / 1000.0
    );

    Ok(RecordingTranscript {
        segments: final_segments,
        duration_ms,
        processing_time_ms,
        num_speakers,
    })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Each overlapping window owns only the words on its side of the midpoint.
fn keep_window(seg: &mut TranscriptSegment, lo: i64, hi: i64) -> bool {
    let inside = |a: i64, b: i64| (lo..hi).contains(&(a + (b - a) / 2));
    if seg.words.is_empty() {
        return inside(seg.start_ms, seg.end_ms);
    }
    let count = seg.words.len();
    seg.words.retain(|w| inside(w.start_ms, w.end_ms));
    if seg.words.is_empty() {
        return false;
    }
    if count != seg.words.len() {
        seg.start_ms = seg.words[0].start_ms;
        seg.end_ms = seg.words.last().unwrap().end_ms;
        seg.text = seg
            .words
            .iter()
            .map(|w| w.text.as_str())
            .collect::<String>()
            .trim()
            .to_owned();
    }
    true
}

fn transcribe_track(
    all_samples: &[f32],
    language: Option<&str>,
    backend: &Arc<Mutex<Option<Box<dyn AsrBackend>>>>,
    #[cfg(feature = "vad")] vad_model_path: &Option<String>,
    progress: &dyn Fn(BatchProgress) -> bool,
    window_secs: usize,
    track: usize,
    tracks: usize,
) -> Result<Vec<TranscriptSegment>> {
    let total_samples = all_samples.len();
    let duration_ms = (total_samples / 16) as u64;
    let window_samples = window_secs * SAMPLE_RATE as usize;
    let overlap_samples = OVERLAP_SECS * SAMPLE_RATE as usize;
    let step_samples = window_samples - overlap_samples;

    let mut raw_segments: Vec<TranscriptSegment> = Vec::new();
    let mut window_start = 0usize;
    let mut window_idx = 0usize;

    // Pre-initialize VAD for speech filtering within each window.
    // If VAD is unavailable we still transcribe the full window (slower but correct).
    #[cfg(feature = "vad")]
    let mut vad = vad_model_path.as_ref().and_then(|path| {
        crate::vad::SileroVad::new(path)
            .map_err(|e| warn!("VAD: {e}"))
            .ok()
    });

    while window_start < total_samples {
        let window_end = (window_start + window_samples).min(total_samples);
        let window = &all_samples[window_start..window_end];

        let offset_ms = (window_start as f64 / SAMPLE_RATE as f64 * 1000.0) as i64;

        #[cfg(feature = "vad")]
        let utterances = {
            if let Some(v) = vad.as_mut() {
                v.reset();
            }
            extract_speech_utterances(window, vad.as_mut())
        };
        // TinyASR performs its own segmentation, including quiet interjections.
        #[cfg(not(feature = "vad"))]
        let utterances = [Utterance {
            start: 0,
            end: window.len(),
        }];

        for utterance in &utterances {
            let uttr_samples = &window[utterance.start..utterance.end];
            let uttr_offset_ms =
                offset_ms + (utterance.start as f64 / SAMPLE_RATE as f64 * 1000.0) as i64;

            let segs = {
                let mut guard = backend.lock().expect("backend mutex poisoned");
                let b = match guard.as_mut() {
                    Some(b) => b,
                    None => {
                        error!("recording_worker: no backend loaded");
                        return Err(WhisperError::ModelNotLoaded);
                    }
                };
                b.transcribe_advanced(
                    uttr_samples,
                    language,
                    crate::asr_backend::DecodingStrategy::BeamSearch { beam_size: 3 },
                    None,
                )?
            };

            for mut seg in segs {
                if seg.text.trim().is_empty() {
                    continue;
                }
                seg.start_ms += uttr_offset_ms;
                seg.end_ms += uttr_offset_ms;
                for word in &mut seg.words {
                    word.start_ms += uttr_offset_ms;
                    word.end_ms += uttr_offset_ms;
                }
                // Keep the original text if a tokenizer lost characters or timestamps.
                if seg
                    .words
                    .iter()
                    .any(|w| w.start_ms < uttr_offset_ms || w.end_ms < w.start_ms)
                    || seg
                        .words
                        .iter()
                        .map(|w| w.text.as_str())
                        .collect::<String>()
                        .trim()
                        != seg.text.trim()
                {
                    seg.words.clear();
                }
                let lo = if window_start == 0 {
                    0
                } else {
                    offset_ms + OVERLAP_SECS as i64 * 500
                };
                let hi = if window_end == total_samples {
                    i64::MAX
                } else {
                    window_end as i64 / 16 - OVERLAP_SECS as i64 * 500
                };
                if keep_window(&mut seg, lo, hi) {
                    raw_segments.push(seg);
                }
            }
        }

        // Emit progress event
        let processed_ms = (window_end as f64 / SAMPLE_RATE as f64 * 1000.0) as u64;
        let fraction = (processed_ms as f64 / duration_ms.max(1) as f64).min(1.);
        let percent = (track as f64 + fraction) * 100. / tracks as f64;
        let processed_ms = (duration_ms as f64 * percent / 100.) as u64;
        if !progress(BatchProgress::Speech(RecordingTranscribeProgressPayload {
            processed_ms,
            total_ms: duration_ms,
            percent,
        })) {
            return Err(WhisperError::InferenceFailed("Cancelled".into()));
        }

        window_idx += 1;
        if window_end == total_samples {
            break;
        }
        window_start += step_samples;
    }

    info!(
        "recording_worker: STT done — {} raw segments from {} windows",
        raw_segments.len(),
        window_idx
    );

    Ok(raw_segments)
}

fn read_wav_as_f32(path: &Path) -> Result<(Vec<f32>, Option<Vec<f32>>)> {
    let mut reader = hound::WavReader::open(path)
        .map_err(|e| WhisperError::InferenceFailed(format!("Cannot open WAV: {e}")))?;

    let spec = reader.spec();
    info!(
        "recording_worker: WAV spec — {}Hz, {} ch, {} bits, {:?}",
        spec.sample_rate, spec.channels, spec.bits_per_sample, spec.sample_format
    );

    if spec.sample_rate != SAMPLE_RATE || !matches!(spec.channels, 1 | 2) {
        return Err(WhisperError::InferenceFailed(
            "Expected 16 kHz mono or stereo PCM".into(),
        ));
    }
    let samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Int => match spec.bits_per_sample {
            16 => reader
                .samples::<i16>()
                .filter_map(|s| s.ok())
                .map(|s| s as f32 / i16::MAX as f32)
                .collect(),
            32 => reader
                .samples::<i32>()
                .filter_map(|s| s.ok())
                .map(|s| s as f32 / i32::MAX as f32)
                .collect(),
            bits => {
                return Err(WhisperError::InferenceFailed(format!(
                    "Unsupported WAV bit depth: {bits}"
                )))
            }
        },
        hound::SampleFormat::Float => reader.samples::<f32>().filter_map(|s| s.ok()).collect(),
    };

    if spec.channels == 1 {
        return Ok((samples, None));
    }
    if path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("recording_dual_"))
    {
        let (mic, remote) = samples.chunks_exact(2).map(|s| (s[0], s[1])).unzip();
        Ok((remote, Some(mic)))
    } else {
        Ok((
            samples
                .chunks_exact(2)
                .map(|s| (s[0] + s[1]) * 0.5)
                .collect(),
            None,
        ))
    }
}

/// A speech utterance within a window (sample indices, relative to window start).
struct Utterance {
    start: usize,
    end: usize,
}

#[cfg(feature = "vad")]
/// Extract speech regions from `window` using Silero VAD with sentence-boundary hang-over (~704ms),
/// or return the whole window as a single utterance if VAD is not loaded.
fn extract_speech_utterances(
    window: &[f32],
    vad: Option<&mut crate::vad::SileroVad>,
) -> Vec<Utterance> {
    let Some(vad) = vad else {
        return vec![Utterance {
            start: 0,
            end: window.len(),
        }];
    };

    const FRAME_SIZE: usize = 512; // 32ms at 16kHz
    const THRESHOLD: f32 = 0.40;
    const NEG_THRESHOLD: f32 = 0.25;
    const MIN_SPEECH_FRAMES: usize = 3; // ~96ms speech onset
    const MIN_SILENCE_FRAMES: usize = 22; // ~704ms silence (natural sentence boundary)
    const MAX_UTTERANCE_SAMPLES: usize = 16_000 * 20; // 20s max continuous utterance
    const PADDING_FRAMES: usize = 4; // 128ms padding around speech

    let mut utterances: Vec<Utterance> = Vec::new();
    let mut is_speaking = false;
    let mut speech_start_frame = 0;
    let mut speech_frames = 0;
    let mut silence_frames = 0;

    let n_frames = window.len() / FRAME_SIZE;
    for i in 0..n_frames {
        let frame = &window[i * FRAME_SIZE..(i + 1) * FRAME_SIZE];
        let Ok(prob) = vad.predict(frame) else {
            // If the optional plugin filter fails, pass the original window through.
            return vec![Utterance {
                start: 0,
                end: window.len(),
            }];
        };

        if prob >= THRESHOLD {
            speech_frames += 1;
            silence_frames = 0;

            if !is_speaking && speech_frames >= MIN_SPEECH_FRAMES {
                is_speaking = true;
                // Include pre-speech padding so onset consonants are never clipped
                speech_start_frame = i.saturating_sub(speech_frames + PADDING_FRAMES);
            }
        } else if prob < NEG_THRESHOLD {
            silence_frames += 1;
            speech_frames = 0;

            if is_speaking && silence_frames >= MIN_SILENCE_FRAMES {
                is_speaking = false;
                // Include post-speech padding (up to end of speech, not full trailing silence)
                let speech_end_frame =
                    (i.saturating_sub(silence_frames) + PADDING_FRAMES).min(n_frames);
                let start = speech_start_frame * FRAME_SIZE;
                let end = (speech_end_frame * FRAME_SIZE).min(window.len());

                // Utterance must be at least 400ms
                if end.saturating_sub(start) >= 6400 {
                    utterances.push(Utterance { start, end });
                }
            }
        } else {
            // Ambiguous prob between 0.25 and 0.40: keep previous state
            if is_speaking {
                silence_frames = 0;
            }
        }

        // Split long continuous speech if utterance exceeds 20 seconds
        if is_speaking {
            let current_len = (i - speech_start_frame) * FRAME_SIZE;
            if current_len >= MAX_UTTERANCE_SAMPLES {
                let start = speech_start_frame * FRAME_SIZE;
                let end = ((i + PADDING_FRAMES).min(n_frames) * FRAME_SIZE).min(window.len());
                if end > start {
                    utterances.push(Utterance { start, end });
                }
                speech_start_frame = i;
                silence_frames = 0;
            }
        }
    }

    // Flush last utterance if speaking at the end of the window
    if is_speaking {
        let start = speech_start_frame * FRAME_SIZE;
        let end = window.len();
        if end.saturating_sub(start) >= 6400 {
            utterances.push(Utterance { start, end });
        }
    }

    if utterances.is_empty() {
        // Fallback: full window
        vec![Utterance {
            start: 0,
            end: window.len(),
        }]
    } else {
        utterances
    }
}

// ── STT + Diarization merger ──────────────────────────────────────────────────

/// Preserve speaker changes inside a single utterance using the same alignment as live mode.
#[cfg(feature = "diarization")]
fn merge_stt_with_diarization(
    stt: &[TranscriptSegment],
    diar: &[crate::diarization::pipeline::SpeakerSegment],
) -> Vec<RecordingTranscriptSegment> {
    crate::diarization::merger::merge(stt, diar)
        .into_iter()
        .map(|seg| RecordingTranscriptSegment {
            speaker_id: seg.speaker_id,
            text: seg.text,
            start_ms: seg.start_ms,
            end_ms: seg.end_ms,
        })
        .collect()
}

#[cfg(all(test, feature = "diarization"))]
#[test]
fn offline_turn_change_within_one_sentence() {
    use crate::{diarization::pipeline::SpeakerSegment, TranscriptWord};
    let stt = [TranscriptSegment {
        text: "Hazır mı? Evet.".into(),
        start_ms: 5000,
        end_ms: 7000,
        language: None,
        words: vec![
            TranscriptWord {
                text: "Hazır mı?".into(),
                start_ms: 5000,
                end_ms: 6000,
            },
            TranscriptWord {
                text: " Evet.".into(),
                start_ms: 6000,
                end_ms: 7000,
            },
        ],
    }];
    let turns = [
        SpeakerSegment {
            speaker_id: 3,
            start_ms: 5000,
            end_ms: 6000,
            confidence: 1.,
        },
        SpeakerSegment {
            speaker_id: 4,
            start_ms: 6000,
            end_ms: 7000,
            confidence: 1.,
        },
    ];
    let out = merge_stt_with_diarization(&stt, &turns);
    assert_eq!(out.len(), 2);
    assert_eq!(out[0].speaker_id, "speaker_3");
    assert_eq!(out[1].speaker_id, "speaker_4");
    assert_eq!(out[1].text, "Evet.");
    assert_eq!(
        merge_stt_with_diarization(&stt, &[])[0].speaker_id,
        "speaker_unknown"
    );
}

#[test]
fn windows_share_no_words() {
    let mut first = TranscriptSegment {
        text: "Biri iki".into(),
        language: None,
        start_ms: 90,
        end_ms: 120,
        words: vec![
            crate::TranscriptWord {
                text: "Biri".into(),
                start_ms: 90,
                end_ms: 100,
            },
            crate::TranscriptWord {
                text: " iki".into(),
                start_ms: 100,
                end_ms: 120,
            },
        ],
    };
    let mut second = first.clone();
    assert!(keep_window(&mut first, 0, 100));
    assert!(keep_window(&mut second, 100, 200));
    assert_eq!((first.text.as_str(), second.text.as_str()), ("Biri", "iki"));
}

#[test]
fn dual_wav_roundtrip_preserves_source_time_and_identity() {
    use crate::state::{AudioChannel, RecordingSession};
    use std::time::Duration;
    let file_path =
        std::env::temp_dir().join(format!("recording_dual_test_{}.wav", std::process::id()));
    let writer = hound::WavWriter::create(
        &file_path,
        hound::WavSpec {
            channels: 2,
            sample_rate: 16000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    let started_at = Instant::now();
    let mut session = RecordingSession {
        file_path: file_path.clone(),
        writer,
        sample_count: 0,
        started_at,
        stereo: Some(Default::default()),
        write_error: None,
    };
    for i in 1..=60 {
        let end = started_at + Duration::from_secs(i);
        session
            .write_audio(AudioChannel::Mic, &[1.; 16000], end)
            .unwrap();
        if i > 1 {
            session
                .write_audio(AudioChannel::System, &[-1.; 16000], end)
                .unwrap();
        }
    }
    session.drain_stereo(true).unwrap();
    assert_eq!(session.sample_count, 60 * 16000);
    session.writer.finalize().unwrap();
    let (remote, mic) = read_wav_as_f32(&file_path).unwrap();
    std::fs::remove_file(file_path).unwrap();
    let mic = mic.unwrap();
    assert_eq!(remote.len(), 960000);
    assert_eq!(mic.len(), remote.len());
    assert!(mic.iter().all(|&x| x == 1.));
    assert!(remote[..16000].iter().all(|&x| x == 0.));
    assert!(remote[16000..].iter().all(|&x| x == -1.));
}
