pub mod notes;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use uuid::Uuid;

pub struct Archive {
    db: Mutex<Connection>,
    recordings: PathBuf,
}
type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    data: Value,
    wav_path: Option<PathBuf>,
    bytes: u64,
    missing: bool,
    interrupted: bool,
    deletion_pending: bool,
}

impl Archive {
    pub fn open(root: &Path) -> Result<Self> {
        let recordings = root.join("recordings");
        fs::create_dir_all(&recordings).map_err(error)?;
        let db = Connection::open(root.join("meetings.sqlite3")).map_err(error)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS meetings (
            id TEXT PRIMARY KEY, data TEXT NOT NULL, audio INTEGER NOT NULL,
            dual INTEGER NOT NULL, state TEXT NOT NULL, deleting INTEGER NOT NULL DEFAULT 0
        );
        UPDATE meetings SET state='interrupted' WHERE state='live';",
        )
        .map_err(error)?;
        notes::init(&db)?;
        Ok(Self {
            db: Mutex::new(db),
            recordings,
        })
    }
    fn path(&self, id: &str, dual: bool) -> Result<PathBuf> {
        let uuid = Uuid::parse_str(id).map_err(error)?;
        if uuid.to_string() != id
            || !fs::symlink_metadata(&self.recordings)
                .map_err(error)?
                .is_dir()
        {
            return Err("Geçersiz kayıt dizini veya kimliği".into());
        }
        let prefix = if dual { "recording_dual" } else { "recording" };
        Ok(self.recordings.join(format!("{prefix}_{uuid}.wav")))
    }
    fn size(path: &Path) -> Result<Option<u64>> {
        match fs::symlink_metadata(path) {
            Ok(m) if m.is_file() => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    if m.nlink() != 1 {
                        return Err("Paylaşılan dosya".into());
                    }
                }
                Ok(Some(m.len()))
            }
            Ok(_) => Err("Güvenli olmayan ses bağlantısı".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(error(e)),
        }
    }
    fn entry(&self, db: &Connection, id: String) -> Result<Entry> {
        let (json, audio, dual, state, deleting): (String, bool, bool, String, bool) = db
            .query_row(
                "SELECT data,audio,dual,state,deleting FROM meetings WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(error)?;
        let path = audio.then(|| self.path(&id, dual)).transpose()?;
        let size = match &path {
            Some(p) => Self::size(p)?,
            None => None,
        };
        Ok(Entry {
            id,
            data: serde_json::from_str(&json).map_err(error)?,
            wav_path: path,
            bytes: size.unwrap_or(0),
            missing: audio && size.is_none() && state != "live",
            interrupted: state == "interrupted",
            deletion_pending: deleting,
        })
    }
    // Keep IPC and memory bounded independently of the meeting duration.
    fn chunk(&self, id: &str, frame: u32) -> Result<Vec<u8>> {
        let db = self.db.lock().map_err(error)?;
        let dual: bool = db
            .query_row(
                "SELECT dual FROM meetings WHERE id=? AND audio=1 AND state!='live' AND deleting=0",
                [id],
                |r| r.get(0),
            )
            .map_err(error)?;
        let path = self.path(id, dual)?;
        Self::size(&path)?.ok_or("Ses dosyası bulunamadı")?;
        let mut reader = hound::WavReader::open(path).map_err(error)?;
        let spec = reader.spec();
        if spec.sample_rate != 16000
            || spec.bits_per_sample != 16
            || spec.channels != if dual { 2 } else { 1 }
            || spec.sample_format != hound::SampleFormat::Int
        {
            return Err("Beklenmeyen ses biçimi".into());
        }
        let duration = reader.duration();
        if frame >= duration {
            return Err("Kayıt sonuna ulaşıldı".into());
        }
        reader.seek(frame).map_err(error)?;
        let samples = (duration - frame).min(64000) as usize * spec.channels as usize;
        let mut bytes = Vec::with_capacity(4 + samples * 2);
        bytes.extend(duration.to_le_bytes());
        for sample in reader.samples::<i16>().take(samples) {
            bytes.extend(sample.map_err(error)?.to_le_bytes());
        }
        if bytes.len() != 4 + samples * 2 {
            return Err("Eksik ses verisi".into());
        }
        Ok(bytes)
    }
    fn create(&self, data: Value, audio: bool) -> Result<Entry> {
        let db = self.db.lock().map_err(error)?;
        let id = Uuid::new_v4().to_string();
        let dual = data["source"] == "both";
        if audio && Self::size(&self.path(&id, dual)?)?.is_some() {
            return Err("Dosya zaten mevcut".into());
        }
        db.execute(
            "INSERT INTO meetings(id,data,audio,dual,state) VALUES(?,?,?,?,'live')",
            params![id, data.to_string(), audio, dual],
        )
        .map_err(error)?;
        self.entry(&db, id)
    }
    fn save(&self, id: String, data: Value, finish: bool) -> Result<Entry> {
        let db = self.db.lock().map_err(error)?;
        if db.execute("UPDATE meetings SET data=?, state=CASE WHEN ? THEN 'done' ELSE state END WHERE id=?",
            params![data.to_string(),finish,id]).map_err(error)?!=1{return Err("Toplantı bulunamadı".into())}
        self.entry(&db, id)
    }
    fn remove(&self, id: String, audio_only: bool) -> Result<bool> {
        let db = self.db.lock().map_err(error)?;
        let entry = self.entry(&db, id.clone())?;
        if db
            .execute(
                "UPDATE meetings SET deleting=? WHERE id=? AND state!='live'",
                params![if audio_only { 1 } else { 2 }, id],
            )
            .map_err(error)?
            != 1
        {
            return Err("Toplantı devam ediyor".into());
        }
        if let Some(path) = entry.wav_path {
            if Self::size(&path)?.is_some() {
                fs::remove_file(&path).map_err(error)?;
            }
            if Self::size(&path)?.is_some() {
                return Err("Ses silinemedi".into());
            }
        }
        db.execute(
            if audio_only {
                "UPDATE meetings SET audio=0,deleting=0 WHERE id=?"
            } else {
                "DELETE FROM meetings WHERE id=?"
            },
            [id],
        )
        .map_err(error)?;
        Ok(entry.missing)
    }
}

#[tauri::command]
pub fn list_meetings(archive: tauri::State<Archive>) -> Result<Vec<Entry>> {
    let db = archive.db.lock().map_err(error)?;
    let mut stmt = db
        .prepare("SELECT id FROM meetings ORDER BY rowid DESC")
        .map_err(error)?;
    let ids = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(error)?;
    ids.map(|id| archive.entry(&db, id.map_err(error)?))
        .collect()
}
#[tauri::command]
pub fn create_meeting(archive: tauri::State<Archive>, data: Value, audio: bool) -> Result<Entry> {
    archive.create(data, audio)
}
#[tauri::command]
pub fn save_meeting(
    archive: tauri::State<Archive>,
    id: String,
    data: Value,
    finish: bool,
) -> Result<Entry> {
    archive.save(id, data, finish)
}
#[tauri::command]
pub fn delete_meeting(
    archive: tauri::State<Archive>,
    id: String,
    audio_only: bool,
) -> Result<bool> {
    archive.remove(id, audio_only)
}

#[tauri::command]
pub fn audio_chunk(
    archive: tauri::State<Archive>,
    id: String,
    frame: u32,
) -> Result<tauri::ipc::Response> {
    archive.chunk(&id, frame).map(tauri::ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seek_and_metadata() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        for channels in [1u16, 2] {
            let data = serde_json::json!({"source":if channels==2{"both"}else{"mic"},"favorite":true,"tags":["İş","Ürün"]});
            let m = a.create(data.clone(), true).unwrap();
            let mut w = hound::WavWriter::create(
                m.wav_path.unwrap(),
                hound::WavSpec {
                    channels,
                    sample_rate: 16000,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                },
            )
            .unwrap();
            for i in 0..64002 {
                for c in 0..channels {
                    w.write_sample((i + c as i32) as i16).unwrap();
                }
            }
            w.finalize().unwrap();
            assert!(a.chunk(&m.id, 0).is_err());
            a.save(m.id.clone(), data.clone(), true).unwrap();
            assert_eq!(
                a.chunk(&m.id, 0).unwrap().len(),
                4 + 64000 * 2 * channels as usize
            );
            let b = a.chunk(&m.id, 64000).unwrap();
            assert_eq!(b.len(), 4 + 4 * channels as usize);
            assert_eq!(&b[4..6], &64000u16.to_le_bytes());
            assert!(a.chunk(&m.id, 64002).is_err());
            a.remove(m.id.clone(), true).unwrap();
            assert!(a.chunk(&m.id, 0).is_err());
            assert_eq!(a.entry(&a.db.lock().unwrap(), m.id).unwrap().data, data);
        }
        drop(a);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn archive_lifecycle() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let data = serde_json::json!({"source":"both","segments":["test"]});
        let x = a.create(data.clone(), true).unwrap();
        let y = a.create(data.clone(), true).unwrap();
        assert_ne!(x.id, y.id);
        let path = x.wav_path.unwrap();
        fs::write(&path, b"test").unwrap();
        assert!(a.remove(x.id.clone(), false).is_err());
        assert!(path.exists());
        drop(a);
        let a = Archive::open(&root).unwrap();
        assert!(
            a.save(x.id.clone(), data.clone(), false)
                .unwrap()
                .interrupted
        );
        a.remove(x.id.clone(), true).unwrap();
        assert!(!path.exists());
        let x = a.entry(&a.db.lock().unwrap(), x.id).unwrap();
        assert_eq!(x.data, data);
        assert!(x.wav_path.is_none());
        assert!(a.remove(y.id, false).unwrap());
        let z = a.create(data.clone(), true).unwrap();
        a.save(z.id.clone(), data, true).unwrap();
        let p = z.wav_path.unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("meetings.sqlite3"), &p).unwrap();
            assert!(a.remove(z.id.clone(), false).is_err());
            fs::remove_file(&p).unwrap();
        }
        fs::write(&p, b"audio").unwrap();
        a.remove(z.id.clone(), false).unwrap();
        assert!(!p.exists());
        assert!(a.entry(&a.db.lock().unwrap(), z.id).is_err());
        drop(a);
        fs::remove_dir_all(root).unwrap();
    }
}
