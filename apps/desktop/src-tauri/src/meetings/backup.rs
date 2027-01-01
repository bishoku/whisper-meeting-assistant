// Local, versioned meeting backup. No database file, credentials, voice vault,
// embedding index or cross-meeting conversation history is copied.
use super::*;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::time::UNIX_EPOCH;

#[derive(Serialize, Deserialize)]
struct Record {
    id: String,
    data: Value,
    interrupted: bool,
    snapshot: Option<Value>,
    chat: Vec<Value>,
    audio: u64,
    #[serde(default)]
    missing: bool,
}
#[derive(Serialize)]
pub struct Info {
    id: String,
    created: u64,
    bytes: u64,
}
fn directory(a: &Archive) -> Result<PathBuf> {
    let dir = a.recordings.with_file_name("backups");
    fs::create_dir_all(&dir).map_err(error)?;
    if !fs::symlink_metadata(&dir).map_err(error)?.is_dir() {
        return Err("Invalid backup folder".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(error)?;
    }
    Ok(dir)
}
fn backup_path(dir: &Path, id: &str) -> Result<PathBuf> {
    if Uuid::parse_str(id).map_err(error)?.to_string() != id {
        return Err("Invalid backup id".into());
    }
    Ok(dir.join(format!("{id}.wma-backup")))
}
fn idle(db: &Connection) -> Result<()> {
    let busy: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM meetings WHERE state='live' OR deleting!=0)",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if busy {
        return Err("Archive busy".into());
    }
    Ok(())
}
fn create(a: &Archive) -> Result<String> {
    let dir = directory(a)?;
    let id = Uuid::new_v4().to_string();
    let path = backup_path(&dir, &id)?;
    let temp = path.with_extension("partial");
    let file = fs::File::create_new(&temp).map_err(error)?;
    let write = || -> Result<()> {
        let db = a.db.lock().map_err(error)?;
        idle(&db)?;
        let mut stmt = db
            .prepare("SELECT id FROM meetings ORDER BY rowid")
            .map_err(error)?;
        let ids = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(error)?;
        let mut out = GzEncoder::new(file, Compression::fast());
        out.write_all(b"WMA1").map_err(error)?;
        for row in ids {
            let m = a.entry(&db, row.map_err(error)?)?;

            let record = Record {
                chat: read_chat(&db, &m.id)?,
                id: m.id,
                data: m.data,
                interrupted: m.interrupted,
                snapshot: m.snapshot,
                audio: m.bytes,
                missing: m.missing,
            };
            let json = serde_json::to_vec(&record).map_err(error)?;
            if json.len() > 128 * 1024 * 1024 {
                return Err("Meeting too large".into());
            }
            out.write_all(&(json.len() as u32).to_le_bytes())
                .map_err(error)?;
            out.write_all(&json).map_err(error)?;
            if let Some(path) = m.wav_path.filter(|_| !m.missing) {
                let mut wav = fs::File::open(path).map_err(error)?;
                if std::io::copy(&mut wav, &mut out).map_err(error)? != m.bytes {
                    return Err("Audio changed".into());
                }
            }
        }
        out.write_all(&0u32.to_le_bytes()).map_err(error)?;
        out.finish().map_err(error)?.sync_all().map_err(error)?;
        fs::rename(&temp, &path).map_err(error)?;
        Ok(())
    };
    if let Err(e) = write() {
        let _ = fs::remove_file(temp);
        return Err(e);
    }
    Ok(id)
}

#[derive(Default)]
struct NewFiles(Vec<PathBuf>);
impl Drop for NewFiles {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = fs::remove_file(p);
        }
    }
}
fn restore(a: &Archive, id: &str) -> Result<usize> {
    let path = backup_path(&directory(a)?, id)?;
    Archive::size(&path)?.ok_or("Missing backup")?;
    let mut input = GzDecoder::new(fs::File::open(path).map_err(error)?);
    let mut header = [0; 4];
    input.read_exact(&mut header).map_err(error)?;
    if &header != b"WMA1" {
        return Err("Unsupported backup".into());
    }
    let mut db = a.db.lock().map_err(error)?;
    let tx = db.transaction().map_err(error)?;
    idle(&tx)?;
    let mut files = NewFiles::default();
    let mut count = 0;
    loop {
        input.read_exact(&mut header).map_err(error)?;
        let len = u32::from_le_bytes(header) as usize;
        if len == 0 {
            break;
        }
        if len > 128 * 1024 * 1024 {
            return Err("Invalid record".into());
        }
        let mut json = vec![0; len];
        input.read_exact(&mut json).map_err(error)?;
        let r: Record = serde_json::from_slice(&json).map_err(error)?;
        let dual = r.data["source"] == "both";
        let wav = a.path(&r.id, dual)?;
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM meetings WHERE id=?)",
                [&r.id],
                |row| row.get(0),
            )
            .map_err(error)?;
        let mut audio = (&mut input).take(r.audio);
        if exists {
            if std::io::copy(&mut audio, &mut std::io::sink()).map_err(error)? != r.audio {
                return Err("Short audio".into());
            }
            continue;
        }
        if !r.data["segments"].as_array().is_some_and(|rows| {
            rows.iter().all(|s| {
                s["text"].is_string()
                    && s["speaker_id"].is_string()
                    && s["start_ms"].is_u64()
                    && s["end_ms"].is_u64()
            })
        }) || !r.data["names"]
            .as_object()
            .is_some_and(|names| names.values().all(Value::is_string))
            || !r.data["sourceName"].is_string()
            || !matches!(r.data["source"].as_str(), Some("mic" | "sck" | "both" | "import"))
            || !r.data["createdAt"].is_string()
            || !r.data["durationMs"].is_number()
            || r.data
                .get("marks")
                .is_some_and(|v| !v.as_array().is_some_and(|a| a.iter().all(Value::is_number)))
            || r.data
                .get("tags")
                .is_some_and(|v| !v.as_array().is_some_and(|a| a.iter().all(Value::is_string)))
            || !r.data["title"].is_string()
        {
            return Err("Invalid meeting".into());
        }
        if r.missing && (r.audio > 0 || Archive::size(&wav)?.is_some()) {
            return Err("Unexpected audio".into());
        }
        if r.audio > 0 {
            let mut out = fs::File::create_new(&wav).map_err(error)?;
            files.0.push(wav);
            if std::io::copy(&mut audio, &mut out).map_err(error)? != r.audio {
                return Err("Short audio".into());
            }
            out.sync_all().map_err(error)?;
        }
        tx.execute(
            "INSERT INTO meetings(id,data,audio,dual,state) VALUES(?,?,?,?,?)",
            params![
                r.id,
                r.data.to_string(),
                r.audio > 0 || r.missing,
                dual,
                if r.interrupted { "interrupted" } else { "done" }
            ],
        )
        .map_err(error)?;
        if let Some(snapshot) = r.snapshot {
            tx.execute(
                "INSERT INTO assistant_snapshots VALUES(?,?)",
                params![r.id, snapshot.to_string()],
            )
            .map_err(error)?;
        }
        for turn in r.chat {
            append_chat(&tx, &r.id, turn)?;
        }
        count += 1;
    }
    // Read through EOF before committing so gzip checks the trailer.
    if input.read(&mut [0; 1]).map_err(error)? != 0 {
        return Err("Trailing backup data".into());
    }
    tx.commit().map_err(error)?;
    files.0.clear();
    Ok(count)
}
#[tauri::command]
pub async fn meeting_backup(
    archive: tauri::State<'_, Archive>,
    action: String,
    id: Option<String>,
) -> Result<Value> {
    let a = archive.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&a)?;
        match action.as_str() {
            "create" => Ok(Value::String(create(&a)?)),
            "restore" => Ok(Value::from(restore(
                &a,
                id.as_deref().ok_or("Missing id")?,
            )?)),
            "show" => {
                #[cfg(target_os = "macos")]
                std::process::Command::new("/usr/bin/open")
                    .arg(dir)
                    .spawn()
                    .map_err(error)?;
                Ok(Value::Null)
            }
            "list" => {
                let mut rows = vec![];
                for file in fs::read_dir(&dir).map_err(error)? {
                    let path = file.map_err(error)?.path();
                    let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if backup_path(&dir, id).ok().as_ref() != Some(&path) {
                        continue;
                    }
                    let bytes = Archive::size(&path)?.unwrap_or_default();
                    let created = fs::metadata(path.clone())
                        .and_then(|m| m.modified())
                        .map_err(error)?
                        .duration_since(UNIX_EPOCH)
                        .map_err(error)?
                        .as_secs();
                    rows.push(Info {
                        id: id.into(),
                        created,
                        bytes,
                    });
                }
                rows.sort_by_key(|row| std::cmp::Reverse(row.created));
                serde_json::to_value(rows).map_err(error)
            }
            _ => Err("Invalid action".into()),
        }
    })
    .await
    .map_err(error)?
}
#[test]
fn rollback_and_keep_existing() {
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let a = Archive::open(&root).unwrap();
    let data = serde_json::json!({"title":"test","durationMs":1500,"createdAt":"2026-01-01T00:00:00Z","sourceName":"mic","source":"import","names":{},"segments":[],"marks":[300]});
    let m = a.create(data.clone(), true).unwrap();
    assert!(create(&a).is_err());
    let path = m.wav_path.unwrap();
    fs::write(&path, b"sound").unwrap();
    a.save(m.id.clone(), data.clone(), true).unwrap();
    append_chat(
        &a.db.lock().unwrap(),
        &m.id,
        serde_json::json!({"id":"1","answer":"test"}),
    )
    .unwrap();
    let id = create(&a).unwrap();
    assert_eq!(restore(&a, &id).unwrap(), 0);
    a.remove(m.id.clone(), false).unwrap();
    let backup = backup_path(&directory(&a).unwrap(), &id).unwrap();
    let bytes = fs::read(&backup).unwrap();
    fs::write(&backup, &bytes[..bytes.len() - 4]).unwrap();
    assert!(restore(&a, &id).is_err());
    assert!(!path.exists());
    fs::write(&backup, &bytes).unwrap();
    assert_eq!(restore(&a, &id).unwrap(), 1);
    assert_eq!(fs::read(path).unwrap(), b"sound");
    let db = a.db.lock().unwrap();
    assert_eq!(read_chat(&db, &m.id).unwrap().len(), 1);
    assert_eq!(a.entry(&db, m.id).unwrap().data, data);
    drop(db);
    let missing = a.create(data.clone(), true).unwrap();
    a.save(missing.id.clone(), data, true).unwrap();
    let id = create(&a).unwrap();
    a.remove(missing.id.clone(), false).unwrap();
    assert_eq!(restore(&a, &id).unwrap(), 1);
    assert!(a.entry(&a.db.lock().unwrap(), missing.id).unwrap().missing);
    drop(a);
    fs::remove_dir_all(root).unwrap();
}
