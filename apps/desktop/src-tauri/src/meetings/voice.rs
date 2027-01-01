mod model;
mod vault;
use super::{error, Archive, Result, Uuid};
use model::{similarity, winner, Model, Vector};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::Manager;
use tauri_plugin_whisper_core::state::SpeakerTap;

type Clips = Vec<Arc<[f32]>>;
#[derive(Default)]
struct Live {
    id: Option<String>,
    clips: HashMap<String, Clips>,
}
fn slot(s: &str) -> bool {
    matches!(
        s.strip_prefix("speaker_").map(str::as_bytes),
        Some([b'0'..=b'7'])
    )
}
// Trim speaker boundaries and keep at most four seconds from the center.
fn window(len: usize) -> Option<std::ops::Range<usize>> {
    if len < 40000 {
        return None;
    }
    let width = (len - 4800).min(64000);
    let start = (len - width) / 2;
    Some(start..start + width)
}
impl Live {
    fn push(&mut self, s: &str, pcm: &[f32]) {
        if self.id.is_none() || !slot(s) {
            return;
        }
        let Some(range) = window(pcm.len()) else {
            return;
        };
        let clips = self.clips.entry(s.into()).or_default();
        if clips.len() < 10 {
            clips.push(Arc::from(&pcm[range]))
        }
    }
}
#[derive(Default)]
struct Engine {
    live: Arc<Mutex<Live>>,
    model: Mutex<Option<Model>>,
}
pub fn install(app: &tauri::App) {
    let engine = Engine::default();
    let live = engine.live.clone();
    app.manage(SpeakerTap(Box::new(move |s, pcm| {
        if let Ok(mut state) = live.try_lock() {
            state.push(s, pcm)
        }
    })));
    app.manage(engine);
}

#[tauri::command]
pub fn voice_session(app: tauri::AppHandle, id: Option<String>) -> Result<()> {
    let engine = app.state::<Engine>();
    *engine.live.lock().map_err(error)? = Live {
        id,
        ..Live::default()
    };
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Profile {
    id: String,
    name: String,
    // One normalized example per explicitly approved meeting. No waveform or transcript.
    samples: Vec<(String, Vector)>,
}
impl Profile {
    fn score(&self, v: &Vector) -> f32 {
        self.samples
            .iter()
            .map(|(_, x)| similarity(x, v))
            .fold(-1., f32::max)
    }
    fn add(&mut self, id: &str, v: Vector) -> Result<()> {
        if !self.samples.is_empty() && self.score(&v) < model::MIN_SCORE {
            return Err("voice.different".into());
        }
        self.samples.retain(|(source, _)| source != id);
        self.samples.push((id.to_owned(), v));
        if self.samples.len() > 8 {
            self.samples.remove(0);
        }
        Ok(())
    }
}
fn archive_clips(store: &Archive, id: &str, speaker: &str) -> Result<Clips> {
    let (raw, dual): (String, bool) = store
        .db
        .lock()
        .map_err(error)?
        .query_row(
            "SELECT data,dual FROM meetings WHERE id=? AND audio=1 AND state='done' AND deleting=0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "voice.audio")?;
    let data: Value = serde_json::from_str(&raw).map_err(error)?;
    if data["source"] == "mic" {
        return Err("voice.audio".into());
    }
    let path = store.path(id, dual)?;
    Archive::size(&path)?.ok_or("voice.audio")?;
    let mut file = hound::WavReader::open(path).map_err(|_| "voice.audio")?;
    let spec = file.spec();
    let channels = if dual { 2 } else { 1 };
    if spec.sample_rate != 16000
        || spec.channels != channels
        || spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
    {
        return Err("voice.audio".into());
    }
    let mut clips = vec![];
    for row in data["segments"].as_array().ok_or("voice.audio")? {
        if row["speaker_id"] != speaker {
            continue;
        }
        let pos = |key: &str| {
            row[key]
                .as_u64()
                .unwrap_or(0)
                .saturating_mul(16)
                .min(file.duration() as u64) as usize
        };
        let start = pos("start_ms");
        let Some(range) = window(pos("end_ms").saturating_sub(start)) else {
            continue;
        };
        file.seek((start + range.start) as u32).map_err(error)?;
        // Stereo stores the microphone first and remote audio second.
        let samples = file
            .samples::<i16>()
            .skip(channels as usize - 1)
            .step_by(channels as usize)
            .take(range.len())
            .map(|s| s.map(|v| v as f32 / 32768.))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(error)?;
        if samples.len() == range.len() {
            clips.push(Arc::from(samples))
        }
        if clips.len() == 5 {
            break;
        }
    }
    Ok(clips)
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    List,
    Clear,
    Delete {
        profile: String,
    },
    Rename {
        profile: String,
        name: String,
    },
    Match {
        id: String,
        speaker: String,
        live: bool,
    },
    Enroll {
        id: String,
        speaker: String,
        live: bool,
        name: String,
        profile: Option<String>,
    },
}
fn valid_name(profiles: &[Profile], name: &str, exclude: Option<&str>) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 140 {
        return Err("voice.name".into());
    }
    if profiles
        .iter()
        .any(|p| Some(p.id.as_str()) != exclude && p.name.to_lowercase() == name.to_lowercase())
    {
        return Err("voice.duplicate".into());
    }
    Ok(name.into())
}
fn run(app: tauri::AppHandle, request: Request) -> Result<Value> {
    let state = app.state::<Engine>();
    let store = app.state::<Archive>();
    // Serialize vault mutations with inference, never lock the recording worker during inference.
    let mut model = state.model.lock().map_err(error)?;
    if matches!(request, Request::Clear) {
        vault::save(&store, &[])?;
        return Ok(Value::Null);
    }
    let mut profiles = vault::load(&store)?;
    let mut result = Value::Null;
    match &request {
        Request::List => {
            return Ok(Value::Array(
                profiles
                    .iter()
                    .map(|p| json!({"id":p.id,"name":p.name,"count":p.samples.len()}))
                    .collect(),
            ))
        }
        Request::Delete { profile } => profiles.retain(|p| p.id != *profile),
        Request::Rename { profile, name } => {
            let label = valid_name(&profiles, name, Some(profile))?;
            profiles
                .iter_mut()
                .find(|p| p.id == *profile)
                .ok_or("voice.missing")?
                .name = label;
        }
        Request::Match { id, speaker, live }
        | Request::Enroll {
            id, speaker, live, ..
        } => {
            if !slot(speaker) {
                return Err("voice.audio".into());
            }
            if matches!(request, Request::Match { .. }) && profiles.is_empty() {
                return Ok(Value::Null);
            }
            let clips = if *live {
                let active = state.live.lock().map_err(error)?;
                if active.id.as_ref() != Some(id) {
                    return Err("voice.audio".into());
                }
                active.clips.get(speaker).cloned().unwrap_or_default()
            } else {
                archive_clips(&store, id, speaker)?
            };
            if clips.len() < 3 {
                return Err("voice.short".into());
            }
            if model.is_none() {
                let path = app
                    .path()
                    .resource_dir()
                    .map_err(error)?
                    .join("resources/wespeaker/voxceleb_resnet34.onnx");
                let cache = app
                    .path()
                    .app_cache_dir()
                    .ok()
                    .map(|dir| dir.join("wespeaker-9fea6516-nn"));
                *model = Some(Model::load(&path, cache.as_deref())?)
            }
            let v = model.as_mut().unwrap().fingerprint(&clips)?;
            if let Request::Enroll { name, profile, .. } = &request {
                let i = if let Some(key) = profile {
                    profiles
                        .iter()
                        .position(|p| p.id == *key)
                        .ok_or("voice.missing")?
                } else {
                    let label = valid_name(&profiles, name, None)?;
                    profiles.push(Profile {
                        id: Uuid::new_v4().to_string(),
                        name: label,
                        samples: vec![],
                    });
                    profiles.len() - 1
                };
                profiles[i].add(id, v)?;
                result = json!({"id":profiles[i].id,"name":profiles[i].name});
            } else {
                let scores = profiles.iter().map(|p| p.score(&v)).collect::<Vec<_>>();
                return Ok(winner(&scores).map_or(
                    Value::Null,
                    |i| json!({"id":profiles[i].id,"name":profiles[i].name}),
                ));
            }
        }
        Request::Clear => unreachable!(),
    }
    vault::save(&store, &profiles)?;
    Ok(result)
}
#[tauri::command]
pub async fn voice_request(app: tauri::AppHandle, request: Request) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || run(app, request))
        .await
        .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_eight_remote_slots_only() {
        for n in 0..8 {
            assert!(slot(&format!("speaker_{n}")));
        }
        for other in [
            "speaker_8",
            "speaker_10",
            "speaker_unknown",
            "Sen",
            "speaker_",
        ] {
            assert!(!slot(other));
        }
    }
    #[test]
    fn capture_is_opt_in_bounded_and_remote_only() {
        let mut state = Live::default();
        let pcm = vec![0.1; 96000];
        state.push("speaker_1", &pcm);
        assert!(state.clips.is_empty());
        state.id = Some("session".into());
        state.push("Sen", &pcm);
        state.push("speaker_unknown", &pcm);
        state.push("speaker_0", &pcm[..39999]);
        for _ in 0..15 {
            state.push("speaker_2", &pcm)
        }
        assert_eq!(state.clips.len(), 1);
        assert_eq!(state.clips["speaker_2"].len(), 10);
        assert_eq!(state.clips["speaker_2"][0].len(), 64000);
    }
    #[test]
    fn samples_are_bounded_and_mismatch_is_rejected() {
        let mut p = Profile {
            id: "id".into(),
            name: "Example".into(),
            samples: vec![],
        };
        let mut v = vec![0.; 256];
        v[0] = 1.;
        for i in 0..11 {
            p.add(&i.to_string(), v.clone()).unwrap()
        }
        assert_eq!(p.samples.len(), 8);
        p.add("10", v.clone()).unwrap();
        assert_eq!(p.samples[0].0, "3");
        v.swap(0, 1);
        assert!(p.add("12", v).is_err());
        assert_eq!(p.samples.last().unwrap().0, "10")
    }
    #[test]
    fn stereo_uses_remote_only_and_clearing_preserves_archive() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let store = Archive::open(&root).unwrap();
        let data = json!({"source":"both","segments":[{"speaker_id":"speaker_0","start_ms":0,"end_ms":3000}]});
        let m = store.create(data.clone(), true).unwrap();
        let mut w = hound::WavWriter::create(
            m.wav_path.unwrap(),
            hound::WavSpec {
                channels: 2,
                sample_rate: 16000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..48000 {
            w.write_sample(-1000i16).unwrap();
            w.write_sample(500i16).unwrap()
        }
        w.finalize().unwrap();
        assert!(archive_clips(&store, &m.id, "speaker_0").is_err());
        store.save(m.id.clone(), data, true).unwrap();
        let clips = archive_clips(&store, &m.id, "speaker_0").unwrap();
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].len(), 43200);
        assert!(clips[0].iter().all(|&x| x == 500. / 32768.));
        store
            .db
            .lock()
            .unwrap()
            .execute("INSERT INTO voice_vault VALUES(1,x'01')", [])
            .unwrap();
        vault::save(&store, &[]).unwrap();
        assert!(vault::load(&store).unwrap().is_empty());
        assert!(store.chunk(&m.id, 0).is_ok());
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "requires a packaged WeSpeaker model"]
    fn packaged_model() {
        let path = std::path::PathBuf::from(std::env::var("PACKAGED_RESOURCES").unwrap())
            .join("wespeaker/voxceleb_resnet34.onnx");
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let mut model = Model::load(&path, Some(&dir)).unwrap();
        assert!(model.fingerprint(&[]).is_err());
        let clip: Arc<[f32]> = Arc::from(
            (0..48000)
                .map(|i| (i as f32 * 0.2).sin())
                .collect::<Vec<_>>(),
        );
        let clips = vec![clip; 3];
        let v = model.fingerprint(&clips).unwrap();
        assert_eq!(v.len(), 256);
        let mut cpu = Model::load(&path, None).unwrap();
        let reference = cpu.fingerprint(&clips).unwrap();
        assert!(similarity(&v, &reference) > 0.99);
        let _ = std::fs::remove_dir_all(dir);
        assert!((similarity(&v, &v) - 1.).abs() < 0.001);
    }
}
