//! Attachment downloads that continue after a dropped or expired connection.
//!
//! The first request is a plain download. When its body is cut short, and only if the host
//! offered ranges with a strong validator, the missing tail is requested against that same
//! validator. Any other host keeps the single attempt.
use super::{Attachment, Host};
use reqwest::{StatusCode, Url, blocking::Response, header::{ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, ETAG, IF_RANGE, RANGE}};
use std::{io::Read, time::Duration};

const INTERRUPTED: &str = "The attachment download was interrupted.";
/// Requests after the first one, however much each of them delivers.
const MAX_RESUMES: u32 = 20;
/// Consecutive requests delivering less than `PROGRESS` that end the download.
const MAX_STALLS: u32 = 3;
const PROGRESS: usize = 64 * 1024;
const BACKOFF: Duration = if cfg!(test) { Duration::from_millis(5) } else { Duration::from_secs(1) };

enum Body { Complete, Cut }

struct Resume { tag: String, total: u64 }

impl Resume {
    fn offered(response: &Response, item: &Attachment, limit: u64) -> Option<Self> {
        let tag = text(response, ETAG.as_str())?;
        let total = text(response, CONTENT_LENGTH.as_str())?.parse().ok()?;
        (response.status() == StatusCode::OK && response.url().path() == "/api/photo"
            && text(response, ACCEPT_RANGES.as_str()) == Some("bytes")
            && tag.len() > 2 && tag.starts_with('"') && tag.ends_with('"')
            && total <= limit && (item.size_bytes == 0 || total == item.size_bytes))
            .then(|| Self { tag: tag.to_owned(), total })
    }

    /// Whether `response` holds exactly the missing tail of the bytes already read.
    fn continues(&self, response: &Response, at: u64) -> bool {
        response.status() == StatusCode::PARTIAL_CONTENT
            && text(response, ETAG.as_str()) == Some(self.tag.as_str())
            && text(response, CONTENT_RANGE.as_str()) == Some(format!("bytes {at}-{}/{}", self.total - 1, self.total).as_str())
    }
}

fn text<'a>(response: &'a Response, name: &str) -> Option<&'a str> {
    response.headers().get(name)?.to_str().ok()
}

fn read(mut response: Response, bytes: &mut Vec<u8>, limit: u64, wanted: &dyn Fn() -> bool) -> Result<Body, String> {
    let mut chunk = vec![0; 64 * 1024];
    while bytes.len() as u64 <= limit {
        if !wanted() { return Err(INTERRUPTED.into()); }
        match response.read(&mut chunk) {
            Ok(0) => return Ok(Body::Complete),
            Ok(count) => bytes.extend_from_slice(&chunk[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return Ok(Body::Cut),
        }
    }
    Ok(Body::Complete)
}

impl Host {
    /// Reads the body of `response`, resuming it when the host supports that. Stops between
    /// reads and attempts once `wanted` turns false. Returns bytes only for a finished body.
    pub(super) fn download_body(&self, url: Url, response: Response, item: &Attachment, limit: u64,
        wanted: &dyn Fn() -> bool) -> Result<Vec<u8>, String> {
        let resume = Resume::offered(&response, item, limit);
        let mut bytes = Vec::new();
        let mut body = read(response, &mut bytes, limit, wanted)?;
        let (mut resumes, mut stalls, mut before) = (0, 0, 0);
        while matches!(body, Body::Cut) {
            let Some(resume) = resume.as_ref().filter(|r| (bytes.len() as u64) < r.total) else { return Err(INTERRUPTED.into()); };
            stalls = if bytes.len() - before >= PROGRESS { 0 } else { stalls + 1 };
            if resumes == MAX_RESUMES || stalls == MAX_STALLS { return Err(INTERRUPTED.into()); }
            std::thread::sleep(BACKOFF * (1 << stalls));
            if !wanted() { return Err(INTERRUPTED.into()); }
            resumes += 1;
            before = bytes.len();
            let at = before as u64;
            let Ok(next) = self.send_request(self.client.get(url.clone())
                .header(RANGE, format!("bytes={at}-")).header(IF_RANGE, &resume.tag)) else { continue; };
            // A gateway answers for a host that is restarting.
            if matches!(next.status(), StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE | StatusCode::GATEWAY_TIMEOUT) { continue; }
            let next = self.validate_response(next)?;
            if !resume.continues(&next, at) { return Err(INTERRUPTED.into()); }
            body = read(next, &mut bytes, resume.total, wanted)?;
            if matches!(body, Body::Complete) && bytes.len() as u64 != resume.total { return Err(INTERRUPTED.into()); }
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Connection;
    use std::{io::{BufRead, BufReader, Write}, net::TcpListener, sync::mpsc, thread};

    const TAG: &str = "ETag: \"p-file-300000\"\r\nAccept-Ranges: bytes\r\n";

    fn data() -> Vec<u8> { (0..300_000u32).map(|i| (i % 251) as u8).collect() }

    fn partial(at: usize, tag: &str) -> String {
        format!("206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {at}-299999/300000\r\n{tag}", 300_000 - at)
    }

    /// Answers each connection with the next head and body, then closes it. Returns the
    /// download and the range each request asked for.
    fn download(replies: Vec<(String, Vec<u8>)>, wanted: &dyn Fn() -> bool) -> (Result<Vec<u8>, String>, Vec<String>) {
        let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let (seen, ranges) = mpsc::channel();
        thread::spawn(move || for (head, body) in replies {
            let (mut socket, _) = server.accept().unwrap();
            let (mut range, mut tag, mut host) = (String::new(), String::new(), String::new());
            for line in BufReader::new(socket.try_clone().unwrap()).lines() {
                let line = line.unwrap().to_ascii_lowercase();
                if line.is_empty() { break; }
                if let Some(value) = line.strip_prefix("range: ") { range = value.into(); }
                if let Some(value) = line.strip_prefix("if-range: ") { tag = value.into(); }
                if let Some(value) = line.strip_prefix("x-tot-instance: ") { host = value.into(); }
            }
            assert_eq!(host, "host-1");
            seen.send(if range.is_empty() { range } else { format!("{range} {tag}") }).unwrap();
            let _ = write!(socket, "HTTP/1.1 {head}Connection: close\r\n\r\n");
            let _ = socket.write_all(&body);
        });
        let host = Host::new(Connection { endpoint, instance_id: "host-1".into(), access_token: String::new() }, None).unwrap();
        let item: Attachment = serde_json::from_value(serde_json::json!({
            "id":"file","type":"file","name":"notes.bin","mimeType":"application/octet-stream","sizeBytes":300_000,"url":"/api/photo?id=file",
        })).unwrap();
        let result = host.attachment_bytes_while(&item, wanted);
        (result, ranges.try_iter().collect())
    }

    fn full(tag: &str) -> String { format!("200 OK\r\nContent-Length: 300000\r\nX-Tot-Instance: host-1\r\n{tag}") }

    fn ours(head: String) -> String { format!("{head}X-Tot-Instance: host-1\r\n") }

    #[test]
    fn a_cut_download_continues_from_the_last_byte() {
        let data = data();
        let (result, ranges) = download(vec![
            (full(TAG), data[..100_000].to_vec()),
            ("502 Bad Gateway\r\nContent-Length: 0\r\n".into(), vec![]),
            (ours(partial(100_000, TAG)), data[100_000..200_001].to_vec()),
            (ours(partial(200_001, TAG)), data[200_001..].to_vec()),
        ], &|| true);
        assert!(result.unwrap() == data);
        assert_eq!(ranges, ["", "bytes=100000- \"p-file-300000\"", "bytes=100000- \"p-file-300000\"", "bytes=200001- \"p-file-300000\""]);
    }

    #[test]
    fn a_host_without_ranges_keeps_one_attempt() {
        let data = data();
        for tag in ["", "Accept-Ranges: bytes\r\n", "Accept-Ranges: bytes\r\nETag: W/\"p-file-300000\"\r\n"] {
            let (result, ranges) = download(vec![(full(tag), data[..100_000].to_vec()), (full(tag), data.clone())], &|| true);
            assert_eq!(result.unwrap_err(), INTERRUPTED);
            assert_eq!(ranges, [""]);
        }
    }

    #[test]
    fn a_resumed_download_never_mixes_versions_or_hosts() {
        let data = data();
        let changed = TAG.replace("p-file", "a-file");
        for (head, body) in [
            (ours(partial(100_000, &changed)), data[100_000..].to_vec()),
            (ours(partial(99_999, TAG)), data[99_999..].to_vec()),
            (full(TAG), data.clone()),
            (partial(100_000, TAG), data[100_000..].to_vec()),
            (format!("{}X-Tot-Instance: host-2\r\n", partial(100_000, TAG)), data[100_000..].to_vec()),
            (ours(partial(100_000, TAG).replace("Length: 200000", "Length: 10")), data[100_000..100_010].to_vec()),
            ("404 Not Found\r\nContent-Length: 0\r\n".into(), vec![]),
            ("403 Forbidden\r\nContent-Length: 0\r\n".into(), vec![]),
        ] {
            let (result, ranges) = download(vec![(full(TAG), data[..100_000].to_vec()), (head.clone(), body), (full(TAG), data.clone())], &|| true);
            assert!(result.is_err(), "{head}");
            assert_eq!(ranges.len(), 2, "{head}");
        }
    }

    #[test]
    fn stalled_and_closed_downloads_stop() {
        let data = data();
        let mut replies = vec![(full(TAG), data[..100_000].to_vec())];
        replies.extend((0..10).map(|n| (ours(partial(100_000 + n, TAG)), data[100_000 + n..100_001 + n].to_vec())));
        let (result, ranges) = download(replies, &|| true);
        assert_eq!(result.unwrap_err(), INTERRUPTED);
        assert_eq!(ranges.len(), 1 + MAX_STALLS as usize);

        let reads = std::cell::Cell::new(0);
        let (result, ranges) = download(vec![(full(TAG), data[..100_000].to_vec()), (ours(partial(100_000, TAG)), data[100_000..].to_vec())],
            &|| { reads.set(reads.get() + 1); reads.get() < 2 });
        assert_eq!(result.unwrap_err(), INTERRUPTED);
        assert_eq!(ranges, [""]);
    }
}
