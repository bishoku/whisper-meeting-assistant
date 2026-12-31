//! Tauri commands exposed to the frontend (and to other backend modules).

use std::sync::{mpsc, Arc};

use log::info;
use tauri::{command, AppHandle, Manager, Runtime, State};

#[cfg(feature = "whisper")]
use crate::{asr_backend::AsrBackend, backends};
use crate::error::{Result, WhisperError};
use crate::state::{AudioContext, AudioMessage, StreamHandle, WhisperPluginState, RecordingSession};
use crate::worker;


// ──────────────────────────────────────────────────────────────────────
// load_model
// ──────────────────────────────────────────────────────────────────────

#[cfg(not(feature = "whisper"))]
#[command]
pub fn load_model() -> Result<()> {
    Err(WhisperError::ModelLoadFailed("Whisper support is disabled".into()))
}

#[cfg(feature = "whisper")]
#[command]
pub fn load_model(
    model_path: String,
    use_gpu: bool,
    backend: Option<String>,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    let backend_name = backend.as_deref().unwrap_or("whisper");
    info!("stt: loading model with backend '{backend_name}' from {model_path}");

    let mut asr: Box<dyn AsrBackend> = match backend_name {
        #[cfg(feature = "whisper")]
        "whisper" => Box::new(backends::whisper::WhisperBackend::default()),
        other => {
            return Err(WhisperError::ModelLoadFailed(format!("Unknown backend: {other}")));
        }
    };

    asr.load(std::path::Path::new(&model_path), use_gpu)?;

    let mut backend_guard = state.backend.lock().expect("backend mutex poisoned");
    *backend_guard = Some(asr);

    info!("stt: model loaded successfully via '{backend_name}'");
    Ok(())
}

#[command]
pub async fn load_diarization_model(
    model_dir: Option<String>,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    #[cfg(feature = "diarization")]
    {
        use crate::diarization::pipeline::DiarizationPipeline;
        let pipeline = match model_dir.filter(|dir| !dir.is_empty()) {
            Some(dir) => Some(tauri::async_runtime::spawn_blocking(move ||
                DiarizationPipeline::new(std::path::Path::new(&dir))
            ).await.map_err(|e| WhisperError::ModelLoadFailed(e.to_string()))??),
            None => None,
        };
        *state.diarization.lock().expect("diarization mutex poisoned") = pipeline;
        Ok(())
    }
    #[cfg(not(feature = "diarization"))]
    {
        let _ = (model_dir, state);
        Err(WhisperError::ModelLoadFailed("diarization feature not compiled".into()))
    }
}

// ──────────────────────────────────────────────────────────────────────
// start_stream
// ──────────────────────────────────────────────────────────────────────

#[command]
pub fn start_stream<R: Runtime>(
    context: Option<AudioContext>,
    state: State<'_, WhisperPluginState>,
    app_handle: AppHandle<R>,
) -> Result<()> {
    let mut stream_guard = state.stream.lock().expect("stream mutex poisoned");
    if stream_guard.is_some() {
        return Err(WhisperError::StreamAlreadyActive);
    }
    {
        let backend_guard = state.backend.lock().expect("backend mutex poisoned");
        if backend_guard.is_none() {
            return Err(WhisperError::ModelNotLoaded);
        }
    }
    let (sender, receiver) = mpsc::channel::<AudioMessage>();
    let backend_arc = Arc::clone(&state.backend);
    #[cfg(feature = "diarization")]
    let diarization_arc = {
        if let Some(pipe) = state.diarization.lock().expect("diarization mutex poisoned").as_mut() {
            pipe.reset();
        }
        Arc::clone(&state.diarization)
    };
    #[cfg(feature = "vad")]
    let vad_model_path = state.vad_model_path.lock().unwrap().clone();
    let recording_arc = Arc::clone(&state.recording);

    let handle = std::thread::Builder::new()
        .name("stt-worker".into())
        .spawn(move || {
            worker::run_worker(
                receiver, 
                backend_arc, 
                app_handle, 
                context,
                #[cfg(feature = "diarization")]
                diarization_arc,
                #[cfg(feature = "vad")]
                vad_model_path,
                recording_arc,
            );
        })
        .map_err(|e| WhisperError::InferenceFailed(format!("Failed to spawn worker: {e}")))?;
    *stream_guard = Some(StreamHandle {
        sender,
        worker: Some(handle),
    });
    info!("stt: stream started");
    Ok(())
}

// ──────────────────────────────────────────────────────────────────────
// push_audio_chunk
// ──────────────────────────────────────────────────────────────────────

/// Pushes raw PCM f32 samples (16 kHz, mono) into the active stream, tagged with its source channel.
///
/// This command returns immediately — it never blocks the UI thread.
/// The audio data is sent to the background worker via the MPSC channel.
#[command]
pub fn push_audio_chunk(
    pcm_data: Vec<f32>,
    channel: Option<crate::state::AudioChannel>,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    let stream_guard = state.stream.lock().expect("stream mutex poisoned");
    let stream = stream_guard.as_ref().ok_or(WhisperError::StreamNotActive)?;

    stream
        .sender
        .send(AudioMessage::Chunk {
            data: pcm_data,
            channel: channel.unwrap_or_default(),
        })
        .map_err(|e| WhisperError::ChannelSendFailed(e.to_string()))?;

    Ok(())
}

// ──────────────────────────────────────────────────────────────────────
// stop_stream
// ──────────────────────────────────────────────────────────────────────

/// Sends a `Stop` signal to the worker and waits for it to finish.
///
/// After this call, the stream handle is cleared and a new stream can be
/// started.
#[command]
pub fn stop_stream(state: State<'_, WhisperPluginState>) -> Result<()> {

    let mut stream_guard = state.stream.lock().expect("stream mutex poisoned");
    let mut stream = stream_guard.take().ok_or(WhisperError::StreamNotActive)?;

    // Send the stop signal (ignore error if worker already gone).
    let _ = stream.sender.send(AudioMessage::Stop);

    // Wait for the worker to finish.
    if let Some(handle) = stream.worker.take() {
        let _ = handle.join();
    }

    info!("whisper: stream stopped");
    Ok(())
}

// ──────────────────────────────────────────────────────────────────────
// list_backends
// ──────────────────────────────────────────────────────────────────────

#[command]
#[allow(clippy::vec_init_then_push)]
pub fn list_backends() -> Vec<String> {
    vec![#[cfg(feature = "whisper")] "whisper".to_string()]
}

// ──────────────────────────────────────────────────────────────────────
// download_model
// ──────────────────────────────────────────────────────────────────────

/// Downloads a standard Whisper model from HuggingFace.
///
/// # Arguments
/// * `model_id` — one of: `tiny`, `tiny.en`, `base`, `base.en`, `small`,
///   `small.en`, `medium`, `medium.en`, `large-v1`, `large-v2`, `large-v3`,
///   `large-v3-turbo`.
///
/// Emits `whisper-download-progress` events during the download.
/// Returns the absolute path to the downloaded model file.
#[command]
pub async fn download_model<R: Runtime>(
    model_id: String,
    app_handle: AppHandle<R>,
) -> Result<String> {
    if !cfg!(feature = "whisper") {
        return Err(WhisperError::DownloadFailed("Whisper support is disabled".into()));
    }
    let models_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| WhisperError::DownloadFailed(format!("Cannot resolve app data dir: {e}")))?
        .join("whisper-models");

    crate::download::download_model(&model_id, models_dir, &app_handle).await
}



#[command]
pub async fn download_diarization_models<R: Runtime>(
    app_handle: AppHandle<R>,
) -> Result<String> {
    let models_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| WhisperError::DownloadFailed(format!("Cannot resolve app data dir: {e}")))?
        .join("whisper-models");

    crate::download::download_diarization_models(models_dir, &app_handle).await
}

// ──────────────────────────────────────────────────────────────────────
// ScreenCaptureKit commands (macOS 15+, feature = "screencapturekit")
// ──────────────────────────────────────────────────────────────────────

/// Check if screen capture permission is granted.
#[command]
pub fn check_screen_capture_permission() -> bool {
    crate::sck::has_screen_capture_permission()
}

/// Request screen capture permission via macOS system dialog.
#[command]
pub fn request_screen_capture_permission() -> bool {
    crate::sck::request_screen_capture_permission()
}

/// Returns all running apps that SCK can capture audio from.
/// Meeting apps (Teams, Zoom, etc.) are sorted to the top.
#[command]
pub async fn list_capturable_apps() -> Result<Vec<crate::sck::CapturableApp>> {
    tauri::async_runtime::spawn_blocking(crate::sck::list_capturable_apps)
        .await.map_err(|e| WhisperError::InferenceFailed(e.to_string()))?
        .map_err(WhisperError::InferenceFailed)
}

/// Start capturing system audio from `bundle_id` + microphone via ScreenCaptureKit.
/// The audio is fed into the active whisper stream, same as microphone capture.
#[command]
pub fn start_sck_capture(
    bundle_id: String,
    capture_mic: Option<bool>,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    #[cfg(feature = "screencapturekit")]
    {
        let guard = state.stream.lock().unwrap();
        let sender = guard
            .as_ref()
            .map(|s| s.sender.clone())
            .ok_or(WhisperError::ModelNotLoaded)?;
        drop(guard);

        let handle = crate::sck::start_sck_capture(&bundle_id, capture_mic.unwrap_or(false), sender)
            .map_err(WhisperError::InferenceFailed)?;

        *state.sck_handle.lock().unwrap() = Some(handle);
        Ok(())
    }
    #[cfg(not(feature = "screencapturekit"))]
    {
        let _ = (bundle_id, capture_mic, state);
        Err(WhisperError::InferenceFailed(
            "screencapturekit feature not enabled".into(),
        ))
    }
}

/// Stop SCK capture.
#[command]
pub fn stop_sck_capture(state: State<'_, WhisperPluginState>) -> Result<()> {
    #[cfg(feature = "screencapturekit")]
    {
        if let Some(handle) = state.sck_handle.lock().unwrap().take() {
            handle.stop();
        }
    }
    let _ = state;
    Ok(())
}

// ──────────────────────────────────────────────────────────────────────
// Silero VAD commands
// ──────────────────────────────────────────────────────────────────────

#[cfg(feature = "vad")]
/// Configures or loads the Silero VAD ONNX model path.
/// Pass `None` or `null` to disable VAD and fallback to continuous streaming.
#[command]
pub fn load_vad_model(
    model_path: Option<String>,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    info!("vad: configuring VAD model path: {model_path:?}");
    *state.vad_model_path.lock().unwrap() = model_path;
    Ok(())
}

#[cfg(feature = "vad")]
/// Downloads the Silero VAD ONNX model (~2.3 MB) from official source.
#[command]
pub async fn download_silero_vad_model<R: Runtime>(
    app_handle: AppHandle<R>,
) -> Result<String> {
    let models_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| WhisperError::DownloadFailed(format!("Cannot resolve app data dir: {e}")))?
        .join("whisper-models");

    crate::download::download_silero_vad_model(models_dir, &app_handle).await
}

// ──────────────────────────────────────────────────────────────────────
// Model Discovery command
// ──────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DownloadedWhisperModel {
    pub id: String,
    pub path: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DownloadedModelsInfo {
    pub whisper_models: Vec<DownloadedWhisperModel>,
    #[cfg(feature = "vad")]
    pub vad_model_path: Option<String>,
    pub diarization_model_dir: Option<String>,
}

/// Discovers models that have already been downloaded to the app data directory.
#[command]
pub async fn get_downloaded_models<R: Runtime>(
    app_handle: AppHandle<R>,
) -> Result<DownloadedModelsInfo> {
    let models_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| WhisperError::DownloadFailed(format!("Cannot resolve app data dir: {e}")))?
        .join("whisper-models");

    let mut whisper_models = Vec::new();
    #[cfg(feature = "vad")]
    let mut vad_model_path = None;
    let mut diarization_model_dir = None;

    if models_dir.exists() {
        if let Ok(mut entries) = tokio::fs::read_dir(&models_dir).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let fname = entry.file_name().to_string_lossy().into_owned();
                let full_path = entry.path().to_string_lossy().into_owned();
                #[cfg(feature = "vad")]
                if fname == "silero_vad.onnx" {
                    vad_model_path = Some(full_path);
                    continue;
                }
                if fname == "sortformer-step.onnx" {
                    if crate::download::sortformer_ready(&models_dir) {
                        diarization_model_dir = Some(models_dir.to_string_lossy().into_owned());
                    }
                } else if cfg!(feature = "whisper") && fname.starts_with("ggml-") && fname.ends_with(".bin") {
                    let model_id = fname
                        .trim_start_matches("ggml-")
                        .trim_end_matches(".bin")
                        .to_string();
                    whisper_models.push(DownloadedWhisperModel {
                        id: model_id,
                        path: full_path,
                    });
                }
            }
        }
    }

    Ok(DownloadedModelsInfo {
        whisper_models,
        #[cfg(feature = "vad")]
        vad_model_path,
        diarization_model_dir,
    })
}


// ══════════════════════════════════════════════════════════════════════
// RECORD-THEN-TRANSCRIBE API
// ══════════════════════════════════════════════════════════════════════
// These commands are completely independent of the live-stream commands
// above.  Both can be active simultaneously (e.g. record to disk while
// also streaming real-time transcription to the UI).

// ──────────────────────────────────────────────────────────────────────
// Recording metadata types
// ──────────────────────────────────────────────────────────────────────

/// Metadata about a saved recording file.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RecordingInfo {
    /// Absolute path to the .wav file.
    pub path: String,
    /// Duration of the recording in milliseconds.
    pub duration_ms: u64,
    /// File size in bytes.
    pub size_bytes: u64,
    /// Unix timestamp (seconds) when the file was last modified.
    pub created_at: u64,
}

// ──────────────────────────────────────────────────────────────────────
// start_recording
// ──────────────────────────────────────────────────────────────────────

/// Start recording PCM audio to a WAV file on disk.
///
/// The file is written as 16 kHz, mono, i16 PCM WAV — the native format
/// expected by Whisper — so no conversion is needed at transcription time.
///
/// `output_path`: optional absolute path for the `.wav` file.
/// If omitted, a timestamped file is created in `<app_data>/recordings/`.
///
/// Returns the absolute path to the file being written.
#[command]
pub fn start_recording<R: Runtime>(
    output_path: Option<String>,
    dual_channel: Option<bool>,
    state: State<'_, WhisperPluginState>,
    app_handle: AppHandle<R>,
) -> Result<String> {
    let dual = dual_channel.unwrap_or(false);
    let mut guard = state.recording.lock().expect("recording mutex poisoned");
    if guard.is_some() {
        return Err(WhisperError::InferenceFailed(
            "A recording is already active. Call stop_recording first.".into(),
        ));
    }

    // Determine output path.
    let file_path = if let Some(p) = output_path.filter(|s| !s.trim().is_empty()) {
        std::path::PathBuf::from(p)
    } else {
        let recordings_dir = app_handle
            .path()
            .app_data_dir()
            .map_err(|e| WhisperError::InferenceFailed(format!("Cannot resolve app data dir: {e}")))?
            .join("recordings");
        std::fs::create_dir_all(&recordings_dir)?;
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let prefix = if dual { "recording_dual" } else { "recording" };
        recordings_dir.join(format!("{prefix}_{ts}.wav"))
    };

    // Ensure parent directory exists.
    if let Some(parent) = file_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let spec = hound::WavSpec {
        channels: if dual { 2 } else { 1 },
        sample_rate: 16_000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };

    let writer = hound::WavWriter::create(&file_path, spec)
        .map_err(|e| WhisperError::InferenceFailed(format!("Cannot create WAV file: {e}")))?;

    let path_str = file_path.to_string_lossy().into_owned();
    *guard = Some(RecordingSession {
        file_path,
        writer,
        sample_count: 0,
        stereo: dual.then(Default::default),
        write_error: None,
        started_at: std::time::Instant::now(),
    });

    info!("recording: started → {path_str}");
    Ok(path_str)
}

// ──────────────────────────────────────────────────────────────────────
// push_recording_chunk
// ──────────────────────────────────────────────────────────────────────

/// Write a chunk of raw PCM f32 samples (16 kHz, mono) to the active recording.
///
/// This command returns immediately.  The samples are converted to i16 and
/// appended to the WAV file synchronously (the BufWriter makes this fast).
///
/// This call is independent of `push_audio_chunk` — you can call both in the
/// same event handler to simultaneously record to disk and stream for live STT.
#[command]
pub fn push_recording_chunk(
    pcm_data: Vec<f32>,
    state: State<'_, WhisperPluginState>,
) -> Result<()> {
    let mut guard = state.recording.lock().expect("recording mutex poisoned");
    let session = guard
        .as_mut()
        .ok_or_else(|| WhisperError::InferenceFailed("No active recording. Call start_recording first.".into()))?;

    session.write_audio(crate::state::AudioChannel::Mic, &pcm_data, std::time::Instant::now())
}

// ──────────────────────────────────────────────────────────────────────
// stop_recording
// ──────────────────────────────────────────────────────────────────────

/// Finalize the WAV file and close the recording session.
///
/// Returns `RecordingInfo` with the file path, duration, and size so the
/// frontend can immediately offer "Create transcript" to the user.
#[command]
pub fn stop_recording(state: State<'_, WhisperPluginState>) -> Result<RecordingInfo> {
    let mut guard = state.recording.lock().expect("recording mutex poisoned");
    let mut session = guard
        .take()
        .ok_or_else(|| WhisperError::InferenceFailed("No active recording.".into()))?;

    if let Some(err) = session.write_error.take() {
        return Err(WhisperError::InferenceFailed(err));
    }
    session.drain_stereo(true)?;
    let duration_ms = (session.sample_count as f64 / 16_000.0 * 1000.0) as u64;
    let path_str = session.file_path.to_string_lossy().into_owned();

    // Finalizing the WAV header requires consuming the writer.
    session
        .writer
        .finalize()
        .map_err(|e| WhisperError::InferenceFailed(format!("Failed to finalize WAV: {e}")))?;

    let size_bytes = std::fs::metadata(&path_str)
        .map(|m| m.len())
        .unwrap_or(0);

    let created_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    info!("recording: stopped — {path_str} ({duration_ms} ms, {size_bytes} bytes)");

    Ok(RecordingInfo {
        path: path_str,
        duration_ms,
        size_bytes,
        created_at,
    })
}

// ──────────────────────────────────────────────────────────────────────
// transcribe_recording
// ──────────────────────────────────────────────────────────────────────

/// Transcribe a previously saved WAV file with full speaker diarization.
///
/// This is an async command that runs the heavy work in a blocking thread pool.
/// It emits `whisper-recording-transcribe-progress` events during processing
/// and returns the complete `RecordingTranscript` when done.
///
/// The returned segments include `speaker_id` (`"speaker_1"`, `"speaker_2"`, …),
/// `text`, `start_ms`, and `end_ms` — everything needed to render a timed,
/// speaker-attributed transcript.
#[command]
pub async fn transcribe_recording<R: Runtime>(
    recording_path: String,
    language: Option<String>,
    state: State<'_, WhisperPluginState>,
    app_handle: AppHandle<R>,
) -> Result<crate::recording_worker::RecordingTranscript> {
    {
        let guard = state.backend.lock().expect("backend mutex poisoned");
        if guard.is_none() {
            return Err(WhisperError::ModelNotLoaded);
        }
    }

    let path = std::path::PathBuf::from(&recording_path);
    if !path.exists() {
        return Err(WhisperError::InferenceFailed(format!(
            "Recording file not found: {recording_path}"
        )));
    }

    let backend_arc = Arc::clone(&state.backend);
    #[cfg(feature = "diarization")]
    let diarization_arc = Arc::clone(&state.diarization);
    #[cfg(feature = "vad")]
    let vad_model_path = state.vad_model_path.lock().unwrap().clone();
    let lang = language;
    let handle = app_handle.clone();

    // Run in a blocking thread so we don't block the async executor.
    tokio::task::spawn_blocking(move || {
        crate::recording_worker::run_batch_transcription(
            &path,
            lang.as_deref(),
            backend_arc,
            #[cfg(feature = "diarization")]
            diarization_arc,
            #[cfg(feature = "vad")]
            vad_model_path,
            &handle,
        )
    })
    .await
    .map_err(|e| WhisperError::InferenceFailed(format!("Transcription task panicked: {e}")))?
}

// ──────────────────────────────────────────────────────────────────────
// list_recordings
// ──────────────────────────────────────────────────────────────────────

/// List all `.wav` files in the app's recordings directory.
#[command]
pub async fn list_recordings<R: Runtime>(app_handle: AppHandle<R>) -> Result<Vec<RecordingInfo>> {
    let recordings_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| WhisperError::InferenceFailed(format!("Cannot resolve app data dir: {e}")))?
        .join("recordings");

    if !recordings_dir.exists() {
        return Ok(vec![]);
    }

    let mut results = Vec::new();
    let mut entries = tokio::fs::read_dir(&recordings_dir)
        .await
        .map_err(|e| WhisperError::InferenceFailed(format!("Cannot read recordings dir: {e}")))?;

    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("wav") {
            continue;
        }
        let path_str = path.to_string_lossy().into_owned();

        // Read duration from WAV header without loading all samples.
        let (duration_ms, size_bytes) = tokio::task::spawn_blocking({
            let p = path.clone();
            move || -> (u64, u64) {
                let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                let duration = hound::WavReader::open(&p)
                    .map(|r| {
                        let spec = r.spec();
                        let num_samples = r.len() as u64;
                        let ch = spec.channels as u64;
                        let sr = spec.sample_rate as u64;
                        if ch > 0 && sr > 0 {
                            num_samples * 1000 / (sr * ch)
                        } else {
                            0
                        }
                    })
                    .unwrap_or(0);
                (duration, size)
            }
        })
        .await
        .unwrap_or((0, 0));

        let created_at = entry
            .metadata()
            .await
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        results.push(RecordingInfo {
            path: path_str,
            duration_ms,
            size_bytes,
            created_at,
        });
    }

    // Sort newest first.
    results.sort_by_key(|b| std::cmp::Reverse(b.created_at));
    Ok(results)
}

// ──────────────────────────────────────────────────────────────────────
// delete_recording
// ──────────────────────────────────────────────────────────────────────

/// Delete a recording file from disk.
#[command]
pub async fn delete_recording(recording_path: String) -> Result<()> {
    let path = std::path::PathBuf::from(&recording_path);
    if path.exists() {
        tokio::fs::remove_file(&path)
            .await
            .map_err(|e| WhisperError::InferenceFailed(format!("Cannot delete recording: {e}")))?;
        info!("recording: deleted {recording_path}");
    }
    Ok(())
}
