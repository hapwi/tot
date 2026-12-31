use super::{Colors, chat_media::{Viewer, ViewerSource, close_viewer, save}};
use crate::{ChatLink, State, attachments::DraftStatus, transcript::Attachment};
use rune::{Cursor, El, ScrollSpec, TextStyle, Tx, col, icon, row, text};
use std::sync::Arc;

const TEXT_LIMIT: usize = 16 * 1024;

pub(super) enum Document {
    /// A PDF, or an Office document the host converts to PDF for reading (`office`).
    Pdf { opening: bool, office: bool },
    Text(TextState),
    Other,
}

pub(super) enum TextState { Waiting, Loading, Ready(TextPreview), Failed }

pub(super) struct TextPreview {
    text: String,
    clipped: bool,
}

pub(super) fn classify(name: &str, mime: &str) -> Document {
    let extension = name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase());
    if mime == "application/pdf" || (matches!(mime, "" | "application/octet-stream") && extension.as_deref() == Some("pdf")) {
        Document::Pdf { opening: false, office: false }
    } else if is_office(extension.as_deref(), mime) {
        Document::Pdf { opening: false, office: true }
    } else if mime.starts_with("text/") || matches!(mime, "application/json" | "application/xml" | "image/svg+xml")
        || (matches!(mime, "" | "application/octet-stream") && matches!(extension.as_deref(), Some(
            "txt" | "md" | "markdown" | "csv" | "tsv" | "json" | "jsonl" | "log" | "html" | "htm" | "xml" | "svg"
            | "diff" | "patch" | "py" | "js" | "ts" | "tsx" | "css" | "sql" | "sh" | "yaml" | "yml" | "ics"
        )))
    {
        Document::Text(TextState::Waiting)
    } else {
        Document::Other
    }
}

fn is_office(extension: Option<&str>, mime: &str) -> bool {
    mime.starts_with("application/vnd.openxmlformats-officedocument.")
        || mime.starts_with("application/vnd.oasis.opendocument.")
        || matches!(mime, "application/msword" | "application/vnd.ms-excel" | "application/vnd.ms-powerpoint" | "application/rtf")
        || (matches!(mime, "" | "application/octet-stream")
            && matches!(extension, Some("docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "odt" | "ods" | "odp" | "rtf")))
}

fn text_preview(bytes: &[u8]) -> Result<TextPreview, String> {
    let prefix = &bytes[..bytes.len().min(TEXT_LIMIT)];
    let prefix = match std::str::from_utf8(prefix) {
        Ok(prefix) => prefix,
        Err(error) if error.error_len().is_none() && bytes.len() > TEXT_LIMIT =>
            std::str::from_utf8(&prefix[..error.valid_up_to()]).map_err(|_| "This file isn’t UTF-8 text.")?,
        _ => return Err("This file isn’t UTF-8 text.".into()),
    };
    if prefix.contains('\0') { return Err("This file isn’t plain text.".into()); }
    let mut lines = prefix.split_inclusive('\n');
    let text: String = lines.by_ref().take(250).collect();
    Ok(TextPreview { text, clipped: bytes.len() > TEXT_LIMIT || lines.next().is_some() })
}

fn attachment(s: &State, viewer: &Viewer) -> Option<Attachment> {
    viewer.file.clone().or_else(|| {
        if viewer.source != ViewerSource::Draft { return None; }
        let draft = s.attachments.entries(&s.page).iter().find(|draft| draft.id == viewer.id)?;
        if let DraftStatus::Ready(file) = &draft.status { Some(file.clone()) } else { None }
    })
}

pub(super) fn open_sent(s: &mut State) {
    load_text(s);
    if !s.embedded { open(s, false); }
}

pub(super) fn load_text(s: &mut State) {
    let Some(viewer) = &s.media.viewer else { return; };
    if !matches!(viewer.document, Some(Document::Text(TextState::Waiting))) { return; }
    let Some(file) = attachment(s, viewer) else { return; };
    let id = viewer.id.clone();
    let open = Arc::downgrade(&viewer.open);
    let host = s.host.clone();
    s.media.viewer.as_mut().unwrap().document = Some(Document::Text(TextState::Loading));
    if let Some(wake) = &s.wake { s.media.document_text.set_waker(wake.clone()); }
    s.media.document_text.request(file, move |file| {
        (id, host.attachment_bytes_while(&file, &|| open.strong_count() > 0).and_then(|bytes| text_preview(&bytes)))
    });
}

fn open(s: &mut State, external: bool) {
    let Some(viewer) = &s.media.viewer else { return; };
    let Some(Document::Pdf { opening: false, office }) = viewer.document else { return; };
    let Some(file) = attachment(s, viewer) else { return; };
    let id = viewer.id.clone();
    let host = s.host.clone();
    let viewer = s.media.viewer.as_mut().unwrap();
    viewer.error = None;
    viewer.document = Some(Document::Pdf { opening: true, office });
    if let Some(wake) = &s.wake { s.media.pdf_window.set_waker(wake.clone()); }
    let native = !external && !s.embedded;
    s.media.pdf_window.request(file, move |file| (id, external, host.pdf_preview_url(&file, native)));
}

pub(crate) fn poll(s: &mut State, tx: &mut Tx) -> bool {
    let mut changed = false;
    if let Some((id, result)) = s.media.document_text.take()
        && let Some(viewer) = s.media.viewer.as_mut().filter(|v| v.id == id)
    {
        match result {
            Ok(preview) => viewer.document = Some(Document::Text(TextState::Ready(preview))),
            Err(error) => {
                viewer.error = Some(error);
                viewer.document = Some(Document::Text(TextState::Failed));
            }
        }
        changed = true;
    }
    if s.media.viewer.as_ref().is_some_and(|v| matches!(v.document, Some(Document::Text(TextState::Waiting)))
        && attachment(s, v).is_some()) {
        load_text(s);
        changed = true;
    }
    if let Some((id, external, result)) = s.media.pdf_window.take()
        && s.media.viewer.as_ref().is_some_and(|v| v.id == id)
    {
        let viewer = s.media.viewer.as_mut().unwrap();
        let office = matches!(viewer.document, Some(Document::Pdf { office: true, .. }));
        viewer.document = Some(Document::Pdf { opening: false, office });
        let error = match result {
            Ok(url) if external || s.embedded => tx.open_url_then(&url, |s: &mut State, result, _| {
                if let Err(error) = result && let Some(viewer) = &mut s.media.viewer
                    && matches!(viewer.document, Some(Document::Pdf { .. })) {
                    viewer.error = Some(error.to_string());
                }
            }).err().map(|error| error.to_string()),
            Ok(url) => match s.route_chat_link(&url) {
                ChatLink::InApp => { close_viewer(s); None }
                _ => Some("Couldn’t open the document viewer.".into()),
            },
            Err(error) => Some(error),
        };
        if let Some(error) = error && let Some(viewer) = &mut s.media.viewer {
            viewer.error = Some(error);
        }
        changed = true;
    }
    changed
}

pub(super) fn label(document: &Document) -> &'static str {
    match document {
        Document::Pdf { office: false, .. } => "PDF",
        Document::Pdf { office: true, .. } => "Document",
        Document::Text(_) => "Text",
        Document::Other => "File",
    }
}

pub(super) fn body(s: &State, v: &Viewer, document: &Document, bounds: (f32, f32), c: &Colors) -> El {
    let width = bounds.0.min(match document { Document::Text(_) => 640., _ => 400. });
    let file = attachment(s, v);
    let live_office = file.as_ref().is_some_and(|f| crate::work_area_client::office_file(&f.name));
    let mut body = col().w(width).min_w(0.).gap(12.);
    if let Some(error) = &v.error {
        body = body.child(text(error.clone()).color(c.waiting).wrap().role("status"));
    }
    match document {
        Document::Text(TextState::Ready(preview)) => {
            body = body.child(
                col().key("document-text").w_full().max_h((bounds.1 - 60.).max(40.))
                    .scroll(ScrollSpec::default()).radius(8.).fill(c.well)
                    .child(text(preview.text.clone()).font(TextStyle::new(13., 400.).lh(20.))
                        .color(c.text).w_full().padding(12.).wrap_anywhere().selectable(true)),
            );
            if preview.clipped {
                body = body.child(text("Showing the beginning of this file. Save it to read the rest.").color(c.muted).wrap());
            }
        }
        Document::Text(TextState::Waiting | TextState::Loading) => {
            body = body.child(text(if file.is_none() { "Preview is available when the upload finishes." } else { "Loading preview…" })
                .color(c.secondary).role("status").wrap());
        }
        Document::Pdf { opening, office } => {
            let detail = if file.is_none() {
                "Preview is available when the upload finishes."
            } else if *opening {
                if *office { "Preparing a preview…" } else { "Opening PDF…" }
            } else if live_office {
                "Select content and ask Tot to edit a working copy. The original stays unchanged."
            } else if s.embedded {
                if *office { "Read this document in your browser." } else { "Read this PDF in your browser." }
            } else if *office {
                "Read and scroll this document in Tot’s browser."
            } else {
                "Read, scroll and zoom this PDF in Tot’s browser."
            };
            body = body.child(text(detail).color(c.secondary).role("status").wrap());
        }
        Document::Other => {
            let detail = if file.is_some() { "Save this file to open it in a compatible app." }
                else { "This file type doesn’t have an in-app preview." };
            body = body.child(text(detail).color(c.secondary).wrap());
        }
        _ => {}
    }
    if let Some(file) = file {
        let mut actions = row().w_full().gap(6.).flex_wrap();
        if !s.embedded && super::chat_media::html_name(&file.name) {
            let html = file.clone();
            actions = actions.child(button("browser-html", "Open in browser", c)
                .on_press(move |s: &mut State| super::chat_media::open_html_attachment(s, html.clone())));
        }
        if let Document::Pdf { opening: false, office } = document {
            if !s.embedded {
                actions = actions.child(button("preview-pdf", if live_office { "Open document" } else if *office { "Open preview" } else { "Open PDF preview" }, c)
                    .on_press(|s: &mut State| open(s, false)));
            }
            actions = actions.child(button("browser-pdf", "Open in browser", c)
                .on_press(|s: &mut State| open(s, true)));
        }
        body = body.child(actions.child(button("save-document", "Save file", c)
            .on_press_tx(move |s: &mut State, tx| save(s, &file, tx))));
    }
    body
}

fn button(key: &'static str, label: &'static str, c: &Colors) -> El {
    row().key(key).h(32.).px(9.).gap(5.).items_center().radius(8.).fill(c.well)
        .focus_border(c.accent).hover_fill(c.well_hover).cursor(Cursor::Pointer)
        .role("button").label(label).focusable(true).press_on_return()
        .child(icon(if key == "save-document" { &crate::hugeicons::DOWNLOAD } else { &crate::hugeicons::EXTERNAL_LINK }, 13.).color(c.secondary))
        .child(text(label).font(TextStyle::new(12., 500.)).color(c.text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{tests::{find, press, settle, state}, workspace_view::view};
    use rune::{Env, Runtime};
    use std::{
        io::{BufRead, BufReader, Write}, net::TcpListener,
        time::{Duration, Instant},
    };

    const PDF: &[u8] = include_bytes!("../../../../test/fixtures/documents/field-notes.pdf");
    const CSV: &[u8] = include_bytes!("../../../../test/fixtures/documents/notes.csv");
    const TOKEN: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

    fn file(id: &str, name: &str, mime: &str, size: usize, source: &str) -> Attachment {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": name, "mimeType": mime, "type": "file", "sizeBytes": size, "url": source
        })).unwrap()
    }

    fn fixture(endpoint: &str) -> State {
        let mut s = state(endpoint, false);
        s.rail_hidden = true;
        s.history_loaded = true;
        s.next_read = f64::MAX;
        s
    }

    fn serve() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten().take(4) {
                stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut reader = BufReader::new(&stream);
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" { break; }
                    headers.push_str(&line.to_ascii_lowercase());
                }
                let (mime, data) = if request.starts_with("GET /api/media?messageId=generated&attachmentId=csv ") {
                    ("application/octet-stream", CSV.to_vec())
                } else {
                    assert!(request.starts_with("GET /api/photo?id=pdf ") ||
                        request.starts_with("GET /api/media?messageId=generated&attachmentId=pdf "), "{request}");
                    assert!(headers.contains("x-tot-document-preview: 1"));
                    assert!(headers.contains("x-tot-request: 1"));
                    ("application/json", format!(r#"{{"token":"{}"}}"#, &TOKEN[..43]).into_bytes())
                };
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", data.len()).unwrap();
                stream.write_all(&data).unwrap();
            }
        });
        origin
    }

    fn wait(rt: &mut Runtime<State>, until: impl Fn(&State) -> bool) {
        let start = Instant::now();
        while !until(&rt.state) {
            assert!(start.elapsed() < Duration::from_secs(4), "document preview did not settle");
            rt.update(|s, tx| { poll(s, tx); });
            std::thread::sleep(Duration::from_millis(5));
        }
        settle(rt);
    }

    #[test]
    fn document_preview_opens_generated_text_and_pdf_on_first_click_at_both_widths() {
        for size in [(390., 640.), (1160., 780.)] {
            let endpoint = serve();
            let mut s = fixture(&endpoint);
            s.messages = vec![serde_json::from_value(serde_json::json!({
                "id": "generated", "role": "assistant", "text": "Files from the agent.", "createdAt": "2026-12-06T17:00:00Z",
                "photos": [
                    {"id": "csv", "type": "file", "name": "Milestones.csv", "mimeType": "text/csv", "url": "/api/media?messageId=generated&attachmentId=csv"},
                    {"id": "pdf", "type": "file", "name": "Field Notes.pdf", "mimeType": "application/pdf", "url": "/api/media?messageId=generated&attachmentId=pdf"},
                    {"id": "bin", "type": "file", "name": "Export.bin", "mimeType": "application/octet-stream", "url": "/api/media?messageId=generated&attachmentId=bin"}
                ]
            })).unwrap()];
            let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
            settle(&mut rt);
            press(&mut rt, "entry/generated/file/0");
            wait(&mut rt, |s| matches!(s.media.viewer.as_ref().and_then(|v| v.document.as_ref()), Some(Document::Text(TextState::Ready(_)))));
            assert!(find(&rt, "document-text").is_some());
            assert!(find(&rt, "save-document").is_some());
            rt.update(|s, _| close_viewer(s));
            settle(&mut rt);
            press(&mut rt, "entry/generated/file/2");
            settle(&mut rt);
            assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Save this file to open it in a compatible app.")));
            assert!(find(&rt, "save-document").is_some());
            rt.update(|s, _| close_viewer(s));
            settle(&mut rt);
            press(&mut rt, "entry/generated/file/1");
            wait(&mut rt, |s| s.media.viewer.is_none());
            assert!(rt.state.work_area);
            assert_eq!(rt.state.work_area_state.take_open_url().as_deref(), Some(format!("{endpoint}/?pdf-preview#{}", &TOKEN[..43]).as_str()));
            let pdf = file("pdf", "Field Notes.pdf", "application/pdf", PDF.len(), "/api/photo?id=pdf");
            rt.update(move |s, _| {
                s.close_work_area();
                s.attachments.restore(s.page.clone(), vec![pdf]);
                let id = s.attachments.entries(&s.page)[0].id.clone();
                super::super::chat_media::open_draft(s, &id);
            });
            settle(&mut rt);
            let panel = find(&rt, "draft-preview").unwrap();
            for key in ["preview-pdf", "browser-pdf", "save-document"] {
                let button = find(&rt, key).unwrap();
                assert!(button[0] >= panel[0] && button[0] + button[2] <= panel[0] + panel[2], "{size:?}: {key}");
            }
            press(&mut rt, "browser-pdf");
            wait(&mut rt, |s| matches!(s.media.viewer.as_ref().and_then(|v| v.document.as_ref()), Some(Document::Pdf { opening: false, .. })));
            let requests = rt.take_url_requests();
            assert_eq!(requests, [format!("{endpoint}/?pdf-preview#{}", &TOKEN[..43])]);
            press(&mut rt, "preview-pdf");
            wait(&mut rt, |s| s.media.viewer.is_none());
            assert!(rt.state.work_area);
            assert_eq!(rt.state.work_area_state.take_open_url().as_deref(), Some(format!("{endpoint}/?pdf-preview#{}", &TOKEN[..43]).as_str()));
        }
    }

    #[test]
    fn document_preview_bounds_text_and_never_treats_binary_as_a_document() {
        let mut bytes = vec![b'a'; TEXT_LIMIT - 1];
        bytes.extend("é".as_bytes());
        let preview = text_preview(&bytes).unwrap();
        assert_eq!(preview.text.len(), TEXT_LIMIT - 1);
        assert!(preview.clipped);
        assert!(text_preview(&[0, b'a']).is_err());
        assert!(matches!(classify("notes.pdf", "text/plain"), Document::Text(TextState::Waiting)));
        assert!(matches!(classify("notes.pdf", "application/octet-stream"), Document::Pdf { .. }));
        assert!(matches!(classify("notes.docx", "application/octet-stream"), Document::Pdf { office: true, .. }));
        assert!(matches!(classify("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
            Document::Pdf { office: true, .. }));
        assert!(matches!(classify("archive.zip", "application/zip"), Document::Other));
    }

    #[test]
    #[ignore = "writes native visual evidence to TOT_DOCUMENT_SNAP_DIR"]
    fn document_preview_native_snapshots() {
        let dir = std::env::var("TOT_DOCUMENT_SNAP_DIR").unwrap();
        for (name, size, theme, pdf) in [
            ("narrow-pdf", "390x640", "dark", true),
            ("wide-text", "1160x780", "light", false),
        ] {
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS, families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Document preview fixture", (1160., 780.), || unreachable!(), view)
            };
            let out = format!("{dir}/{name}.png");
            rune::App::new(spec).init(move || {
                let mut s = fixture("http://127.0.0.1:1");
                let attachment = if pdf {
                    file("pdf", "Field Notes.pdf", "application/pdf", PDF.len(), "/api/photo?id=pdf")
                } else {
                    file("csv", "Milestones.csv", "text/csv", CSV.len(), "/api/photo?id=csv")
                };
                super::super::chat_media::open_sent(&mut s, &attachment);
                if !pdf {
                    s.media.document_text.cancel();
                    s.media.viewer.as_mut().unwrap().document = Some(Document::Text(TextState::Ready(text_preview(CSV).unwrap())));
                }
                s
            }).args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
                .try_run().unwrap();
        }
    }
}
