//! Edit a copy of a sent message without resending it or replacing an existing draft.
use super::{Colors, META, label, message_actions::action};
use crate::{Page, State, transcript::{Attachment, Message}};
use rune::{El, Latest, ScrollSpec, TextEdit, col, row};
#[derive(Default)]
pub(crate) struct Recovery {
    pub open: bool,
    error: Option<String>,
    job: Latest<Result<(String, Vec<Attachment>), String>>,
}

fn begin(s: &mut State) -> bool {
    s.message_actions = None;
    if !s.can_chat || s.recovery.job.is_pending() { return false }
    s.surfaces.close_composer_model_picker();
    s.stash.open = false;
    s.recovery.open = true;
    s.recovery.error = None;
    if let Some(wake) = &s.wake { s.recovery.job.set_waker(wake.clone()); }
    true
}

fn close(s: &mut State) {
    s.recovery.open = false;
    s.browser.popover(None);
}

fn available(s: &State, page: &Page) -> bool {
    s.can_chat && s.draft_text(page).is_empty() && s.attachments.entries(page).is_empty()
        && !s.reply_drafts.contains_key(page)
}

fn retry(s: &mut State, text: String, files: Vec<Attachment>) {
    if !begin(s) { return }
    if !available(s, &s.page) {
        s.recovery.error = Some("Save or clear the existing draft first.".into());
        return
    }
    if files.is_empty() {
        s.editor = TextEdit::new(&text);
        close(s);
        return
    }
    if !s.accepts_attachments() {
        s.recovery.error = Some("This conversation cannot restore attachments.".into());
        return
    }
    let host = s.host.clone();
    s.recovery.job.request((), move |_| {
        let mut uploaded = Vec::new();
        for file in files {
            let copy = host.copy_attachment(&file).and_then(|copy| match copy {
                Some(copy) => Ok(copy),
                None => host.attachment_bytes(&file)
                    .and_then(|bytes| host.upload_attachment_bytes(&file.name, &file.mime_type, bytes)),
            });
            match copy {
                Ok(item) => uploaded.push(item),
                Err(error) => {
                    discard(&host, uploaded);
                    return Err(error)
                }
            }
        }
        Ok((text, uploaded))
    });
}

fn discard(host: &crate::host::Host, files: Vec<Attachment>) {
    for file in files { let _ = host.discard_attachment(&file.id); }
}

pub(super) fn actions(mut buttons: El, s: &State, message: &Message, c: &Colors) -> El {
    if message.is_own_message() && !s.page.is_worker() && !message.streaming
        && message.queue_status.is_none() && (!message.text.is_empty() || !message.photos.is_empty()) {
        let text = message.text.clone();
        let files = message.photos.clone();
        buttons = buttons.child(action("message-retry", "Edit & retry", c).on_press_tx(move |s: &mut State, tx| {
            retry(s, text.clone(), files.clone());
            tx.focus_when_shown("message", true);
        }));
    }
    buttons
}

pub(crate) fn poll(s: &mut State) -> bool {
    let Some(result) = s.recovery.job.take() else { return false };
    match result {
        Err(error) => s.recovery.error = Some(error),
        Ok((text, files)) => {
            if s.recovery.open && available(s, &s.page) && s.accepts_attachments() {
                s.editor = TextEdit::new(&text);
                s.attachments.restore(s.page.clone(), files);
                close(s);
            } else {
                let host = s.host.clone();
                std::thread::spawn(move || discard(&host, files));
                s.recovery.error = Some("Your draft changed. It was kept intact.".into());
            }
        }
    }
    true
}

pub(super) fn panel(s: &State, c: &Colors, window: (f32, f32)) -> El {
    let b = &s.recovery;
    let header = row().w_full().items_center()
        .child(label("Edit a copy", crate::desktop_surfaces::ui::SECTION_TITLE, c.text).grow(1.))
        .child(action("recovery-close", "Done", c).on_press(close));
    let mut body = col().w_full().gap(8.).min_h(0.).shrink().scroll(ScrollSpec { stick_bottom: false });
    let description = |text: &str| label(text, META, c.secondary).wrap_anywhere().w_full();
    if b.job.is_pending() {
        body = body.child(description("Working…"));
    } else if let Some(error) = &b.error {
        body = body.child(label(error, META, c.waiting).wrap_anywhere().w_full());
    }
    let card = col().key("recovery-panel").w((window.0 - 16.).clamp(1., 440.)).gap(8.).px(14.).py(10.)
        .max_h((window.1 - 150.).clamp(100., 400.)).child(header).child(body);
    super::composer_model::floating(card, c, 12.)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn run_recovery_edit_retry_preserves_drafts() {
        let mut s = crate::tests::state("http://127.0.0.1:9", false);
        retry(&mut s, "earlier".into(), vec![]);
        assert_eq!(s.editor.text, "earlier");
        retry(&mut s, "different".into(), vec![]);
        assert_eq!(s.editor.text, "earlier");
        assert!(s.recovery.error.is_some());
    }

    type Seen = std::sync::Arc<std::sync::Mutex<Vec<(String, Vec<u8>)>>>;

    /// Answers each request in order and records its request line and body.
    fn scripted(replies: Vec<(u16, &'static [u8])>) -> (String, Seen) {
        use std::io::{BufRead, BufReader, Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let seen = Seen::default();
        let log = seen.clone();
        std::thread::spawn(move || for (status, reply) in replies {
            let (mut socket, _) = server.accept().unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" { break }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            log.lock().unwrap().push((first.trim_end_matches(" HTTP/1.1\r\n").to_owned(), body));
            write!(socket, "HTTP/1.1 {status} Reply\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", reply.len()).unwrap();
            socket.write_all(reply).unwrap();
        });
        (endpoint, seen)
    }

    fn sent(extra: serde_json::Value) -> Attachment {
        let mut file = serde_json::json!({"id":"sent","type":"file","name":"notes.txt","mimeType":"text/plain","sizeBytes":4});
        file.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(file).unwrap()
    }

    fn finish(endpoint: &str, files: Vec<Attachment>) -> State {
        let mut s = crate::tests::state(endpoint, false);
        s.can_chat = true;
        retry(&mut s, "earlier".into(), files);
        let start = std::time::Instant::now();
        while !poll(&mut s) {
            assert!(start.elapsed() < std::time::Duration::from_secs(10));
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        s
    }

    fn lines(seen: &Seen) -> Vec<String> { seen.lock().unwrap().iter().map(|r| r.0.clone()).collect() }

    fn draft_ids(s: &State) -> Vec<String> {
        s.attachments.entries(&s.page).iter().map(|entry| match &entry.status {
            crate::attachments::DraftStatus::Ready(file) => file.id.clone(),
            status => panic!("{status:?}"),
        }).collect()
    }

    const COPY: &[u8] = br#"{"id":"copy","type":"file","name":"notes.txt","mimeType":"text/plain","sizeBytes":4,"url":"/api/photo?id=copy"}"#;

    #[test]
    fn edit_retry_copies_sent_files_on_the_host() {
        let (endpoint, seen) = scripted(vec![(201, COPY)]);
        let s = finish(&endpoint, vec![sent(serde_json::json!({"url":"/api/photo?id=sent"}))]);
        assert_eq!(s.recovery.error, None);
        assert_eq!(s.editor.text, "earlier");
        assert_eq!(draft_ids(&s), ["copy"]);
        assert_eq!(*seen.lock().unwrap(), [("POST /api/photo/copy".to_owned(), br#"{"id":"sent"}"#.to_vec())]);
    }

    #[test]
    fn edit_retry_moves_the_bytes_when_the_host_cannot_copy() {
        for refusal in [401, 403, 404] {
            let (endpoint, seen) = scripted(vec![(refusal, b""), (200, b"\0\xffab"), (201, COPY)]);
            let s = finish(&endpoint, vec![sent(serde_json::json!({}))]);
            assert_eq!(s.recovery.error, None);
            assert_eq!(draft_ids(&s), ["copy"]);
            assert_eq!(lines(&seen), ["POST /api/photo/copy", "GET /api/photo?id=sent", "POST /api/photos"]);
            assert_eq!(seen.lock().unwrap()[2].1, b"\0\xffab");
        }
        // Files addressed through another route keep their own download path.
        let (endpoint, seen) = scripted(vec![(200, b"\0\xffab"), (201, COPY)]);
        let s = finish(&endpoint, vec![sent(serde_json::json!({"threadId":"golf","itemId":"item"}))]);
        assert_eq!(draft_ids(&s), ["copy"]);
        assert_eq!(lines(&seen), ["GET /api/agent?threadId=golf&itemId=item&attachmentId=sent", "POST /api/photos"]);
    }

    #[test]
    fn edit_retry_releases_copies_when_a_later_file_fails() {
        let file = || sent(serde_json::json!({}));
        let (endpoint, seen) = scripted(vec![(201, COPY), (503, br#"{"error":"Busy."}"#), (200, b"{}")]);
        let s = finish(&endpoint, vec![file(), file()]);
        assert_eq!(s.recovery.error.as_deref(), Some("Busy."));
        assert!(s.editor.text.is_empty() && draft_ids(&s).is_empty());
        assert_eq!(seen.lock().unwrap()[2], ("POST /api/photo/discard".to_owned(), br#"{"id":"copy"}"#.to_vec()));
        // A copy that is not the whole file never reaches the draft.
        let (endpoint, seen) = scripted(vec![(201, COPY), (200, b"{}")]);
        let s = finish(&endpoint, vec![sent(serde_json::json!({"sizeBytes":9}))]);
        assert!(s.recovery.error.is_some() && draft_ids(&s).is_empty());
        assert_eq!(lines(&seen), ["POST /api/photo/copy", "POST /api/photo/discard"]);
    }
}
