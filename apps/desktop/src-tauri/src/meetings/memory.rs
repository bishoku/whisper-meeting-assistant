// The archive owns all derived data. Only completed, included meetings can be read.
use super::{error, params, Archive, Connection, Result, Value};
use ort::{session::Session, value::Tensor};
use rusqlite::OptionalExtension;
use serde_json::json;
use std::{
    collections::HashSet,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
};
use tauri::Manager;
use tokenizers::Tokenizer;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch("
 CREATE TABLE IF NOT EXISTS memory_docs(id TEXT,kind TEXT,idx INTEGER,at INTEGER,person TEXT,body TEXT,vector BLOB);
 CREATE INDEX IF NOT EXISTS memory_by_id ON memory_docs(id);
 CREATE TABLE IF NOT EXISTS memory_ready(id TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS memory_history(scope TEXT,entry TEXT);
 CREATE VIEW IF NOT EXISTS memory_visible AS SELECT m.id,m.data,s.content FROM meetings m LEFT JOIN assistant_snapshots s ON s.meeting_id=m.id
 WHERE state='done' AND deleting=0 AND NOT coalesce(json_extract(data,'$.memoryOff'),0);
 CREATE TRIGGER IF NOT EXISTS memory_reset AFTER DELETE ON memory_ready BEGIN
 DELETE FROM memory_docs WHERE id=old.id; END;
 CREATE TRIGGER IF NOT EXISTS memory_delete AFTER DELETE ON meetings BEGIN
 DELETE FROM memory_ready WHERE id=old.id;
 DELETE FROM memory_history WHERE instr(entry,old.id)>0; END;
 CREATE TRIGGER IF NOT EXISTS memory_update AFTER UPDATE OF data,state ON meetings WHEN old.data<>new.data OR old.state<>new.state BEGIN
 DELETE FROM memory_ready WHERE id=old.id;
 DELETE FROM memory_history WHERE instr(entry,old.id)>0 AND json_extract(new.data,'$.memoryOff')=1; END;
 CREATE TRIGGER IF NOT EXISTS memory_snapshot AFTER INSERT ON assistant_snapshots BEGIN DELETE FROM memory_ready WHERE id=new.meeting_id; END;
 CREATE TRIGGER IF NOT EXISTS memory_no_snapshot AFTER DELETE ON assistant_snapshots BEGIN DELETE FROM memory_ready WHERE id=old.meeting_id; END;").map_err(error)
}
struct Model {
    session: Session,
    tok: Tokenizer,
}
impl Model {
    fn load(dir: &Path) -> Result<Self> {
        let mut tok = Tokenizer::from_file(dir.join("tokenizer.json")).map_err(error)?;
        tok.with_padding(None);
        let session = Session::builder()
            .map_err(error)?
            .with_intra_threads(2)
            .map_err(error)?
            .commit_from_file(dir.join("model_quantized.onnx"))
            .map_err(error)?;
        Ok(Self { session, tok })
    }
    fn embed(&mut self, text: &str) -> Result<Vec<f32>> {
        let enc = self.tok.encode(text, true).map_err(error)?;
        let ids = enc.get_ids().iter().map(|x| *x as i64).collect::<Vec<_>>();
        let n = ids.len();
        let tensor = |v: Vec<i64>| Tensor::from_array(([1, n], v)).map_err(error);
        let output=self.session.run(ort::inputs!["input_ids"=>tensor(ids)?,"attention_mask"=>tensor(vec![1;n])?,"token_type_ids"=>tensor(vec![0;n])?]).map_err(error)?;
        let (_, raw) = output[0].try_extract_tensor::<f32>().map_err(error)?;
        if raw.len() != n * 384 {
            return Err("Unexpected MiniLM output".into());
        }
        let mut v = vec![0f32; 384];
        for row in raw.chunks_exact(384) {
            for (x, y) in v.iter_mut().zip(row) {
                *x += y
            }
        }
        let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-9);
        for x in &mut v {
            *x /= norm
        }
        Ok(v)
    }
}
static MODEL: Mutex<Option<Model>> = Mutex::new(None);
static EPOCH: AtomicUsize = AtomicUsize::new(0);
fn model<T>(root: &Path, f: impl FnOnce(&mut Model) -> Result<T>) -> Result<T> {
    let mut m = MODEL.lock().map_err(error)?;
    if m.is_none() {
        *m = Some(Model::load(root)?)
    }
    f(m.as_mut().unwrap())
}
pub(super) fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
pub(super) fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(super) fn person<'a>(data: &'a Value, s: &'a Value) -> &'a str {
    let id = string(&s["speaker_id"]);
    data["names"][id]
        .as_str()
        .filter(|n| !n.is_empty())
        .unwrap_or(id)
}
fn snapshot(v: &Value) -> String {
    match v {
        Value::Object(map) => map
            .iter()
            .map(|(k, v)| format!("{k} {}", snapshot(v)))
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Array(a) => a.iter().map(snapshot).collect::<Vec<_>>().join("\n"),
        _ => string(v).to_owned(),
    }
}
struct Doc {
    kind: &'static str,
    i: i64,
    at: i64,
    name: String,
    body: String,
}
fn docs(d: &Value, s: &Value) -> Vec<Doc> {
    let mut docs = Vec::new();
    for (kind, text) in [
        (
            "meeting",
            format!(
                "{} {}",
                string(&d["title"]),
                array(&d["tags"])
                    .iter()
                    .map(string)
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
        ),
        ("notes", string(&d["notes"]["text"]).to_owned()),
        ("snapshot", snapshot(s)),
    ] {
        if !text.trim().is_empty() {
            docs.push(Doc {
                kind,
                i: -1,
                at: 0,
                name: String::new(),
                body: text,
            })
        }
    }
    for (i, line) in array(&d["segments"]).iter().enumerate() {
        let name = person(d, line);
        let text = string(&line["text"]).trim();
        if text.is_empty() {
            continue;
        }
        let at = line["start_ms"].as_i64().unwrap_or_default();
        if let Some(last) = docs.last_mut().filter(|l| {
            l.kind == "transcript"
                && l.name == name
                && l.body.len() + text.len() < 300
                && at - l.at < 30000
        }) {
            last.body.push(' ');
            last.body.push_str(text)
        } else {
            docs.push(Doc {
                kind: "transcript",
                i: i as i64,
                at,
                name: name.into(),
                body: text.into(),
            })
        }
    }
    docs
}
pub(super) fn sync_one(a: &Archive, root: &Path, epoch: usize) -> Result<bool> {
    let row:Option<(String,String,Option<String>)>=a.db.lock().map_err(error)?.query_row("SELECT id,data,content FROM memory_visible WHERE id NOT IN (SELECT id FROM memory_ready) ORDER BY json_extract(data,'$.createdAt') DESC LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(error)?;
    let Some((id, raw, content)) = row else {
        return Ok(false);
    };
    let d = serde_json::from_str(&raw).map_err(error)?;
    let s = serde_json::from_str(content.as_deref().unwrap_or("null")).map_err(error)?;
    let mut rows = Vec::new();
    for doc in docs(&d, &s) {
        let mut rest = doc.body.as_str();
        while !rest.is_empty() {
            if EPOCH.load(Ordering::SeqCst) != epoch {
                return Ok(false);
            }
            let (len, vector) = model(root, |m| {
                let sample = rest.chars().take(650).collect::<String>();
                let enc = m.tok.encode(sample.as_str(), false).map_err(error)?;
                let len = enc
                    .get_offsets()
                    .get(116)
                    .map(|x| x.1)
                    .filter(|n| *n > 0)
                    .unwrap_or(sample.len());
                Ok((
                    len,
                    m.embed(&sample[..len])?
                        .into_iter()
                        .flat_map(f32::to_le_bytes)
                        .collect::<Vec<_>>(),
                ))
            })?;
            rows.push((
                doc.kind,
                doc.i,
                doc.at,
                doc.name.clone(),
                rest[..len].to_owned(),
                vector,
            ));
            rest = rest[len..].trim_start();
        }
    }
    let mut db = a.db.lock().map_err(error)?;
    if EPOCH.load(Ordering::SeqCst) != epoch {
        return Ok(false);
    }
    let tx = db.transaction().map_err(error)?;
    if tx.execute("INSERT OR IGNORE INTO memory_ready SELECT id FROM memory_visible WHERE id=? AND data=? AND content IS ?",params![id,raw,content]).map_err(error)?==1{
 let mut stmt=tx.prepare("INSERT INTO memory_docs VALUES(?,?,?,?,?,?,?)").map_err(error)?;
 for (kind,i,at,name,text,v) in rows{stmt.execute(params![id,kind,i,at,name,text,v]).map_err(error)?;}
 }
    tx.commit().map_err(error)?;
    Ok(true)
}
#[tauri::command]
pub async fn memory_sync(app: tauri::AppHandle, action: String) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let a = app.state::<Archive>();
        if action == "next" {
            return sync_one(
                &a,
                &app.path()
                    .resource_dir()
                    .map_err(error)?
                    .join("resources/memory"),
                EPOCH.load(Ordering::SeqCst),
            );
        }
        if action != "idle" {
            EPOCH.fetch_add(1, Ordering::SeqCst);
        }
        if action == "clear" {
            a.db.lock()
                .map_err(error)?
                .execute("DELETE FROM memory_ready", [])
                .map_err(error)?;
        }
        *MODEL.lock().map_err(error)? = None;
        Ok(false)
    })
    .await
    .map_err(error)?
}
#[tauri::command]
pub fn memory_history(
    archive: tauri::State<'_, Archive>,
    scope: String,
    action: String,
    turn: Option<Value>,
) -> Result<Vec<Value>> {
    let db = archive.db.lock().map_err(error)?;
    if action == "clear" {
        db.execute("DELETE FROM memory_history WHERE scope=?", [&scope])
            .map_err(error)?;
    }
    if let Some(v) = turn {
        for id in array(&v["refs"]) {
            if !db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM meetings WHERE id=? AND state IN ('done','live') AND deleting=0 AND NOT coalesce(json_extract(data,'$.memoryOff'),0))",
                    [string(id)],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(error)?
            {
                return Err("Archive changed".into());
            }
        }
        db.execute(
            "INSERT INTO memory_history VALUES(?,?)",
            params![scope, v.to_string()],
        )
        .map_err(error)?;
    }
    let mut stmt = db
        .prepare("SELECT entry FROM memory_history WHERE scope=? ORDER BY rowid DESC LIMIT 50")
        .map_err(error)?;
    let rows = stmt
        .query_map([scope], |r| r.get::<_, String>(0))
        .map_err(error)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(serde_json::from_str(&row.map_err(error)?).map_err(error)?)
    }
    out.reverse();
    Ok(out)
}

pub(super) fn fold(s: &str) -> String {
    s.to_lowercase().replace('\u{307}', "").replace('ı', "i")
}
fn matches_filter(v: &str, q: &str) -> bool {
    q.is_empty() || fold(v).contains(&fold(q))
}
fn cosine(blob: &[u8], v: &[f32]) -> f32 {
    blob.chunks_exact(4)
        .zip(v)
        .map(|(x, y)| f32::from_le_bytes(x.try_into().unwrap()) * y)
        .sum()
}
// BM25 statistics are scoped to the filtered archive, so unrelated meetings
// cannot influence the ranking. Keep only candidates after the first pass.
#[derive(Default)]
struct Lexical {
    documents: f32,
    total_len: f32,
    df: Vec<f32>,
    matches: Vec<(usize, f32, Vec<(usize, f32)>)>,
}
impl Lexical {
    fn observe(&mut self, terms: &[&str], body: &str, index: usize) {
        let words: Vec<_> = body
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .collect();
        self.documents += 1.;
        self.total_len += words.len() as f32;
        self.df.resize(terms.len(), 0.);
        let mut counts = Vec::new();
        for (i, term) in terms.iter().enumerate() {
            let tf = words.iter().filter(|w| *w == term).count();
            if tf > 0 {
                self.df[i] += 1.;
                counts.push((i, tf as f32));
            }
        }
        if !counts.is_empty() {
            self.matches.push((index, words.len() as f32, counts));
        }
    }
    fn boost(self, scored: &mut [(f32, Value)]) {
        let avg = self.total_len / self.documents.max(1.);
        for (index, len, counts) in self.matches {
            let mut score = 0.;
            for (i, tf) in counts {
                let idf = ((self.documents + 1.) / (self.df[i] + 0.5)).ln();
                score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * len / avg.max(1.)));
            }
            scored[index].0 += 0.25 * score / (score + 2.);
        }
    }
}
pub(super) fn query(
    a: &Archive,
    root: &Path,
    allowed: &[String],
    op: &str,
    args: &Value,
) -> Result<Vec<Value>> {
    let arg = |key: &str| string(&args[key]);
    let limit = args["limit"].as_u64().unwrap_or(8).clamp(1, 30) as usize;
    let search = matches!(
        op,
        "semantic_search" | "keyword_search" | "get_related_meetings"
    );
    let q = fold(arg("query").trim());
    if search && (q.is_empty() || q.len() > 2048) {
        return Err("Provide a short query".into());
    }
    let vector = if search && op != "keyword_search" {
        model(root, |m| m.embed(&q))?
    } else {
        vec![]
    };
    let scope: HashSet<_> = allowed.iter().map(String::as_str).collect();
    let db = a.db.lock().map_err(error)?;
    let mut meta=db.prepare("SELECT id,json_extract(data,'$.title'),json_extract(data,'$.createdAt'),json_extract(data,'$.tags') FROM memory_visible ORDER BY 3 DESC").map_err(error)?;
    let mut rows = meta.query([]).map_err(error)?;
    let mut docs = db
        .prepare("SELECT kind,idx,at,person,body,vector FROM memory_docs WHERE id=?")
        .map_err(error)?;
    let mut scored = Vec::<(f32, Value)>::new();
    let terms: Vec<_> = q
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .take(24)
        .collect();
    let mut lexical = Lexical::default();
    let mut distinct = HashSet::new();
    while let Some(row) = rows.next().map_err(error)? {
        let id: String = row.get(0).map_err(error)?;
        if !scope.contains(id.as_str())
            || (!arg("meeting").is_empty() && arg("meeting") != id)
            || arg("exclude") == id
        {
            continue;
        }
        let title: String = row.get(1).map_err(error)?;
        let date: String = row.get(2).map_err(error)?;
        let tags: Value = serde_json::from_str(
            &row.get::<_, Option<String>>(3)
                .map_err(error)?
                .unwrap_or_default(),
        )
        .unwrap_or(json!([]));
        let day = date.get(..10).unwrap_or(&date);
        if day < arg("from")
            || (!arg("to").is_empty() && day > arg("to"))
            || (!arg("tag").is_empty()
                && !array(&tags)
                    .iter()
                    .any(|v| fold(string(v)) == fold(arg("tag"))))
        {
            continue;
        }
        let hit = |kind: &str, i: i64, at: i64, name: &str, text: &str| json!({"meeting":id,"title":title,"date":date,"kind":kind,"index":i,"at":at,"speaker":name,"text":text});
        if search {
            let mut lines = docs.query([&id]).map_err(error)?;
            while let Some(r) = lines.next().map_err(error)? {
                let name: String = r.get(3).map_err(error)?;
                if !matches_filter(&name, arg("speaker")) {
                    continue;
                }
                let text: String = r.get(4).map_err(error)?;
                let body = fold(&format!("{name} {text}"));
                let count = q.split_whitespace().count().max(1);
                let coverage =
                    q.split_whitespace().filter(|w| body.contains(w)).count() as f32 / count as f32;
                let exact = body.contains(&q);
                let similarity = if vector.is_empty() {
                    0.
                } else {
                    cosine(
                        r.get_ref(5).map_err(error)?.as_blob().map_err(error)?,
                        &vector,
                    )
                };
                let keep = exact || (!vector.is_empty() && (similarity >= 0.34 || coverage >= 0.6));
                let before = lexical.matches.len();
                lexical.observe(&terms, &body, scored.len());
                if !keep {
                    lexical.matches.truncate(before);
                    continue;
                }
                let score = similarity + coverage * 0.22 + if exact { 0.35 } else { 0. };
                let kind: String = r.get(0).map_err(error)?;
                scored.push((
                    score,
                    hit(
                        &kind,
                        r.get(1).map_err(error)?,
                        r.get(2).map_err(error)?,
                        &name,
                        &text,
                    ),
                ));
            }
            continue;
        }
        if op == "list_meetings" && arg("speaker").is_empty() {
            scored.push((0., hit("meeting", -1, 0, "", &tags.to_string())));
            if scored.len() >= limit {
                break;
            }
            continue;
        }
        if arg("meeting").is_empty() && op != "list_meetings" {
            return Err("Specify meeting id".into());
        }
        let (raw, content): (String, Option<String>) = db
            .query_row(
                "SELECT data,content FROM memory_visible WHERE id=?",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(error)?;
        let d: Value = serde_json::from_str(&raw).map_err(error)?;
        let lines = array(&d["segments"]);
        let mut people = std::collections::BTreeMap::new();
        for l in lines {
            let name = person(&d, l);
            if matches_filter(name, arg("speaker")) {
                *people.entry(name).or_insert(0) += 1
            }
        }
        if !arg("speaker").is_empty() && people.is_empty() {
            continue;
        }
        let summary=match op{
 "list_meetings"=>tags.to_string(),
 "list_speakers"=>json!(people).to_string(),
 "get_meeting_stats"=>json!({"durationMs":d["durationMs"],"segments":lines.len(),"speakers":people.len(),"tags":tags}).to_string(),
 "get_meeting_notes"=>string(&d["notes"]["text"]).to_owned(),
 "get_meeting_snapshot"=>content.unwrap_or_default(),
 "get_transcript_context"|"get_time_range"|"get_speaker_segments"=>{
 let center=args["index"].as_u64().unwrap_or_default();
 let start=args["start_ms"].as_i64().unwrap_or(0);
 let end=args["end_ms"].as_i64().unwrap_or(i64::MAX);
 for (i,l) in lines.iter().enumerate(){
 let at=l["start_ms"].as_i64().unwrap_or_default();
 let name=person(&d,l);
 if op=="get_transcript_context"&&(i as u64).abs_diff(center)>3||at>end||l["end_ms"].as_i64().unwrap_or(at)<start||!matches_filter(name,arg("speaker")){continue}
 scored.push((0.,hit("transcript",i as i64,at,name,string(&l["text"]))));
 if scored.len()>=limit{break}
 }
 continue
 }
 _=>return Err("Unknown tool".into())
 };
        if !summary.is_empty() {
            scored.push((
                0.,
                hit(
                    op,
                    -1,
                    0,
                    "",
                    &summary.chars().take(6000).collect::<String>(),
                ),
            ))
        }
        if scored.len() >= limit {
            break;
        }
    }
    lexical.boost(&mut scored);
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(scored
        .into_iter()
        .filter(|(score, h)| {
            op != "get_related_meetings"
                || (*score >= 0.48 && distinct.insert(string(&h["meeting"]).to_owned()))
        })
        .take(limit)
        .map(|(_, h)| h)
        .collect())
}
#[tauri::command]
pub async fn memory_query(
    app: tauri::AppHandle,
    allowed: Vec<String>,
    op: String,
    args: Value,
) -> Result<Vec<Value>> {
    tauri::async_runtime::spawn_blocking(move || {
        query(
            &app.state::<Archive>(),
            &app.path()
                .resource_dir()
                .map_err(error)?
                .join("resources/memory"),
            &allowed,
            &op,
            &args,
        )
    })
    .await
    .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires packaged memory model"]
    fn archive_memory() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let a = Archive::open(&root).unwrap();
        let path =
            std::path::PathBuf::from(std::env::var("PACKAGED_RESOURCES").unwrap()).join("memory");
        let mut data = json!({"title":"Plan","createdAt":"2026-03-01","names":{"s":"Ada"},"tags":["ürün"],"segments":[{"start_ms":1234,"text":"Yeni ürünün piyasaya çıkış tarihi ertelendi.","speaker_id":"s"}]});
        let id = a.create(data.clone(), false).unwrap().id;
        let run = || sync_one(&a, &path, 0).unwrap();
        assert!(!run());
        a.save(id.clone(), data.clone(), true).unwrap();
        assert!(run());
        let find =
            |ids: &[String], op: &str, args: Value| query(&a, &path, ids, op, &args).unwrap();
        let ids = std::slice::from_ref(&id);
        let q = json!({"query":"product launch postponed"});
        assert_eq!(find(ids, "semantic_search", q)[0]["at"], 1234);
        assert!(find(&[], "keyword_search", json!({"query":"ürün"})).is_empty());
        assert_eq!(
            find(
                ids,
                "keyword_search",
                json!({"query":"ÇIKIŞ","speaker":"Ada"})
            )
            .len(),
            1
        );
        assert!(find(ids, "list_meetings", json!({"tag":"other"})).is_empty());
        assert_eq!(
            find(
                ids,
                "get_transcript_context",
                json!({"meeting":id,"index":0})
            )[0]["speaker"],
            "Ada"
        );
        assert!(find(ids, "list_meetings", json!({"from":"2026-03-02"})).is_empty());
        assert!(find(ids, "get_time_range", json!({"meeting":id,"end_ms":1000})).is_empty());
        assert_eq!(
            find(
                ids,
                "get_speaker_segments",
                json!({"meeting":id,"speaker":"Ada"})
            )
            .len(),
            1
        );
        a.remove(id.clone(), true).unwrap();
        assert!(!run());
        assert!(!find(ids, "keyword_search", json!({"query":"ürün"})).is_empty());
        a.snapshot(&id, Some(json!({"version":1,"summary":"Overview","decisions":["Alpha"]})))
            .unwrap();
        assert!(run());
        assert_eq!(
            find(ids, "keyword_search", json!({"query":"alpha"}))[0]["kind"],
            "snapshot"
        );
        data["memoryOff"] = json!(true);
        a.save(id.clone(), data.clone(), false).unwrap();
        assert!(!run());
        assert!(find(ids, "list_meetings", json!({})).is_empty());
        assert_eq!(
            a.db.lock()
                .unwrap()
                .query_row("SELECT count(*) FROM memory_docs", [], |r| r
                    .get::<_, usize>(0))
                .unwrap(),
            0
        );
        data["memoryOff"] = json!(false);
        a.save(id.clone(), data, false).unwrap();
        assert!(run());
        a.db.lock()
            .unwrap()
            .execute(
                "INSERT INTO memory_history VALUES('global',?)",
                [json!({"refs":[id]}).to_string()],
            )
            .unwrap();
        a.remove(id.clone(), false).unwrap();
        assert_eq!(a.db.lock().unwrap().query_row("SELECT (SELECT count(*) FROM memory_docs)+(SELECT count(*) FROM memory_history)",[],|r|r.get::<_,usize>(0)).unwrap(),0);
        drop(a);
        std::fs::remove_dir_all(root).unwrap();
    }
}
