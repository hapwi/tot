use super::*;
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc,
    },
    thread,
};

pub(crate) struct Fixture {
    pub endpoint: String,
    stop: mpsc::Sender<()>,
    worker: Option<thread::JoinHandle<()>>,
    updated: Arc<AtomicBool>,
    pull_revision: Arc<AtomicU8>,
}

pub(crate) const REVIEW_FIXTURE_PATCH: &str = concat!(
    "diff --git a/src/first.rs b/src/first.rs\r\n",
    "index 123..456 100644\r\n",
    "--- a/src/first.rs\r\n+++ b/src/first.rs\r\n",
    "@@ -7,3 +7,3 @@ fn greeting() {\r\n",
    "     let name = recipient();\r\n",
    "-    println!(\"Hello\");\r\n",
    "+    println!(\"Hello, {name}!\");  \r\n",
    " }\r\n",
    "@@ -42,2 +42,3 @@ fn describe() {\r\n",
    "     let intro = greeting();\r\n",
    "+    let detail = \"The other change is far enough away to need a separate section, and long enough to wrap in a narrow pane.\";\r\n",
    " }\r\n",
);

impl Fixture {
    pub fn start() -> Self {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        server.set_nonblocking(true).unwrap();
        let (stop, signal) = mpsc::channel();
        let updated = Arc::new(AtomicBool::new(false));
        let updated_for_server = updated.clone();
        let pull_revision = Arc::new(AtomicU8::new(0));
        let pulls_for_server = pull_revision.clone();
        let worker = thread::spawn(move || {
            loop {
                if let Ok((stream, _)) = server.accept() {
                    respond(stream, updated_for_server.load(Ordering::Relaxed), pulls_for_server.load(Ordering::Relaxed));
                }
                if signal.recv_timeout(Duration::from_millis(2)).is_ok() {
                    break;
                }
            }
        });
        Self {
            endpoint,
            stop,
            worker: Some(worker),
            updated,
            pull_revision,
        }
    }

    pub fn update_file(&self) {
        self.updated.store(true, Ordering::Relaxed);
    }

    pub fn set_pull_revision(&self, revision: u8) {
        self.pull_revision.store(revision, Ordering::Relaxed);
    }

    pub fn client(&self) -> WorkAreaClient {
        // Use loopback transport for the test only. Exercise paired request/response
        // headers exactly as production does over its required HTTPS transport.
        let mut client = WorkAreaClient::new(&self.endpoint, "", "", None).unwrap();
        client.request_origin = "https://paired.example".into();
        client.instance = "test-instance".into();
        client.token = "test-token".into();
        client
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        self.worker.take().unwrap().join().unwrap();
    }
}

fn respond(mut stream: TcpStream, updated: bool, pull_revision: u8) {
    stream
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    let mut input = BufReader::new(&mut stream);
    let mut request = String::new();
    if input.read_line(&mut request).is_err() {
        return;
    }
    let Some(target) = request.split_whitespace().nth(1) else {
        return;
    };
    let mut headers = String::new();
    loop {
        let mut line = String::new();
        if input.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
            break;
        }
        headers.push_str(&line);
    }
    let length = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0);
    let mut body = vec![0; length];
    if input.read_exact(&mut body).is_err() {
        return;
    }
    let paired = [
        "origin: https://paired.example",
        "authorization: Bearer test-token",
        "x-tot-instance: test-instance",
    ]
    .iter()
    .all(|header| headers.contains(header));
    let mut detail = json!({
        "number":17, "repository":"example/demo", "title": if pull_revision == 0 { "Local fixture PR" } else { "Updated fixture PR" },
        "status": if pull_revision == 0 { "open" } else { "merged" }, "canWrite":true,
        "headSha": if pull_revision == 0 { "fixture-head" } else { "new-head" }, "changedFiles":3,
        "files":[{"path":"src/first.rs","additions":2,"deletions":1},
                 {"path":"src/second.rs","additions":181}, {"path":"asset.png"}],
    });
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let source = query.contains("projectId=source");
    if source {
        detail["baseSha"] = json!("fixture-base");
        detail["url"] = json!("https://source.tanstack.com/@example/demo/pull/17");
    }
    let matched = paired && query.contains("forge=source.tanstack.com")
        && query.contains("repository=example%2Fdemo");
    let mut status = "200 OK";
    let mut mime = "application/json";
    let mut instance = "test-instance";
    let mut extra = "";
    let result = match path {
        "/api/workbench/capabilities" => json!({"pullRequests":true}).to_string(),
        "/api/workbench/brief" if paired => json!({
            "title":"Demo", "outputs":[{"id":"visual&id","title":"Demo report"}]
        }).to_string(),
        "/api/artifact" if paired && query == "id=visual%26id" => {
            mime = "text/html; charset=utf-8";
            "<h1>Private report</h1>".into()
        }
        "/api/artifact" if paired && query == "id=wrong-instance" => {
            mime = "text/html; charset=utf-8";
            instance = "other-instance";
            "<h1>Other host</h1>".into()
        }
        "/api/artifact" if paired && query == "id=redirect" => {
            status = "302 Found";
            extra = "Location: /api/artifact?id=visual%26id\r\n";
            String::new()
        }
        "/api/workbench/github/pull-requests" | "/api/workbench/github/pull-request" if pull_revision >= 2 => {
            status = if pull_revision == 2 { "502 Bad Gateway" } else { "403 Forbidden" };
            json!({"error": "Fixture read failed"}).to_string()
        }
        "/api/workbench/github/pull-requests" if source =>
            json!({"repository":"example/demo","sourceDetail":true,"pullRequests":[detail]}).to_string(),
        "/api/workbench/github/pull-request" if source && !matched => "{}".into(),
        "/api/workbench/github/pull-request/diff" if source && !(matched && query.contains("head=fixture-head")
            && query.contains("base=fixture-base")) => {
            status = "409 Conflict";
            json!({"error":"Wrong revision"}).to_string()
        }
        "/api/workbench/github/pull-requests" => json!({"pullRequests":[detail]}).to_string(),
        "/api/workbench/github/pull-request" => detail.to_string(),
        "/api/workbench/github/pull-request/action" if paired && serde_json::from_slice::<Value>(&body)
            .is_ok_and(|body| body == json!({"action":"comment","body":"Verified\nlocally","projectId":"demo","number":17}))
            => detail.to_string(),
        "/api/workbench/files" if paired && query.contains("path=large") => {
            if headers.contains("if-none-match: \"large\"") {
                status = "304 Not Modified";
                extra = "ETag: \"large\"\r\n";
                String::new()
            } else if query.contains("filter=zebra") || query.contains("offset=500") {
                json!({"entries":[{"name":"zebra.rs","path":"large/zebra.rs","kind":"file"}],
                    "total": if query.contains("filter=") { 1 } else { 501 }}).to_string()
            } else {
                extra = "ETag: \"large\"\r\n";
                json!({"entries": (0..500).map(|i| json!({"name":format!("item{i}"),"path":format!("large/item{i}"),"kind":"file"})).collect::<Vec<_>>(),
                    "truncated":true, "total":501, "nextOffset":500}).to_string()
            }
        }
        "/api/workbench/files" if query.contains("path=src") => json!({"entries":[
            {"name":"first.rs","path":"src/first.rs","kind":"file"},
            {"name":"second.rs","path":"src/second.rs","kind":"file"},
            {"name":"guide.md","path":"src/guide.md","kind":"file"},
        ]}).to_string(),
        "/api/workbench/files" => json!({"entries":[{"name":"src","path":"src","kind":"directory"}]}).to_string(),
        "/api/workbench/file" if query.contains("guide.md") => json!({
            "kind":"text", "text":"[Inspect line](first.rs#L70)\n\n<img src=\"diagram.svg\" alt=\"Diagram\">"
        }).to_string(),
        "/api/workbench/file" if paired && headers.contains("if-none-match: \"first\"") && !updated => {
            status = "304 Not Modified";
            extra = "ETag: \"first\"\r\n";
            if query.contains("wrong-instance") { instance = "other-instance"; }
            if query.contains("wrong-version") { extra = "ETag: \"second\"\r\n"; }
            String::new()
        }
        "/api/workbench/file" => {
            extra = if updated { "ETag: \"second\"\r\n" } else { "ETag: \"first\"\r\n" };
            let mut text = "pub fn fixture() {}\n".repeat(100);
            if updated { text.push_str("// live refresh update"); }
            json!({"kind":"text","text":text}).to_string()
        }
        "/api/workbench/content" if paired && query.contains("src%2Fdiagram.svg") => {
            mime = "image/svg+xml";
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>"#.into()
        }
        "/api/workbench/live-pages" => "[]".into(),
        "/api/workbench/github/pull-request/diff" => json!({"patch": format!(
            "{REVIEW_FIXTURE_PATCH}diff --git a/src/second.rs b/src/second.rs\n@@ -0,0 +1,181 @@\n{}+last line\n",
            "+new line\n".repeat(180),
        )}).to_string(),
        "/api/artifact" | "/api/workbench/github/pull-request/action" => {
            status = "403 Forbidden";
            json!({"error":"This fixture requires the expected pairing and request."}).to_string()
        }
        _ => "{}".into(),
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nx-tot-instance: {instance}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{result}",
        result.len()
    );
}

#[test]
fn file_refresh_reuses_only_the_same_paired_host_and_version() {
    let fixture = Fixture::start();
    let client = fixture.client();
    let first = client.file("demo", "first.rs", "checkout").unwrap();
    let tag = first.etag.as_deref();
    assert_eq!(tag, Some("\"first\""));
    assert!(client.refresh_file("demo", "first.rs", "checkout", tag).unwrap().is_none());
    for path in ["wrong-instance", "wrong-version"] {
        assert!(client.refresh_file("demo", path, "checkout", tag).is_err());
    }
    fixture.update_file();
    let next = client.refresh_file("demo", "first.rs", "checkout", tag).unwrap().unwrap();
    assert_ne!(next.text, first.text);
    assert_eq!(next.etag.as_deref(), Some("\"second\""));
}

#[test]
fn project_parity_artifact_rejects_unauthorized_identity_mismatch_and_redirect() {
    let fixture = Fixture::start();
    let client = fixture.client();
    assert!(client.artifact_document("visual&id").is_ok());
    assert_eq!(
        client.artifact_document("wrong-instance").unwrap_err(),
        "The host identity changed. Reconnect to Tot."
    );
    assert!(
        client
            .artifact_document("redirect")
            .unwrap_err()
            .contains("302")
    );
    let unpaired = WorkAreaClient::new(&fixture.endpoint, "", "", None).unwrap();
    assert!(unpaired.artifact_document("visual&id").is_err());
}

#[test]
fn project_parity_avatar_urls_allow_only_github_https_avatar_hosts() {
    for safe in [
        "https://avatars.githubusercontent.com/u/1?v=4",
        "https://github.com/octocat.png?size=64",
        "https://github.com/identicons/octocat.png",
    ] {
        assert!(github_avatar_url(safe).is_some());
    }
    for unsafe_url in [
        "http://github.com/octocat.png",
        "https://evil.example/octocat.png",
        "https://github.com:8443/octocat.png",
        "https://token@github.com/octocat.png",
        "https://github.com/octocat",
        "https://avatars.githubusercontent.com.evil.example/a",
    ] {
        assert!(github_avatar_url(unsafe_url).is_none(), "{unsafe_url}");
    }
}
