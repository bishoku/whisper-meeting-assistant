pub mod import;
pub mod backup;
pub mod memory;
pub mod notes;
pub mod voice;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use uuid::Uuid;

#[derive(Clone)]
pub struct Archive {
    db: std::sync::Arc<Mutex<Connection>>,
    recordings: PathBuf,
    _lease: std::sync::Arc<fs::File>,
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
    snapshot: Option<Value>,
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
        // A second process must never mark an ongoing recording as interrupted.
        let lease = fs::File::options()
            .create(true)
            .write(true)
            .truncate(false)
            .open(root.join("archive.lock"))
            .map_err(error)?;
        lease
            .try_lock()
            .map_err(|_| "Archive already open".to_owned())?;
        let db = Connection::open(root.join("meetings.sqlite3")).map_err(error)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS voice_vault (id INTEGER PRIMARY KEY CHECK(id=1), payload BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS meetings (
            id TEXT PRIMARY KEY, data TEXT NOT NULL, audio INTEGER NOT NULL,
            dual INTEGER NOT NULL, state TEXT NOT NULL, deleting INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS assistant_snapshots (
            meeting_id TEXT PRIMARY KEY, content TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS clear_assistant AFTER DELETE ON meetings
        BEGIN DELETE FROM assistant_snapshots WHERE meeting_id=OLD.id; END;
        CREATE TABLE IF NOT EXISTS meeting_chats (
            meeting_id TEXT NOT NULL, turn_id TEXT NOT NULL, content TEXT NOT NULL,
            PRIMARY KEY(meeting_id,turn_id)
        );
        CREATE TRIGGER IF NOT EXISTS clear_meeting_chat AFTER DELETE ON meetings
        BEGIN DELETE FROM meeting_chats WHERE meeting_id=OLD.id; END;
        UPDATE meetings SET state='interrupted' WHERE state='live';",
        )
        .map_err(error)?;
        import::recover(&db,&recordings)?;
        notes::init(&db)?;
        memory::init(&db)?;
        Ok(Self {
            db: std::sync::Arc::new(Mutex::new(db)),
            recordings,
            _lease: std::sync::Arc::new(lease),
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
        let (json, audio, dual, state, deleting, snapshot): (String, bool, bool, String, bool, Option<String>) = db
            .query_row(
                "SELECT data,audio,dual,state,deleting,s.content FROM meetings LEFT JOIN assistant_snapshots s ON s.meeting_id=id WHERE id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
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
            snapshot: snapshot.and_then(|s| serde_json::from_str(&s).ok()),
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
    // A late LLM reply must not overwrite edits to the meeting or recreate a deleted record.
    fn snapshot(&self, id: &str, value: Option<Value>) -> Result<()> {
        let db = self.db.lock().map_err(error)?;
        if let Some(value) = value {
            if value["version"] != 1 || !value["summary"].is_string() {
                return Err("Geçersiz analiz.".into());
            }
            if db
                .execute(
                    "INSERT OR REPLACE INTO assistant_snapshots(meeting_id,content)
                SELECT id,? FROM meetings WHERE id=? AND deleting=0",
                    params![value.to_string(), id],
                )
                .map_err(error)?
                == 0
            {
                return Err("Toplantı bulunamadı.".into());
            }
        } else {
            db.execute("DELETE FROM assistant_snapshots WHERE meeting_id=?", [id])
                .map_err(error)?;
        }
        Ok(())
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

fn read_chat(db: &Connection, id: &str) -> Result<Vec<Value>> {
    let mut stmt = db
        .prepare("SELECT content FROM meeting_chats WHERE meeting_id=? ORDER BY rowid")
        .map_err(error)?;
    let rows = stmt
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(error)?;
    rows.map(|r| serde_json::from_str(&r.map_err(error)?).map_err(error))
        .collect()
}

fn append_chat(db: &Connection, id: &str, turn: Value) -> Result<()> {
    let turn_id = turn["id"].as_str().ok_or("Yanıt kimliği eksik.")?;
    if db
        .execute(
            "INSERT INTO meeting_chats(meeting_id,turn_id,content)
        SELECT id,?,? FROM meetings WHERE id=? AND state='done' AND deleting=0",
            params![turn_id, turn.to_string(), id],
        )
        .map_err(error)?
        == 0
    {
        return Err("Sohbet için tamamlanmış toplantı gerekli.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn meeting_chat(archive: tauri::State<Archive>, id: String) -> Result<Vec<Value>> {
    let db = archive.db.lock().map_err(error)?;
    read_chat(&db, &id)
}
#[tauri::command]
pub fn save_chat_turn(archive: tauri::State<Archive>, id: String, turn: Value) -> Result<()> {
    let db = archive.db.lock().map_err(error)?;
    append_chat(&db, &id, turn)
}
#[tauri::command]
pub fn delete_chat(
    archive: tauri::State<Archive>,
    id: String,
    turn_id: Option<String>,
) -> Result<()> {
    let db = archive.db.lock().map_err(error)?;
    db.execute(
        "DELETE FROM meeting_chats WHERE meeting_id=?1 AND (?2 IS NULL OR turn_id=?2)",
        params![id, turn_id],
    )
    .map_err(error)?;
    Ok(())
}

#[tauri::command]
pub fn save_snapshot(
    archive: tauri::State<Archive>,
    id: String,
    snapshot: Option<Value>,
) -> Result<()> {
    archive.snapshot(&id, snapshot)
}

#[tauri::command]
pub fn list_meetings(archive: tauri::State<Archive>) -> Result<Vec<Entry>> {
    let db = archive.db.lock().map_err(error)?;
    read_entries(&archive, &db)
}
fn read_entries(archive: &Archive, db: &Connection) -> Result<Vec<Entry>> {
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
    fn chat_is_scoped_and_removed_with_meeting() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let data = serde_json::json!({});
        let m = a.create(data.clone(), false).unwrap();
        let turn = serde_json::json!({"id":"test","answer":"hello"});
        assert!(append_chat(&a.db.lock().unwrap(), &m.id, turn.clone()).is_err());
        a.save(m.id.clone(), data, true).unwrap();
        append_chat(&a.db.lock().unwrap(), &m.id, turn.clone()).unwrap();
        drop(a);
        let a = Archive::open(&root).unwrap();
        assert_eq!(
            read_chat(&a.db.lock().unwrap(), &m.id).unwrap(),
            vec![turn.clone()]
        );
        assert!(read_chat(&a.db.lock().unwrap(), "other")
            .unwrap()
            .is_empty());
        a.remove(m.id.clone(), false).unwrap();
        assert!(read_chat(&a.db.lock().unwrap(), &m.id).unwrap().is_empty());
        assert!(append_chat(&a.db.lock().unwrap(), &m.id, turn).is_err());
        drop(a);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn snapshot_is_independent() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let m = a.create(serde_json::json!({}), false).unwrap();
        let snap = serde_json::json!({"version":1,"summary":"test"});
        a.snapshot(&m.id, Some(snap.clone())).unwrap();
        let saved = a
            .save(m.id.clone(), serde_json::json!({"title":"new"}), true)
            .unwrap();
        assert_eq!(saved.snapshot, Some(snap.clone()));
        a.snapshot(&m.id, None).unwrap();
        assert!(a
            .entry(&a.db.lock().unwrap(), m.id.clone())
            .unwrap()
            .snapshot
            .is_none());
        a.snapshot(&m.id, Some(snap.clone())).unwrap();
        a.remove(m.id.clone(), false).unwrap();
        assert!(a.snapshot(&m.id, Some(snap)).is_err());
        assert_eq!(
            a.db.lock()
                .unwrap()
                .query_row("SELECT count(*) FROM assistant_snapshots", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        drop(a);
        std::fs::remove_dir_all(root).unwrap()
    }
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
    fn audio_only_preserves_meeting_analysis_and_chat_after_restart() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let data = serde_json::json!({
            "source":"sck","title":"Example","language":"en","favorite":true,"tags":["work"],
            "segments":[{"speaker_id":"speaker_0","text":"Hello"}],
            "names":{"speaker_0":"Alex"},"notes":{"text":"Plan"}
        });
        let m = a.create(data.clone(), true).unwrap();
        let path = m.wav_path.unwrap();
        fs::write(&path, [1u8; 1024]).unwrap();
        a.save(m.id.clone(), data.clone(), true).unwrap();
        let snapshot = serde_json::json!({"version":1,"summary":"Overview"});
        a.snapshot(&m.id, Some(snapshot.clone())).unwrap();
        let turn = serde_json::json!({"id":"1","question":"When?","answer":"Today"});
        append_chat(&a.db.lock().unwrap(), &m.id, turn.clone()).unwrap();
        a.remove(m.id.clone(), true).unwrap();
        assert!(!path.exists());
        drop(a);
        let a = Archive::open(&root).unwrap();
        let row = a.entry(&a.db.lock().unwrap(), m.id.clone()).unwrap();
        assert_eq!(row.data, data);
        assert_eq!(row.snapshot, Some(snapshot));
        assert_eq!(read_chat(&a.db.lock().unwrap(), &m.id).unwrap(), vec![turn]);
        assert!(row.wav_path.is_none() && !row.missing && !row.deletion_pending);
        assert_eq!(row.bytes, 0);
        drop(a);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reopen_last_checkpoint_and_finish() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let id = a
            .create(serde_json::json!({"segments":[]}), false)
            .unwrap()
            .id;
        let data = serde_json::json!({"segments":[{"text":"hello"}],"marks":[500]});
        let snapshot = serde_json::json!({"version":1,"summary":"decision"});
        a.save(id.clone(), data.clone(), false).unwrap();
        a.snapshot(&id, Some(snapshot.clone())).unwrap();
        drop(a);
        let a = Archive::open(&root).unwrap();
        let recovered = a.entry(&a.db.lock().unwrap(), id.clone()).unwrap();
        assert!(recovered.interrupted);
        assert_eq!(recovered.data, data);
        assert_eq!(recovered.snapshot, Some(snapshot));
        a.save(id.clone(), recovered.data, true).unwrap();
        drop(a);
        let a = Archive::open(&root).unwrap();
        assert!(!a.entry(&a.db.lock().unwrap(), id).unwrap().interrupted);
        drop(a);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn archive_lifecycle() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let data = serde_json::json!({"source":"both","segments":["test"]});
        let x = a.create(data.clone(), true).unwrap();
        assert!(Archive::open(&root).is_err());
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

#[cfg(test)]
#[test]
#[ignore = "Synthetic archive load and serialization benchmark"]
fn archive_benchmark() {
    use std::time::Instant;
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let a = Archive::open(&root).unwrap();
    let segments:Vec<_>=(0..360).map(|i|serde_json::json!({"text":format!("We will review the product roadmap and schedule the next planning session number {i}."),"speaker_id":format!("speaker_{}",i%8),"channel":"System","start_ms":i*5000,"end_ms":i*5000+4800})).collect();
    let mut db = a.db.lock().unwrap();
    let mut n = 0;
    for total in [100, 500, 1000] {
        let tx = db.transaction().unwrap();
        while n < total {
            let data = serde_json::json!({"title":format!("Planning session {n}"), "source":"sck","language":"en","names":{},"durationMs":1800000,"createdAt":"2026-01-01T12:00:00Z","segments":segments});
            tx.execute(
                "INSERT INTO meetings(id,data,audio,dual,state) VALUES(?,?,0,0,'done')",
                params![Uuid::new_v4().to_string(), data.to_string()],
            )
            .unwrap();
            n += 1;
        }
        tx.commit().unwrap();
        for pass in 1..=3 {
            let t = Instant::now();
            let rows = read_entries(&a, &db).unwrap();
            let load = t.elapsed().as_millis();
            let t = Instant::now();
            let payload = serde_json::to_vec(&rows).unwrap();
            println!(
                "archive={} pass={} load_ms={} serialize_ms={} bytes={}",
                total,
                pass,
                load,
                t.elapsed().as_millis(),
                payload.len()
            );
            assert_eq!(rows.len(), total);
        }
    }
    drop(db);
    drop(a);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
#[test]
#[ignore = "Compare candidate retrieval on a standalone synthetic database"]
fn search_benchmark() {
    use std::time::Instant;
    let mut db = Connection::open("").unwrap();
    let body = (0..360).map(|i|format!("We will review the product roadmap and schedule the next planning session number {i}.")).collect::<Vec<_>>().join("\n").to_lowercase();
    db.execute_batch("CREATE TABLE search_docs(id INTEGER PRIMARY KEY, title TEXT, body TEXT)")
        .unwrap();
    let tx = db.transaction().unwrap();
    for i in 1..=1000 {
        tx.execute(
            "INSERT INTO search_docs VALUES(?,?,?)",
            params![i, format!("Planning session {i}"), body],
        )
        .unwrap();
    }
    tx.commit().unwrap();
    let size = |db: &Connection| {
        db.query_row(
            "SELECT page_count * page_size FROM pragma_page_count,pragma_page_size",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    let base = size(&db);
    let t = Instant::now();
    let fts=db.execute_batch("CREATE VIRTUAL TABLE idx USING fts5(body,content='search_docs',content_rowid='id',tokenize='trigram'); INSERT INTO idx(idx) VALUES('rebuild')");
    println!(
        "sqlite={} base_bytes={base} index_bytes={} index_ms={} fts={fts:?}",
        rusqlite::version(),
        size(&db) - base,
        t.elapsed().as_millis()
    );
    for (name,sql) in [
        ("titles","SELECT id,title FROM search_docs"),
        ("scan","SELECT id,title FROM search_docs WHERE instr(body,?1)>0"),
        ("fts","SELECT id,title FROM search_docs WHERE id IN (SELECT rowid FROM idx WHERE idx MATCH ?1)")
    ]{
        if name=="fts" && fts.is_err(){continue}
        let mut stmt=db.prepare(sql).unwrap();
        for q in ["no-match","roadmap","number 359."]{
            let arg=if name=="fts"{format!("\"{q}\"")}else{q.to_string()};
            let mut times=Vec::new();
            for _ in 0..11{
                let t=Instant::now();
                let mut rows=if name=="titles"{stmt.query([])}else{stmt.query([&arg])}.unwrap();
                let mut hits=vec![];
                while let Some(row)=rows.next().unwrap(){hits.push((row.get::<_,i64>(0).unwrap(),row.get::<_,String>(1).unwrap()));}
                assert_eq!(hits.len(),if q=="no-match" && name!="titles"{0}else{1000});
                times.push(t.elapsed().as_micros());
            }
            times.sort_unstable();
            println!("{name} {q} median_us={}",times[5]);
            if name=="titles"{break}
        }
    }
}
