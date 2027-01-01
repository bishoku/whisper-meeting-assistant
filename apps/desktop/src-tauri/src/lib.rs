#[cfg(target_os = "macos")]
mod nemotron;
mod meetings;
use meetings::notes::engine;
use meetings::{notes,voice,memory};
mod tiny;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use tauri::{command, AppHandle, Manager, Emitter};
use tauri_plugin_whisper_core::{WhisperPluginState, state::AudioMessage};

/// Shared shutdown flag — the cpal::Stream itself is !Send so it
/// lives on the thread that created it. We only share the flag.
struct AudioCaptureState {
    /// Set to `true` to signal the capture thread to stop.
    running: Arc<AtomicBool>,
    /// Join handle for the capture thread.
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl Default for AudioCaptureState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            thread: Mutex::new(None),
        }
    }
}

#[command]
fn start_capture(app_handle: AppHandle, capture_state: tauri::State<'_, AudioCaptureState>) -> Result<(), String> {
    // Prevent double-start.
    if capture_state.running.load(Ordering::SeqCst) {
        return Err("Already capturing".into());
    }

    let running = capture_state.running.clone();
    running.store(true, Ordering::SeqCst);

    let app = app_handle.clone();
    let (ready, result) = std::sync::mpsc::channel();

    // Spawn a dedicated thread that owns the cpal::Stream.
    let handle = std::thread::Builder::new()
        .name("audio-capture".into())
        .spawn(move || {
            if let Err(e) = run_capture(app, running.clone(), &ready) {
                let _ = ready.send(Err(e.clone()));
                log::error!("audio capture error: {e}");
            }
            running.store(false, Ordering::SeqCst);
        })
        .map_err(|e| e.to_string())?;

    *capture_state.thread.lock().unwrap() = Some(handle);
    result.recv().map_err(|e|e.to_string())?
}

/// Runs on the capture thread — creates the cpal stream and blocks
/// until `running` is set to false.
fn run_capture(app: AppHandle, running: Arc<AtomicBool>, ready: &std::sync::mpsc::Sender<Result<(),String>>) -> Result<(), String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("No input device found")?;
    let config = device.default_input_config().map_err(|e| e.to_string())?;

    let sample_rate = config.sample_rate().0;
    let channels = config.channels() as usize;

    let sender = {
        let state = app.state::<WhisperPluginState>();
        let stream_guard = state.stream.lock().unwrap();
        stream_guard.as_ref().map(|sh| sh.sender.clone())
    }
    .ok_or("Whisper stream is not active. Call start_stream first.")?;

    let mut resampler = MicResampler::default();

    let stream = device
        .build_input_stream(
            &config.into(),
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                let end = std::time::Instant::now();
                let data = resampler.convert(data, channels, sample_rate);
                if !data.is_empty() {
                    let _ = sender.send(AudioMessage::Captured {
                        data, end,
                        channel: tauri_plugin_whisper_core::state::AudioChannel::Mic,
                    });
                }
            },
            move |err| {
                let _ = app.emit("capture-failed", "Mic");
                log::error!("cpal stream error: {err}");
            },
            None,
        )
        .map_err(|e| e.to_string())?;

    stream.play().map_err(|e| e.to_string())?;

    let _ = ready.send(Ok(()));
    // Block this thread until told to stop.
    while running.load(Ordering::SeqCst) {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }

    // Stream is dropped here, stopping capture.
    drop(stream);
    Ok(())
}

#[command]
fn stop_capture(capture_state: tauri::State<'_, AudioCaptureState>) -> Result<(), String> {
    capture_state.running.store(false, Ordering::SeqCst);

    // Wait for the capture thread to finish.
    if let Some(handle) = capture_state.thread.lock().unwrap().take() {
        let _ = handle.join();
    }

    Ok(())
}

// Listing running applications is independent of capture authorization. The
// actual recording path still requires a ScreenCaptureKit content filter.
#[command]
fn running_audio_apps(app: AppHandle) -> Vec<tauri_plugin_whisper_core::sck::CapturableApp> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSWorkspace, NSApplicationActivationPolicy};
        let running = NSWorkspace::sharedWorkspace().runningApplications();
        return running.iter().filter(|a| a.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .filter_map(|a| {
                let bundle_id = a.bundleIdentifier()?.to_string();
                if bundle_id == app.config().identifier { return None; }
                let name = a.localizedName()?.to_string();
                Some(tauri_plugin_whisper_core::sck::CapturableApp::new(name, bundle_id))
            }).collect();
    }
    #[cfg(not(target_os = "macos"))]
    Vec::new()
}

#[command]
async fn open_capture_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .status().map_err(|e| e.to_string())?;
        if status.success() { return Ok(()); }
    }
    Err("Sistem Ayarları açılamadı. Gizlilik ve Güvenlik → Ekran ve Sistem Sesi Kaydı bölümünü açın.".into())
}

#[derive(Default)]
struct ExitGuard(AtomicBool);

#[command]
fn protect_session(state: tauri::State<ExitGuard>, active: bool) {
    state.0.store(active, Ordering::SeqCst);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_whisper_core::init())
        .setup(|app| {
            voice::install(app);
            app.manage(meetings::Archive::open(&app.path().app_data_dir()?).map_err(std::io::Error::other)?);
            Ok(())
        })
        .manage(meetings::import::Imports::default())
        .manage(ExitGuard::default())
        .on_window_event(|window,event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {paths,..})=event { meetings::import::dropped(window,paths); }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<ExitGuard>().0.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("close-blocked", ());
                }
            }
        })
        .manage(AudioCaptureState::default())
        .invoke_handler(tauri::generate_handler![meetings::import::choose_audio, meetings::import::import_audio, meetings::import::cancel_audio_import, meetings::backup::meeting_backup,protect_session, memory::memory_sync,memory::memory_query,memory::memory_history,voice::voice_session,voice::voice_request,engine::llm_run,engine::llm_cancel,engine::llm_probe, meetings::meeting_chat, meetings::save_chat_turn, meetings::delete_chat,  meetings::save_snapshot, notes::note_settings, notes::list_note_models, notes::test_note_provider, notes::save_note_prompt, notes::save_note_provider, notes::delete_note_provider,  meetings::audio_chunk, meetings::create_meeting, meetings::save_meeting, meetings::list_meetings, meetings::delete_meeting, start_capture, stop_capture, running_audio_apps, open_capture_settings, tiny::load_meeting_models])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app,event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if app.state::<ExitGuard>().0.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    let _ = app.emit("close-blocked", ());
                }
            }
        });
}

// Carry fractional position across callbacks, including 44.1 kHz input.
#[derive(Default)]
struct MicResampler {
    phase: u64,
    last: Option<f32>,
}

impl MicResampler {
    fn convert(&mut self, data: &[f32], channels: usize, rate: u32) -> Vec<f32> {
        let mut out = Vec::with_capacity(data.len() / channels);
        for frame in data.chunks_exact(channels) {
            let sample = frame.iter().sum::<f32>() / channels as f32;
            let prior = self.last.replace(sample).unwrap_or(sample);
            self.phase += 16000;
            while self.phase >= rate as u64 {
                self.phase -= rate as u64;
                out.push(sample + (prior - sample) * (self.phase as f32 / 16000.0));
            }
        }
        out
    }
}

#[test]
fn resampling_is_independent_of_callback_sizes() {
    for rate in [44100, 48000] {
        let data: Vec<_> = (0..rate).map(|i| (i as f32 * 0.1).sin()).collect();
        let reference = MicResampler::default().convert(&data, 1, rate);
        let mut r = MicResampler::default();
        let actual: Vec<_> = data.chunks(127).flat_map(|c| r.convert(c, 1, rate)).collect();
        assert_eq!(actual.len(), 16000);
        assert_eq!(actual, reference);
    }
}
