// Synthetic loopback tests. Never load configured providers or an existing archive.
use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
};
fn mock(replies: Vec<(u16, Value)>) -> (Service, std::thread::JoinHandle<Vec<Value>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let worker = std::thread::spawn(move || {
        let mut requests = vec![];
        for (status, value) in replies {
            let start = Instant::now();
            let mut conn = loop {
                match listener.accept() {
                    Ok((s, _)) => break s,
                    Err(_) if start.elapsed().as_secs() < 5 => {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    _ => return requests,
                }
            };
            conn.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut reader = BufReader::new(&mut conn);
            let mut headers = String::new();
            while reader.read_line(&mut headers).unwrap() > 0 && !headers.ends_with("\r\n\r\n") {}
            let headers = headers.to_ascii_lowercase();
            assert!(!headers.contains("authorization:"));
            let len = headers
                .lines()
                .find_map(|l| l.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            let mut bytes = vec![0; len];
            reader.read_exact(&mut bytes).unwrap();
            requests.push(serde_json::from_slice(&bytes).unwrap());
            let body = value.to_string();
            write!(conn,"HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        }
        requests
    });
    let p = Provider {
        id: "fixture".into(),
        name: "Test".into(),
        model: "local".into(),
        base,
        has_key: false,
        generation: Generation::default(),
    };
    (
        Service::new(p, None, false, json!({"stream":false}), None).unwrap(),
        worker,
    )
}
fn response(message: Value, reason: &str) -> Value {
    json!({"model":"local","choices":[{"index":0,"message":message,"finish_reason":reason}]})
}
fn answer(t: &str) -> Value {
    response(json!({"role":"assistant","content":t}), "stop")
}
fn call(name: &str, args: Value) -> Value {
    response(
        json!({"role":"assistant","content":null,"tool_calls":[{"type":"function","id":"a","function":{"name":name,"arguments":args.to_string()}}]}),
        "tool_calls",
    )
}
#[tokio::test]
async fn scoped_retrieval_then_repair() {
    let (mut s, worker) = mock(vec![
        (
            200,
            call("get_time_range", json!({"start_sec":1,"end_sec":2})),
        ),
        (
            200,
            answer("<|tool_call>call:search_transcript{}<tool_call|>"),
        ),
        (200, answer("OK [S2]")),
    ]);
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let a = Archive::open(&root).unwrap();
    let d = json!({"segments":[{"text":"DO_NOT_SEND","start_ms":0,"end_ms":900},{"text":"evidence","start_ms":1000,"end_ms":1900}]});
    let id = a.create(d.clone(), false).unwrap().id;
    a.save(id.clone(), d, true).unwrap();
    let r = agent::run(
        &mut s,
        &a,
        &root,
        &json!({"kind":"meeting","meetingId":id,"question":"Q","mode":"auto"}),
    )
    .await
    .unwrap();
    assert_eq!(r["answer"], "OK [S2]");
    assert_eq!(r["sources"][0]["id"], 2);
    let requests = worker.join().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(!json!(requests).to_string().contains("DO_NOT_SEND"));
    assert!(!requests[0].to_string().contains("evidence\"}"));
    assert!(!requests[2].to_string().contains("tool_call"));
    assert!(requests[2].to_string().contains("evidence"));
    drop(a);
    std::fs::remove_dir_all(root).unwrap();
}
#[tokio::test]
async fn retry_temporary_but_not_auth() {
    let (mut s, w) = mock(vec![(503, json!({})), (200, answer("ok"))]);
    assert_eq!(s.prose("sys", "q", false).await.unwrap(), "ok");
    assert_eq!(w.join().unwrap().len(), 2);
    let (mut s, w) = mock(vec![(401, json!({}))]);
    assert!(s.prose("sys", "q", false).await.is_err());
    assert_eq!(w.join().unwrap().len(), 1);
}
#[tokio::test]
async fn truncated_answers_rejected() {
    let (mut s, w) = mock(vec![(
        200,
        response(json!({"role":"assistant","content":"half"}), "length"),
    )]);
    assert_eq!(
        s.prose("sys", "q", false).await.unwrap_err(),
        "llm.truncated"
    );
    w.join().unwrap();
}
#[tokio::test]
async fn budget_enforced_before_network() {
    let (mut s, w) = mock(vec![]);
    s.p.generation.context = 4096;
    assert_eq!(
        s.prose("sys", &"z".repeat(9000), false).await.unwrap_err(),
        "llm.context"
    );
    assert!(w.join().unwrap().is_empty());
}

#[tokio::test]
async fn live_output_tracks_request_and_respects_manual_ceiling() {
    let reply = answer(r#"{"summary":"ok","decisions":[]}"#);
    let (mut s, server) = mock(vec![
        (200, reply.clone()),
        (200, reply.clone()),
        (200, reply),
    ]);
    let mut input = json!({"payload":{"newLines":[[0,"A","hello"]]}});
    live::run(&mut s, &input).await.unwrap();
    input["payload"]["newLines"][0][2] = json!("hello".repeat(600));
    live::run(&mut s, &input).await.unwrap();
    s.p.generation.auto_live = Some(false);
    s.p.generation.live.max_tokens = 1234;
    live::run(&mut s, &input).await.unwrap();
    let requests = server.join().unwrap();
    let first = requests[0]["max_tokens"].as_u64().unwrap();
    assert!(first > 2048);
    assert!(requests[1]["max_tokens"].as_u64().unwrap() < first);
    assert_eq!(requests[2]["max_tokens"], 1234);
}

#[tokio::test]
async fn live_preserves_current_evidence_on_small_context_and_provider_fallback() {
    let (mut s, server) = mock(vec![
        (400, json!({"error":{"message":"output too large"}})),
        (200, answer(r#"{"summary":"ok","decisions":[]}"#)),
    ]);
    s.opts.effort = Effort::Auto;
    s.p.generation.context = 4096;
    let input = json!({"payload":{"previous":{"decisions":["EARLY"]},
        "related":[{"analysis":"ş".repeat(20000)}],"newLines":[[0,"A","CURRENT"]]}});
    live::run(&mut s, &input).await.unwrap();
    let requests = server.join().unwrap();
    assert!(requests[0]["max_tokens"].is_number());
    assert!(requests[1].get("max_tokens").is_none());
    let body = requests[1]["messages"].to_string();
    assert!(
        body.contains("EARLY") && body.contains("CURRENT") && body.contains("relatedTruncated")
    );
}
