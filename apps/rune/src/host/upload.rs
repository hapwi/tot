//! Sends a draft file to the host. A long file goes in parts, so a dropped connection repeats
//! one part instead of the whole file, and no request outlives the host's body deadline.
use super::{Attachment, Host, Value, check_attachment_size, encode_uri_component};
use reqwest::StatusCode;
use std::{sync::atomic::{AtomicBool, Ordering}, time::{Duration, Instant}};

/// Files up to this size keep the single request.
const WHOLE: usize = 1024 * 1024;
const FIRST_PART: usize = 512 * 1024;
const SMALLEST_PART: usize = 64 * 1024;
const LARGEST_PART: usize = 4 * 1024 * 1024;
/// Shorter than the host's 60 second body deadline.
const PART_TIMEOUT: Duration = Duration::from_secs(45);
/// Attempts in a row without the host keeping another byte.
const ATTEMPTS: u32 = 6;
const TIME_LIMIT: Duration = Duration::from_secs(15 * 60);

enum Answer {
    Received(usize),
    Saved(Box<Attachment>),
    /// An older host, or one already holding enough unfinished uploads.
    Unavailable(StatusCode),
}
enum Failure { Retry(String), Stop(String) }

impl Host {
    pub(crate) fn upload_attachment_bytes(&self, name: &str, mime: &str, bytes: Vec<u8>) -> Result<Attachment, String> {
        self.upload_until(name, mime, bytes, &AtomicBool::new(false))
    }

    /// Setting `cancelled` ends a long upload before its next part.
    pub(crate) fn upload_until(
        &self, name: &str, mime: &str, bytes: Vec<u8>, cancelled: &AtomicBool,
    ) -> Result<Attachment, String> {
        check_attachment_size(name, mime, bytes.len() as u64)?;
        if bytes.len() > WHOLE && let Some(record) = self.upload_parts(name, mime, &bytes, cancelled)? {
            return confirmed(record);
        }
        confirmed(self.execute(
            self.client
                .post(self.origin.join("/api/photos").unwrap())
                .timeout(Duration::from_secs(300))
                .header("x-tot-request", "1")
                .header("content-type", mime)
                .header("x-tot-file-name", encode_uri_component(name))
                .body(bytes),
        )?)
    }

    /// None means this host cannot take the file in parts.
    fn upload_parts(
        &self, name: &str, mime: &str, bytes: &[u8], cancelled: &AtomicBool,
    ) -> Result<Option<Attachment>, String> {
        let key = uuid::Uuid::new_v4().to_string();
        let result = self.send_parts(&key, name, mime, bytes, cancelled);
        if result.is_err() {
            // Best effort: the host also drops an upload that stops moving.
            let mut url = self.origin.join("/api/photos/part").unwrap();
            url.query_pairs_mut().append_pair("id", &key).append_pair("discard", "1");
            let _ = self.send_request(self.client.post(url).timeout(Duration::from_secs(5)).header("x-tot-request", "1"));
        }
        result
    }

    fn send_parts(
        &self, key: &str, name: &str, mime: &str, bytes: &[u8], cancelled: &AtomicBool,
    ) -> Result<Option<Attachment>, String> {
        let started = Instant::now();
        let (mut at, mut accepted_part, mut size, mut failed) = (0, false, FIRST_PART, 0);
        let mut asking = false;
        loop {
            if cancelled.load(Ordering::Relaxed) { return Err("The upload was cancelled.".into()); }
            if started.elapsed() > TIME_LIMIT { return Err("The upload took too long. Check the connection and retry.".into()); }
            let end = if asking { at } else { (at + size).min(bytes.len()) };
            let sent = Instant::now();
            let error = match self.send_part(key, name, mime, at, bytes.len(), &bytes[at..end]) {
                Ok(Answer::Saved(record)) => return Ok(Some(*record)),
                // Access ended partway. The single request would send the file to be refused again.
                Ok(Answer::Unavailable(StatusCode::FORBIDDEN)) if accepted_part =>
                    return Err("This device can no longer upload to Tot.".into()),
                Ok(Answer::Unavailable(_)) => return Ok(None),
                Ok(Answer::Received(have)) if have <= bytes.len() => {
                    let took = sent.elapsed();
                    // A host restart loses staged bytes. Count progress from its
                    // current offset, but remember prior access if a later part is refused.
                    let advanced = have > at;
                    at = have;
                    if std::mem::take(&mut asking) || advanced {
                        if advanced { (accepted_part, failed) = (true, 0); }
                        if end < bytes.len() && took > Duration::from_secs(8) { size = (size / 2).max(SMALLEST_PART); }
                        else if took < Duration::from_millis(1500) && failed == 0 { size = (size * 2).min(LARGEST_PART); }
                        continue;
                    }
                    "The host did not keep this upload.".into()
                }
                Ok(Answer::Received(_)) => return Err("The host returned an unreadable response.".into()),
                Err(Failure::Stop(error)) => return Err(error),
                Err(Failure::Retry(error)) => {
                    // Ask what arrived before sending any of it again.
                    asking = true;
                    size = (size / 2).max(SMALLEST_PART);
                    error
                }
            };
            failed += 1;
            if failed >= ATTEMPTS { return Err(error); }
            std::thread::sleep(Duration::from_millis(250) * failed);
        }
    }

    fn send_part(
        &self, key: &str, name: &str, mime: &str, at: usize, total: usize, part: &[u8],
    ) -> Result<Answer, Failure> {
        let mut url = self.origin.join("/api/photos/part").unwrap();
        url.query_pairs_mut().append_pair("id", key)
            .append_pair("offset", &at.to_string()).append_pair("total", &total.to_string());
        let response = self.send_request(self.client.post(url)
            .timeout(PART_TIMEOUT)
            .header("x-tot-request", "1")
            .header("accept", "application/json")
            .header("content-type", mime)
            .header("x-tot-file-name", encode_uri_component(name))
            .body(part.to_vec())).map_err(Failure::Retry)?;
        let status = response.status();
        // An older host answers a paired device with 403 here. A device that really may not
        // upload gets the same refusal from the single request.
        if matches!(status, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED | StatusCode::TOO_MANY_REQUESTS) {
            return Ok(Answer::Unavailable(status));
        }
        let busy = status.is_server_error() || status == StatusCode::REQUEST_TIMEOUT;
        let response = self.validate_response(response)
            .map_err(|error| if busy { Failure::Retry(error) } else { Failure::Stop(error) })?;
        let answer: Value = Self::decode_blocking_json(response, "The host returned an unreadable response.")
            .map_err(Failure::Retry)?;
        if let Some(have) = answer["received"].as_u64() { return Ok(Answer::Received(have as usize)); }
        serde_json::from_value(answer).map(|record| Answer::Saved(Box::new(record)))
            .map_err(|_| Failure::Stop("The host returned an unreadable response.".into()))
    }
}

fn confirmed(record: Attachment) -> Result<Attachment, String> {
    if record.id.is_empty() { return Err("The host did not confirm this attachment.".into()); }
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Connection;
    use std::{collections::HashMap, io::{BufRead, BufReader, Read, Write}, net::TcpListener, sync::{Arc, Mutex}, thread};

    #[derive(Default)]
    struct Store {
        parts: bool,
        paired: bool,
        revoke_after: Option<usize>,
        kept: Vec<u8>,
        sent: usize,
        /// Requests, counted from zero, whose connection closes: before or after the host keeps the part.
        restart_at: Option<usize>,
        lose_part: Vec<usize>,
        lose_answer: Vec<usize>,
        always_fail: bool,
        requests: usize,
        whole: Vec<Vec<u8>>,
        saved: usize,
        discards: usize,
        cancel: Option<Arc<AtomicBool>>,
    }

    fn serve(store: Arc<Mutex<Store>>) -> Host {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || for conn in listener.incoming() {
            let Ok(mut conn) = conn else { continue };
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut lines = Vec::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" { break; }
                lines.push(line.to_ascii_lowercase());
            }
            let Some(path) = lines.first().and_then(|line| line.split(' ').nth(1)) else { continue };
            let length = lines.iter().find_map(|line| line.strip_prefix("content-length:")).map_or(0, |n| n.trim().parse().unwrap());
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let mut store = store.lock().unwrap();
            let saved = r#"{"id":"stored","type":"file"}"#;
            let (status, reply) = if path == "/api/photos" {
                store.whole.push(body);
                ("201 Created", saved.to_owned())
            } else if !store.parts || store.revoke_after.is_some_and(|n| store.requests >= n) {
                (if store.paired || store.revoke_after.is_some() { "403 Forbidden" } else { "404 Not Found" }, String::new())
            } else {
                let query: HashMap<_, _> = url::form_urlencoded_pairs(path);
                if query.contains_key("discard") {
                    store.discards += 1;
                    ("200 OK", r#"{"received":0}"#.to_owned())
                } else {
                    let request = store.requests;
                    store.requests += 1;
                    if store.restart_at == Some(request) { store.kept.clear(); }
                    store.sent += body.len();
                    if store.lose_part.contains(&request) || store.always_fail && !body.is_empty() && request > 0 { continue; }
                    if store.kept.len() == query["offset"].parse::<usize>().unwrap() { store.kept.extend(body); }
                    if let Some(cancel) = &store.cancel { cancel.store(true, Ordering::Relaxed); }
                    let done = store.kept.len() == query["total"].parse::<usize>().unwrap();
                    if done && store.saved == 0 { store.saved = 1; }
                    if store.lose_answer.contains(&request) { continue; }
                    if done { ("201 Created", saved.to_owned()) }
                    else { ("200 OK", format!(r#"{{"received":{}}}"#, store.kept.len())) }
                }
            };
            let _ = write!(conn, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
        });
        Host::new(Connection { endpoint: origin, instance_id: String::new(), access_token: String::new() }, None).unwrap()
    }

    mod url {
        pub fn form_urlencoded_pairs(path: &str) -> std::collections::HashMap<String, String> {
            path.split_once('?').map_or("", |parts| parts.1).split('&')
                .filter_map(|pair| pair.split_once('=')).map(|(k, v)| (k.to_owned(), v.to_owned())).collect()
        }
    }

    fn file(size: usize) -> Vec<u8> { (0..size).map(|i| (i * 7 % 251) as u8).collect() }

    #[test]
    fn small_files_and_older_hosts_use_one_request() {
        let store = Arc::new(Mutex::new(Store { parts: true, ..Default::default() }));
        serve(store.clone()).upload_attachment_bytes("a", "text/plain", file(WHOLE)).unwrap();
        let sent = store.lock().unwrap();
        assert_eq!((sent.whole.len(), sent.requests), (1, 0));
        drop(sent);
        for paired in [false, true] {
            let store = Arc::new(Mutex::new(Store { paired, ..Default::default() }));
            let bytes = file(WHOLE + 1);
            serve(store.clone()).upload_attachment_bytes("a", "text/plain", bytes.clone()).unwrap();
            assert_eq!(store.lock().unwrap().whole, [bytes]);
        }
    }

    #[test]
    fn dropped_connections_resume_from_what_the_host_kept() {
        // Request 1 is lost whole. Request 3 arrives but its answer is lost.
        let store = Arc::new(Mutex::new(Store { parts: true, lose_part: vec![1], lose_answer: vec![3], ..Default::default() }));
        let bytes = file(6 * 1024 * 1024 + 17);
        let record = serve(store.clone()).upload_attachment_bytes("a", "text/plain", bytes.clone()).unwrap();
        let store = store.lock().unwrap();
        assert_eq!(record.id, "stored");
        assert_eq!(store.kept, bytes);
        assert!(store.sent <= bytes.len() + LARGEST_PART, "resent {}", store.sent - bytes.len());
        assert_eq!((store.discards, store.whole.len()), (0, 0));
    }

    #[test]
    fn a_restart_after_many_parts_counts_progress_from_the_new_offset() {
        let store = Arc::new(Mutex::new(Store { parts: true, restart_at: Some(8), ..Default::default() }));
        let bytes = file(28 * WHOLE);
        let record = serve(store.clone()).upload_attachment_bytes("a", "text/plain", bytes.clone()).unwrap();
        let store = store.lock().unwrap();
        assert_eq!(record.id, "stored");
        assert_eq!(store.kept, bytes);
        assert_eq!((store.saved, store.discards, store.whole.len()), (1, 0, 0));
    }

    #[test]
    fn a_link_that_never_delivers_stops_and_frees_the_host() {
        let store = Arc::new(Mutex::new(Store { parts: true, always_fail: true, ..Default::default() }));
        assert!(serve(store.clone()).upload_attachment_bytes("a", "text/plain", file(2 * WHOLE)).is_err());
        let store = store.lock().unwrap();
        assert_eq!((store.discards, store.saved), (1, 0));
        assert!(store.requests <= 2 * ATTEMPTS as usize + 1);
    }

    #[test]
    fn access_ending_partway_does_not_resend_the_file() {
        let store = Arc::new(Mutex::new(Store { parts: true, revoke_after: Some(1), ..Default::default() }));
        assert!(serve(store.clone()).upload_attachment_bytes("a", "text/plain", file(2 * WHOLE)).is_err());
        let store = store.lock().unwrap();
        assert_eq!((store.requests, store.whole.len(), store.saved), (1, 0, 0));
    }

    #[test]
    fn removing_a_draft_stops_before_the_next_part() {
        let cancelled = Arc::new(AtomicBool::new(false));
        let store = Arc::new(Mutex::new(Store { parts: true, cancel: Some(cancelled.clone()), ..Default::default() }));
        assert!(serve(store.clone()).upload_until("a", "text/plain", file(2 * WHOLE), &cancelled).is_err());
        let store = store.lock().unwrap();
        assert_eq!((store.requests, store.discards, store.saved), (1, 1, 0));
    }
}
