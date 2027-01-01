use super::*;
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_whisper_core::{transcribe_import, BatchProgress, WhisperPluginState};

type Sink = extern "C" fn(*mut c_void, *const i16, i32) -> bool;
#[cfg(target_os = "macos")]
extern "C" {
    fn meeting_choose_audio() -> *mut c_char;
    fn meeting_free_audio_path(path: *mut c_char);
    fn meeting_read_audio(path: *const c_char, ctx: *mut c_void, sink: Option<Sink>) -> f64;
}
#[cfg(not(target_os = "macos"))]
unsafe fn meeting_read_audio(_: *const c_char, _: *mut c_void, _: Option<Sink>) -> f64 {
    -1.
}

#[derive(Default)]
pub struct Imports {
    dropped: Mutex<Option<PathBuf>>,
    selected: Mutex<Option<Selection>>,
    running: Mutex<Option<Arc<AtomicBool>>>,
}
#[derive(Clone)]
struct Selection {
    token: String,
    path: CString,
    seconds: f64,
    cancel: Arc<AtomicBool>,
}
impl Selection {
    fn open(path: &Path) -> Result<Self> {
        if !path.is_file()
            || !matches!(
                path.extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "wav" | "mp3" | "m4a"
            )
        {
            return Err("unsupported".into());
        }
        let path = CString::new(path.as_os_str().as_encoded_bytes()).map_err(error)?;
        let seconds = unsafe { meeting_read_audio(path.as_ptr(), std::ptr::null_mut(), None) };
        if !seconds.is_finite() || seconds <= 0. {
            return Err("unsupported".into());
        }
        Ok(Self {
            token: Uuid::new_v4().to_string(),
            path,
            seconds,
            cancel: Arc::default(),
        })
    }
}
pub fn dropped(window: &tauri::Window, paths: &[PathBuf]) {
    let state = window.state::<Imports>();
    *state.dropped.lock().unwrap() = if paths.len() == 1 {
        Some(paths[0].clone())
    } else {
        None
    };
    let _ = window.emit("import-drop", paths.len());
}

#[tauri::command]
pub async fn choose_audio(app: AppHandle, drop: bool) -> Result<Option<Value>> {
    let path = if drop {
        app.state::<Imports>()
            .dropped
            .lock()
            .unwrap()
            .take()
            .ok_or("unsupported")?
    } else {
        #[cfg(not(target_os = "macos"))]
        return Err("unsupported".into());
        #[cfg(target_os = "macos")]
        {
            let (tx, rx) = std::sync::mpsc::channel();
            app.run_on_main_thread(move || unsafe {
                let ptr = meeting_choose_audio();
                let path = if ptr.is_null() {
                    None
                } else {
                    let path = PathBuf::from(CStr::from_ptr(ptr).to_string_lossy().into_owned());
                    meeting_free_audio_path(ptr);
                    Some(path)
                };
                let _ = tx.send(path);
            })
            .map_err(error)?;
            let Some(path) = tauri::async_runtime::spawn_blocking(move || rx.recv())
                .await
                .map_err(error)?
                .map_err(error)?
            else {
                return Ok(None);
            };
            path
        }
    };
    tauri::async_runtime::spawn_blocking(move||{
        let entry=Selection::open(&path)?;
        let info=serde_json::json!({"token":entry.token,"name":path.file_name().unwrap().to_string_lossy(),"seconds":entry.seconds});
        *app.state::<Imports>().selected.lock().unwrap()=Some(entry);
        Ok(Some(info))
    }).await.map_err(error)?
}

#[tauri::command]
pub fn cancel_audio_import(state: tauri::State<Imports>) {
    if let Some(flag) = state.running.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Release)
    }
}

type Notify<'a> = dyn Fn(&str, u32) + 'a;
struct Decoder<'a> {
    samples: Vec<f32>,
    input: &'a Selection,
    notify: &'a Notify<'a>,
    last: u32,
    failed: bool,
}
extern "C" fn receive(ctx: *mut c_void, buf: *const i16, count: i32) -> bool {
    // Swift invokes this synchronously with its temporary PCM buffer.
    let d = unsafe { &mut *ctx.cast::<Decoder>() };
    if d.input.cancel.load(Ordering::Acquire) {
        return false;
    }
    let pcm = unsafe { std::slice::from_raw_parts(buf, count as usize) };
    if d.samples.try_reserve(pcm.len()).is_err() {
        d.failed = true;
        return false;
    }
    d.samples.extend(pcm.iter().map(|&s| s as f32 / 32768.));
    let pct = (d.samples.len() as f64 / (160. * d.input.seconds)).min(100.) as u32;
    if d.last != pct {
        d.last = pct;
        (d.notify)("decode", pct)
    }
    true
}
fn decode(input: &Selection, notify: &Notify) -> Result<Vec<f32>> {
    let mut d = Decoder {
        samples: Vec::new(),
        input,
        notify,
        last: 0,
        failed: false,
    };
    let estimated = (input.seconds * 16000.).ceil() as usize;
    d.samples
        .try_reserve_exact(estimated.saturating_add(16000))
        .map_err(|_| "memory")?;
    let duration = unsafe {
        meeting_read_audio(
            input.path.as_ptr(),
            (&mut d as *mut Decoder).cast(),
            Some(receive),
        )
    };
    if input.cancel.load(Ordering::Acquire) {
        return Err("cancelled".into());
    }
    if d.failed {
        return Err("memory".into());
    }
    if duration <= 0. || d.samples.is_empty() || d.samples.len().abs_diff(estimated) > 16000 {
        return Err("unsupported".into());
    }
    Ok(d.samples)
}

// A journal entry precedes file creation. A crash cannot leave an unreferenced
// recording permanently in the archive.
pub(super) fn recover(db: &Connection, dir: &Path) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS importing(id TEXT PRIMARY KEY)")
        .map_err(error)?;
    let mut stmt = db
        .prepare("SELECT id FROM importing WHERE id NOT IN (SELECT id FROM meetings)")
        .map_err(error)?;
    for id in stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(error)?
    {
        let id = Uuid::parse_str(&id.map_err(error)?).map_err(error)?;
        let file = dir.join(format!("recording_{id}.wav"));
        if Archive::size(&file)?.is_some() {
            fs::remove_file(file).map_err(error)?
        }
    }
    db.execute("DELETE FROM importing", []).map_err(error)?;
    Ok(())
}

fn commit(a: &Archive, data: Value, pcm: Option<&[f32]>, cancel: &AtomicBool) -> Result<Entry> {
    let id = Uuid::new_v4().to_string();
    let path = a.path(&id, false)?;
    let mut created = false;
    let mut db = a.db.lock().map_err(error)?;
    let mut write = || -> Result<Entry> {
        if let Some(samples) = pcm {
            if Archive::size(&path)?.is_some() {
                return Err("exists".into());
            }
            db.execute("INSERT INTO importing VALUES(?)", [&id])
                .map_err(error)?;
            let file = fs::File::create_new(&path).map_err(error)?;
            created = true;
            let mut out = hound::WavWriter::new(
                std::io::BufWriter::new(&file),
                hound::WavSpec {
                    channels: 1,
                    sample_rate: 16000,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                },
            )
            .map_err(error)?;
            for block in samples.chunks(16000) {
                if cancel.load(Ordering::Acquire) {
                    return Err("cancelled".into());
                }
                for s in block {
                    out.write_sample((s * 32768.) as i16).map_err(error)?;
                }
            }
            out.finalize().map_err(error)?;
            file.sync_all().map_err(error)?;
        }
        let tx = db.transaction().map_err(error)?;
        tx.execute(
            "INSERT INTO meetings(id,data,audio,dual,state) VALUES(?,?,?,0,'done')",
            params![id, data.to_string(), pcm.is_some()],
        )
        .map_err(error)?;
        tx.execute("DELETE FROM importing WHERE id=?", [&id])
            .map_err(error)?;
        let entry = a.entry(&tx, id.clone())?;
        if cancel.load(Ordering::Acquire) {
            return Err("cancelled".into());
        }
        tx.commit().map_err(error)?;
        Ok(entry)
    };
    let result = write();
    if result.is_err() && (!created || fs::remove_file(&path).is_ok()) {
        let _ = db.execute("DELETE FROM importing WHERE id=?", [&id]);
    }
    result
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    token: String,
    title: String,
    created_at: String,
    language: String,
    audio: bool,
}

fn run(
    a: &Archive,
    models: &WhisperPluginState,
    input: &Selection,
    options: Options,
    notify: &Notify,
) -> Result<Entry> {
    if !matches!(options.language.as_str(), "tr" | "en") || options.title.trim().is_empty() {
        return Err("invalid".into());
    }
    if models.stream.lock().map_err(error)?.is_some() {
        return Err("busy".into());
    }
    notify("decode", 0);
    let samples = decode(input, notify)?;
    notify("speech", 0);
    let last = std::cell::Cell::new(None);
    let result = transcribe_import(&samples, &options.language, models, &|event| {
        let step = match event {
            BatchProgress::Speech(p) => ("speech", p.percent as u32),
            BatchProgress::Speakers(p) => ("speakers", p as u32),
        };
        if last.replace(Some(step)) != Some(step) {
            notify(step.0, step.1)
        }
        !input.cancel.load(Ordering::Acquire)
    });
    if input.cancel.load(Ordering::Acquire) {
        return Err("cancelled".into());
    }
    let result = result.map_err(error)?;
    if result.segments.is_empty() {
        return Err("silent".into());
    }
    notify("save", 0);
    let data = serde_json::json!({"source":"import","sourceName":"Audio","language":options.language,"createdAt":options.created_at,"title":options.title,"durationMs":result.duration_ms,"names":{},"segments":result.segments});
    commit(
        a,
        data,
        options.audio.then_some(samples.as_slice()),
        &input.cancel,
    )
}

#[tauri::command]
pub async fn import_audio(app: AppHandle, options: Options) -> Result<Entry> {
    let state = app.state::<Imports>();
    let input = {
        let mut running = state.running.lock().unwrap();
        if running.is_some() {
            return Err("busy".into());
        }
        let mut input = state
            .selected
            .lock()
            .unwrap()
            .as_ref()
            .filter(|f| f.token == options.token)
            .cloned()
            .ok_or("unsupported")?;
        input.cancel = Arc::default();
        *running = Some(input.cancel.clone());
        input
    };
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run(
            &handle.state::<Archive>(),
            &handle.state::<WhisperPluginState>(),
            &input,
            options,
            &|stage, pct| {
                let _ = handle.emit("import-progress", (stage, pct));
            },
        )
    })
    .await;
    *state.running.lock().unwrap() = None;
    result.map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn atomic_import() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let data = serde_json::json!({"source":"import","segments":[]});
        let flag = AtomicBool::new(true);
        assert!(commit(&a, data.clone(), Some(&[0.5; 1600]), &flag).is_err());
        assert_eq!(fs::read_dir(&a.recordings).unwrap().count(), 0);
        assert!(read_entries(&a, &a.db.lock().unwrap()).unwrap().is_empty());
        flag.store(false, Ordering::Release);
        let entry = commit(&a, data.clone(), None, &flag).unwrap();
        assert!(entry.wav_path.is_none());
        let saved = commit(&a, data, Some(&[0.25; 1600]), &flag).unwrap();
        assert_eq!(saved.bytes, 3244);
        let id = Uuid::new_v4().to_string();
        let orphan = a.path(&id, false).unwrap();
        a.db.lock()
            .unwrap()
            .execute("INSERT INTO importing VALUES(?)", [id])
            .unwrap();
        fs::write(&orphan, b"partial").unwrap();
        drop(a);
        let a = Archive::open(&root).unwrap();
        assert!(!orphan.exists());
        assert!(saved.wav_path.unwrap().exists());
        drop(a);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "Needs IMPORT_FIXTURES and PACKAGED_RESOURCES"]
    fn audio_formats() {
        let dir = PathBuf::from(std::env::var("IMPORT_FIXTURES").unwrap());
        let resources = PathBuf::from(std::env::var("PACKAGED_RESOURCES").unwrap());
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let models = WhisperPluginState::default();
        let (backend, diar) =
            crate::tiny::bundled_models(&resources, "", Some(true), "en".into()).unwrap();
        *models.backend.lock().unwrap() = Some(Box::new(backend));
        *models.diarization.lock().unwrap() = diar;
        let options = |audio| Options {
            audio,
            title: "Demo".into(),
            language: "en".into(),
            created_at: "2026-01-01T10:00:00Z".into(),
            token: String::new(),
        };
        for name in ["Test çağrı.wav", "test.mp3", "test.m4a"] {
            let path = dir.join(name);
            let before = fs::read(&path).unwrap();
            let input = Selection::open(&path).unwrap();
            let entry = run(&a, &models, &input, options(true), &|_, _| {}).unwrap();
            let segments = entry.data["segments"].as_array().unwrap();
            println!(
                "{} duration={} segments={} bytes={}",
                name,
                entry.data["durationMs"],
                segments.len(),
                entry.bytes
            );
            assert!(entry.data["durationMs"].as_u64().unwrap().abs_diff(97584) < 150);
            assert!(segments
                .iter()
                .any(|s| s["speaker_id"].as_str().unwrap().starts_with("speaker_0")));
            let wav = hound::WavReader::open(entry.wav_path.unwrap()).unwrap();
            assert_eq!((wav.spec().sample_rate, wav.spec().channels), (16000, 1));
            a.remove(entry.id, false).unwrap();
            assert_eq!(before, fs::read(path).unwrap());
        }
        let input = Selection::open(&dir.join("test.m4a")).unwrap();
        let text_only = run(&a, &models, &input, options(false), &|_, _| {}).unwrap();
        assert!(text_only.wav_path.is_none());
        assert_eq!(text_only.data["source"], "import");
        assert_eq!(text_only.data["createdAt"], "2026-01-01T10:00:00Z");
        a.remove(text_only.id, false).unwrap();
        let invalid = root.join("bad.mp3");
        fs::write(&invalid, b"not an audio file").unwrap();
        assert!(Selection::open(&invalid).is_err());
        let silent = Selection::open(&dir.join("silent.wav")).unwrap();
        assert!(matches!(run(&a,&models,&silent,options(false),&|_,_|{}),Err(s) if s=="silent"));
        let input = Selection::open(&dir.join("test.mp3")).unwrap();
        let result = run(&a, &models, &input, options(true), &|step, p| {
            if step == "speech" && p > 0 {
                input.cancel.store(true, Ordering::Release)
            }
        });
        assert!(matches!(result,Err(s) if s=="cancelled"));
        assert!(read_entries(&a, &a.db.lock().unwrap()).unwrap().is_empty());
        drop(a);
        fs::remove_dir_all(root).unwrap();
    }
}
