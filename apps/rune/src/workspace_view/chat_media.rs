//! Bounded inline photo previews and user-directed downloads of chat attachments.
use crate::{attachments::DraftStatus, transcript::{Attachment, Message}, History, Page, State};
use pulldown_cmark::{Event, Parser, Tag};
use rune::{FileDialogOptions, Image, ImageCache, Latest, Tx};
use std::{sync::Arc, time::{Duration, Instant}};
use super::{chat_media_cache::PreviewCache, document_preview::{self, Document}};

type InlineKey = (String, String);
const INLINE_FRESHNESS: Duration = Duration::from_secs(30);
const REOPEN_FRESHNESS: Duration = Duration::from_secs(30);

#[derive(PartialEq, Eq)]
enum PreviewKey {
    Photo(String),
    Native { thread: String, item: String, id: String },
    Other(Attachment),
}

impl PreviewKey {
    fn of(file: &Attachment) -> Self {
        match (&file.thread_id, &file.item_id) {
            (Some(thread), Some(item)) => Self::Native {
                thread: thread.clone(), item: item.clone(), id: file.id.clone(),
            },
            (None, None) if file.url.as_deref().is_none_or(|url| url.strip_prefix("/api/photo?id=") == Some(file.id.as_str())) =>
                Self::Photo(file.id.clone()),
            _ => Self::Other(file.clone()),
        }
    }

    fn draft_alias(file: &Attachment) -> Option<Self> {
        file.thread_id.as_ref()?;
        file.item_id.as_ref()?;
        Some(Self::Photo(file.preview_photo_id.clone()?))
    }
}

pub(crate) struct Media {
    previews: PreviewCache<PreviewKey>,
    inline_images: PreviewCache<InlineKey>,
    inline_refs: Option<Vec<InlineKey>>,
    inline_preview: Latest<(InlineKey, Result<Image, String>)>,
    loading_inline: bool,
    decoder: Arc<ImageCache>,
    next_check: Instant,
    pub viewer: Option<Viewer>,
    full: Latest<Result<Image, String>>,
    full_previews: PreviewCache<Attachment>,
    pub(super) document_text: Latest<(String, Result<document_preview::TextPreview, String>)>,
    pub(super) pdf_window: Latest<(String, bool, Result<String, String>)>,
    thumbnail: Latest<(Attachment, Result<Image, String>)>,
    pending_thumbnail: Option<Attachment>,
    html: Latest<(Page, Option<String>, Result<crate::work_area_project::state::ProjectArtifact, String>)>,
    download: Latest<(Page, Result<(), String>)>,
}

impl Default for Media {
    fn default() -> Self {
        Self {
            // Keep all 24 recent previews resident even for square 768px generations.
            previews: PreviewCache::new(54 * 1024 * 1024),
            inline_images: PreviewCache::new(64 * 1024 * 1024),
            inline_refs: None,
            inline_preview: Latest::default(),
            loading_inline: false,
            decoder: Arc::new(ImageCache::new(Arc::new(|| {}))),
            next_check: Instant::now(),
            viewer: None,
            full: Latest::default(),
            full_previews: PreviewCache::new(64 * 1024 * 1024),
            document_text: Latest::default(),
            pdf_window: Latest::default(),
            thumbnail: Latest::default(),
            pending_thumbnail: None,
            html: Latest::default(),
            download: Latest::default(),
        }
    }
}

pub(super) enum Thumbnail<'a> {
    Ready(&'a Image),
    Loading,
    Failed(&'a str),
    Unrequested,
}

impl Media {
    pub fn preview(&self, file: &Attachment) -> Option<&Image> {
        match self.thumbnail(file) {
            Thumbnail::Ready(image) => Some(image),
            _ => None,
        }
    }

    pub(super) fn thumbnail(&self, file: &Attachment) -> Thumbnail<'_> {
        let now = Instant::now();
        let key = PreviewKey::of(file);
        match self.previews.result(&key, now) {
            Some(Ok(image)) => return Thumbnail::Ready(image),
            Some(Err(error)) => return Thumbnail::Failed(error),
            None => {}
        }
        if let Some(image) = PreviewKey::draft_alias(file).and_then(|alias| self.previews.get(&alias, now)) {
            return Thumbnail::Ready(image);
        }
        if self.pending_thumbnail.as_ref().is_some_and(|pending| PreviewKey::of(pending) == key) {
            Thumbnail::Loading
        } else {
            Thumbnail::Unrequested
        }
    }

    pub fn inline_previews<'a>(&'a self, message: &'a str) -> impl Iterator<Item = (&'a str, &'a Image)> {
        self.inline_images.images(Instant::now())
            .filter_map(move |((id, src), image)| (id == message).then_some((src.as_str(), image)))
    }

    pub fn history_changed(&mut self) { self.inline_refs = None; }

    pub fn check_due(&self) -> bool {
        self.inline_refs.is_none() || Instant::now() >= self.next_check
    }
}

/// Whether the lightbox viewer is showing an unsent draft or a photo from the conversation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ViewerSource {
    Draft,
    Sent { page: Page },
}

/// An attachment shown larger in the lightbox preview.
pub(crate) struct Viewer {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub image: bool,
    pub source: ViewerSource,
    pub picture: Option<Image>,
    pub error: Option<String>,
    pub(super) file: Option<Attachment>,
    pub(super) document: Option<Document>,
}

/// Open the draft `id` on the current page in the preview, reading the uploaded copy or, while
/// it uploads, the local bytes. Files that aren't images open as an honest summary.
pub(crate) fn open_draft(s: &mut State, id: &str) {
    let entries = if s.show_groups && let Some(room) = &s.group_chat.room {
        s.group_chat.photos.entries(room)
    } else { s.attachments.entries(&s.page) };
    let Some(item) = entries.iter().find(|i| i.id == id) else { return };
    s.media.full.cancel();
    let size = match &item.status { DraftStatus::Ready(a) => a.size_bytes, _ => item.size };
    let image = item.is_image();
    let file = match &item.status {
        DraftStatus::Ready(file) => Some(file.clone()),
        _ => None,
    };
    let document = (!image).then(|| document_preview::classify(&item.name, file.as_ref().map_or("", |f| &f.mime_type)));
    s.media.viewer = Some(Viewer {
        id: item.id.clone(),
        name: item.name.clone(),
        size,
        image,
        source: ViewerSource::Draft,
        picture: None,
        error: None,
        file,
        document,
    });
    if !image {
        document_preview::load_text(s);
        return;
    }
    let mime = match &item.status {
        DraftStatus::Ready(a) => a.mime_type.clone(),
        _ => crate::host::attachment_mime(&item.name).to_owned(),
    };
    let read: Box<dyn FnOnce() -> Result<Vec<u8>, String> + Send> = match (&item.status, item.local_bytes()) {
        (DraftStatus::Ready(a), _) => { let host = s.host.clone(); let a = a.clone(); Box::new(move || host.attachment_bytes(&a)) }
        (_, Some(local)) => Box::new(move || local),
        _ => { s.media.viewer.as_mut().unwrap().error = Some("This image isn’t available yet.".into()); return; }
    };
    if let Some(wake) = &s.wake { s.media.full.set_waker(wake.clone()); }
    s.media.full.request((), move |_| read().and_then(|bytes| decode_picture(bytes, &mime)));
}

pub(super) fn html_name(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
}

pub(crate) fn open_html_link(s: &mut State, url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    if !(path.starts_with('/') || path.starts_with("file:/")) || path.starts_with("//") || !html_name(path) {
        return false;
    }
    let host = s.host.clone();
    let path = path.to_owned();
    let title = path.rsplit('/').next().unwrap_or("Preview").to_owned();
    preview_html(s, title, move || host.chat_html(&path));
    true
}

fn preview_html(s: &mut State, title: String, read: impl FnOnce() -> Result<String, String> + Send + 'static) {
    read_visual(s, title, None, read);
}

pub(super) fn activate_visual(s: &mut State, id: String, title: String, inline: bool) {
    let client = s.work_area_state.client().clone();
    let target = (inline && !s.embedded && crate::browser_engine::chromium_requested()).then(|| id.clone());
    read_visual(s, title, target, move || client.artifact_document(&id));
}

fn read_visual(s: &mut State, title: String, target: Option<String>,
    read: impl FnOnce() -> Result<String, String> + Send + 'static) {
    let page = s.page.clone();
    s.attachment_note = None;
    if let Some(wake) = &s.wake { s.media.html.set_waker(wake.clone()); }
    s.media.html.request((), move |_| {
        let result = read().and_then(|html| {
            if html.len() > 12 * 1024 * 1024 { return Err("This file exceeds the 12 MiB preview limit.".into()); }
            Ok(crate::work_area_project::state::ProjectArtifact::new(title, &html))
        });
        (page, target, result)
    });
}

pub(super) fn open_html_attachment(s: &mut State, file: Attachment) {
    close_viewer(s);
    let host = s.host.clone();
    preview_html(s, file.name.clone(), move || {
        String::from_utf8(host.attachment_bytes(&file)?).map_err(|_| "This HTML file is not UTF-8.".into())
    });
}

pub(crate) fn open_sent(s: &mut State, file: &Attachment) {
    s.media.full.cancel();
    let name = if file.name.is_empty() {
        "Photo".to_owned()
    } else {
        file.name.clone()
    };
    let image = file.is_image();
    let picture = s.media.full_previews.get(file, Instant::now()).cloned();
    s.media.viewer = Some(Viewer {
        id: file.id.clone(),
        name,
        size: file.size_bytes,
        image,
        source: ViewerSource::Sent { page: s.page.clone() },
        picture,
        error: None,
        file: Some(file.clone()),
        document: (!image).then(|| document_preview::classify(&file.name, &file.mime_type)),
    });
    if !image {
        document_preview::open_sent(s);
        return;
    }
    if s.media.viewer.as_ref().is_some_and(|v| v.picture.is_some()) { return; }
    let host = s.host.clone();
    let file = file.clone();
    let mime = if file.mime_type.is_empty() {
        crate::host::attachment_mime(&file.name).to_owned()
    } else {
        file.mime_type.clone()
    };
    if let Some(wake) = &s.wake {
        s.media.full.set_waker(wake.clone());
    }
    s.media.full.request((), move |_| {
        host.attachment_bytes(&file).and_then(|bytes| decode_picture(bytes, &mime))
    });
}

fn decode_picture(bytes: Vec<u8>, mime: &str) -> Result<Image, String> {
    let image = ImageCache::new(Arc::new(|| {})).load_mime(bytes, mime, 1600., 2.);
    image.wait().map_err(|_| "Couldn’t show this image.".to_owned())?;
    Ok(image)
}

pub(crate) fn close_viewer(s: &mut State) {
    s.media.viewer = None;
    s.media.full.cancel();
    s.media.pdf_window.cancel();
    s.media.document_text.cancel();
}

pub(crate) fn poll(s: &mut State) -> bool {
    let mut changed = false;
    if s.media.viewer.as_ref().is_some_and(|v| match &v.source {
        ViewerSource::Draft if s.show_groups => !s.group_chat.room.as_ref().is_some_and(|room|
            s.group_chat.photos.entries(room).iter().any(|i| i.id == v.id)),
        ViewerSource::Draft => !s.attachments.entries(&s.page).iter().any(|i| i.id == v.id),
        ViewerSource::Sent { page } => *page != s.page,
    }) {
        close_viewer(s);
        changed = true;
    }
    if let Some(picture) = s.media.full.take()
        && let Some(viewer) = s.media.viewer.as_mut() {
        match picture {
            Ok(image) => {
                if matches!(viewer.source, ViewerSource::Sent { .. }) && let Some(file) = &viewer.file {
                    s.media.full_previews.insert(file.clone(), Ok(image.clone()), Some(REOPEN_FRESHNESS), Instant::now());
                }
                viewer.picture = Some(image);
            }
            Err(error) => viewer.error = Some(error),
        }
        changed = true;
    }
    if let Some((page, target, result)) = s.media.html.take() && page == s.page {
        match result {
            Ok(artifact) if target.is_some() => s.browser.open_visual(page, target.unwrap(), artifact.html),
            Ok(artifact) => {
                s.browser.close_visual();
                if !s.work_area { s.open_work_area(); }
                s.work_area_state.show_browser();
                s.browser.open_project_artifact(artifact.title, artifact.html);
            }
            Err(error) => s.attachment_note = Some((page, format!("Couldn’t open HTML preview. {error}"))),
        }
        changed = true;
    }
    if let Some((page,result)) = s.media.download.take() {
        s.attachment_note = result.err().map(|error| (page,error));
        changed = true;
    }
    if let Some((id,thumbnail)) = s.media.thumbnail.take() {
        s.media.pending_thumbnail = None;
        s.media.previews.insert(PreviewKey::of(&id), thumbnail, None, Instant::now());
        changed = true;
    }
    if let Some((reference, image)) = s.media.inline_preview.take() {
        s.media.loading_inline = false;
        s.media.inline_images.insert(reference, image, Some(INLINE_FRESHNESS), Instant::now());
        changed = true;
    }
    changed
}

pub(super) fn inline_message_id(s: &State, message: &Message) -> Option<String> {
    if message.role != "assistant" || message.streaming { return None; }
    let id = message.id.as_deref()?;
    match s.target() {
        History::Main => Some(id.to_owned()),
        History::Thread(thread) | History::OwnedWorker { thread, .. } => Some(format!("{thread}:{id}")),
        _ => None,
    }
}

fn local_extension(src: &str) -> Option<String> {
    if !(src.starts_with('/') && !src.starts_with("//") || src.starts_with("file:///")) { return None; }
    Some(src.rsplit_once('.')?.1.to_ascii_lowercase())
}

fn local_image(src: &str) -> bool {
    matches!(local_extension(src).as_deref(), Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "svg"))
}

pub(super) fn open_link(s: &mut State, message: &str, src: &str, tx: &mut Tx) -> bool {
    let name = src.rsplit('/').next().unwrap_or("Image").to_owned();
    let host = s.host.clone();
    let key = (message.to_owned(), src.to_owned());
    if local_extension(src).as_deref() == Some("zip") {
        save_bytes(s, &name, tx, move || host.chat_media(&key.0, &key.1, true).map(|v| v.0));
        return true;
    }
    if !local_image(src) { return false; }
    close_viewer(s);
    s.media.viewer = Some(Viewer {
        id: src.to_owned(), name, size: 0, image: true,
        source: ViewerSource::Sent { page: s.page.clone() },
        picture: None, error: None, file: None, document: None,
    });
    if let Some(wake) = &s.wake { s.media.full.set_waker(wake.clone()); }
    s.media.full.request((), move |_| {
        host.chat_media(&key.0, &key.1, false).and_then(|(bytes, mime)| decode_picture(bytes, &mime))
    });
    true
}

fn inline_refs(s: &State) -> Vec<InlineKey> {
    let mut recent = Vec::new();
    for message in s.older_messages.iter().chain(&s.messages).rev() {
        if !message.text.contains("](") { continue; }
        let Some(message_id) = inline_message_id(s, message) else { continue; };
        for event in Parser::new(&message.text) {
            let Event::Start(Tag::Image { dest_url, .. } | Tag::Link { dest_url, .. }) = event else { continue; };
            if !local_image(&dest_url) { continue; }
            let key = (message_id.clone(), dest_url.into_string());
            if !recent.contains(&key) { recent.push(key); }
            if recent.len() == 24 { return recent; }
        }
    }
    recent
}

fn decode(cache: &ImageCache, bytes: Vec<u8>, mime: &str, width: f32) -> Result<Image, String> {
    let image = if mime.eq_ignore_ascii_case("image/svg+xml") {
        cache.load_mime(bytes, mime, width, 1.)
    } else {
        cache.load_scaled(bytes, width, 1.)
    };
    image.wait().map_err(|_| "Couldn’t decode this image.".to_owned())?;
    Ok(image)
}

/// Warm missing previews for the current conversation, not unrelated threads.
pub(crate) fn load_visible(s: &mut State) -> bool {
    let now = Instant::now();
    s.media.next_check = now + Duration::from_secs(5);
    if s.media.inline_refs.is_none() {
        s.media.inline_refs = Some(inline_refs(s));
    }
    if !s.media.loading_inline {
        let next = s.media.inline_refs.as_deref().unwrap_or_default().iter().rev()
            .filter(|key| !s.media.inline_images.touch(key, now)).last().cloned();
        if let Some(next) = next {
            let host = s.host.clone();
            let decoder = s.media.decoder.clone();
            if let Some(wake) = &s.wake { s.media.inline_preview.set_waker(wake.clone()); }
            s.media.loading_inline = true;
            s.media.inline_preview.request(next, move |key| {
                let image = host.chat_media(&key.0, &key.1, false)
                    .and_then(|(bytes, mime)| decode(&decoder, bytes, &mime, 640.));
                (key, image)
            });
        }
    }
    if s.media.pending_thumbnail.is_some() { return false; }
    let entries = if s.show_groups && let Some(room) = &s.group_chat.room {
        s.group_chat.photos.entries(room)
    } else { s.attachments.entries(&s.page) };
    let drafts = entries.iter().filter_map(|item| {
        if !item.has_local_thumbnail() && let DraftStatus::Ready(a) = &item.status { Some(a) } else { None }
    });
    let outgoing = s.outbox.entries(&s.page).iter().rev().flat_map(|entry| &entry.attachments);
    let history = s.older_messages.iter().chain(&s.messages).rev().flat_map(|m| &m.photos);
    let mut recent = Vec::new();
    let room = s.group_chat.history_photos().take(if s.show_groups { 24 } else { 0 });
    for item in drafts.chain(room).chain(outgoing).chain(history).filter(|a| a.is_image()) {
        if !recent.contains(&item) { recent.push(item); }
        if recent.len() == 24 { break; }
    }
    let next = recent.into_iter().rev()
        .filter(|file| {
            let cache = &mut s.media.previews;
            if cache.touch(&PreviewKey::of(file), now) { return false; }
            !PreviewKey::draft_alias(file).is_some_and(|alias| cache.get(&alias, now).is_some() && cache.touch(&alias, now))
        }).last().cloned();
    let Some(item) = next else { return false; };
    let host = s.host.clone();
    let decoder = s.media.decoder.clone();
    if let Some(wake) = &s.wake { s.media.thumbnail.set_waker(wake.clone()); }
    s.media.pending_thumbnail = Some(item.clone());
    s.media.thumbnail.request(item, move |item| {
        let width = if item.visual().is_some() || item.is_generated_image() { 768. } else { 352. };
        let image = host.attachment_bytes(&item)
            .and_then(|bytes| decode(&decoder, bytes, &item.mime_type, width));
        (item, image)
    });
    true
}

pub(super) fn save(s: &mut State, file: &Attachment, tx: &mut Tx) {
    let host = s.host.clone();
    let file = file.clone();
    save_bytes(s, &file.name.clone(), tx, move || host.attachment_bytes(&file));
}

fn save_bytes(s: &mut State, name: &str, tx: &mut Tx,
    read: impl FnOnce() -> Result<Vec<u8>, String> + Send + 'static) {
    if s.media.download.is_pending() { return; }
    let page = s.page.clone();
    let name = std::path::Path::new(name).file_name()
        .and_then(|s| s.to_str()).filter(|s| !s.is_empty()).unwrap_or("Attachment").to_owned();
    tx.save_file(FileDialogOptions { title: "Save attachment".into(),file_name:Some(name),..Default::default() },
        move |s:&mut State, result, _| {
            let path = match result {
                Ok(Some(path)) => path,
                Ok(None) => return,
                Err(err) => { s.attachment_note = Some((page,err.to_string())); return; }
            };
            if let Some(wake) = &s.wake { s.media.download.set_waker(wake.clone()); }
            s.media.download.request((), move |_| {
                let outcome = read().and_then(|bytes| {
                    use std::io::Write;
                    let tmp = path.with_file_name(format!(".tot-download-{}",uuid::Uuid::new_v4()));
                    let mut options = std::fs::OpenOptions::new();
                    options.write(true).create_new(true);
                    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
                    let mut f = options.open(&tmp).map_err(|e| e.to_string())?;
                    let result = f.write_all(&bytes).and_then(|_| std::fs::rename(&tmp,&path));
                    if result.is_err() { let _ = std::fs::remove_file(tmp); }
                    result.map_err(|e| e.to_string())
                });
                (page,outcome)
            });
        });
}
