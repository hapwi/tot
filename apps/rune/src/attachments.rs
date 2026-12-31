//! Files and photos attached to an unsent message, kept per conversation like its draft text.
//!
//! Each file uploads to the host's draft attachment store as soon as it is picked or dropped
//! (the web and iPhone composers' `/api/photos` route), so Send only names host ids. A file
//! removed before sending is released on the host.
//!
//! Uploads run on their own thread per picked batch, one file after another, never on Rune's
//! shared `Latest` workers, so background reads can't hold up what the user just attached.

use crate::{host::Host, transcript::Attachment};
use rune::{Image, ImageCache, Waker};
use std::{
    collections::HashMap,
    hash::Hash,
    path::PathBuf,
    sync::{Arc, atomic::{AtomicBool, Ordering}, mpsc::{Receiver, TryRecvError, channel}},
};

/// T3's limit on attachments per message.
pub const MAX_ATTACHMENTS: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DraftStatus {
    Uploading,
    Ready(Attachment),
    Failed(String),
}

#[derive(Clone)]
enum Source {
    File(PathBuf),
    Bytes { name: String, mime: &'static str, bytes: Arc<[u8]> },
}

impl Source {
    fn upload(self, host: &Host, cancelled: &AtomicBool) -> Result<Attachment, String> {
        match self {
            Self::File(path) => host.upload_attachment(&path, cancelled),
            Self::Bytes { name, mime, bytes } => host.upload_until(
                &name, mime, bytes.to_vec(), cancelled,
            ),
        }
    }
}

pub struct DraftAttachment {
    /// This draft item's own id, stable across a retried upload.
    pub id: String,
    pub name: String,
    pub size: u64,
    pub comment: Option<String>,
    /// Where the bytes came from, for a retried upload; empty once restored from a message.
    source: Option<Source>,
    thumbnail: Option<DraftThumbnail>,
    pub status: DraftStatus,
}

enum DraftThumbnail {
    Decoding(Image),
    Ready(Image),
}

impl DraftAttachment {
    pub fn is_uploading(&self) -> bool {
        matches!(self.status, DraftStatus::Uploading)
    }
    pub fn error(&self) -> Option<&str> {
        match &self.status {
            DraftStatus::Failed(error) => Some(error),
            _ => None,
        }
    }
    /// The draft's own bytes while its upload is in flight or failed, for a local preview.
    pub fn local_bytes(&self) -> Option<Result<Vec<u8>, String>> {
        match self.source.as_ref()? {
            Source::File(path) => Some(std::fs::read(path).map_err(|_| "Couldn’t read this file.".to_owned())),
            Source::Bytes { bytes, .. } => Some(Ok(bytes.to_vec())),
        }
    }
    pub fn local_preview(&self) -> Option<&Image> {
        match &self.thumbnail {
            Some(DraftThumbnail::Ready(image)) => Some(image),
            _ => None,
        }
    }
    pub fn has_local_thumbnail(&self) -> bool {
        self.thumbnail.is_some()
    }
    fn poll_thumbnail(&mut self) -> bool {
        let Some(DraftThumbnail::Decoding(image)) = &self.thumbnail else { return false; };
        if !image.is_ready() { return false; }
        self.thumbnail = image.error().is_none().then(|| DraftThumbnail::Ready(image.clone()));
        true
    }
    pub fn is_image(&self) -> bool {
        match &self.status {
            DraftStatus::Ready(a) => a.is_image(),
            _ => crate::host::attachment_mime(&self.name).starts_with("image/"),
        }
    }
}

/// One batch of uploads on its own thread, answering per file as each finishes.
struct Lane {
    ids: Vec<String>,
    results: Receiver<(String, Result<Attachment, String>)>,
    /// One flag per file, set when its draft is removed.
    cancelled: Vec<Arc<AtomicBool>>,
}

fn upload_lane(files: Vec<(String, Source)>, host: &Host, wake: Option<&Waker>) -> Option<Lane> {
    let ids = files.iter().map(|(id, _)| id.clone()).collect();
    let cancelled: Vec<_> = files.iter().map(|_| Arc::new(AtomicBool::new(false))).collect();
    let flags = cancelled.clone();
    let (answer, results) = channel();
    let host = host.clone();
    let wake = wake.cloned();
    std::thread::Builder::new()
        .name("tot-upload".into())
        .spawn(move || {
            for ((id, source), cancelled) in files.into_iter().zip(flags) {
                if cancelled.load(Ordering::Relaxed) { continue; }
                let outcome = source.upload(&host, &cancelled);
                if answer.send((id, outcome)).is_err() {
                    return;
                }
                if let Some(wake) = &wake {
                    wake();
                }
            }
        })
        .ok()?;
    Some(Lane { ids, results, cancelled })
}

/// Every conversation's draft attachments, independent of each other.
pub struct Drafts<P: Eq + Hash + Clone> {
    pages: HashMap<P, Vec<DraftAttachment>>,
    lanes: Vec<Lane>,
    thumbnails: Option<ImageCache>,
    /// Host ids of uploads that finished after their file was removed, to release.
    orphans: Vec<String>,
}

impl<P: Eq + Hash + Clone> Default for Drafts<P> {
    fn default() -> Self {
        Self {
            pages: HashMap::new(),
            lanes: Vec::new(),
            thumbnails: None,
            orphans: Vec::new(),
        }
    }
}

impl<P: Eq + Hash + Clone> Drafts<P> {
    pub fn entries(&self, page: &P) -> &[DraftAttachment] {
        self.pages.get(page).map(Vec::as_slice).unwrap_or(&[])
    }

    /// Adds files to `page`'s draft in the order given and starts uploading each. Folders and
    /// anything past T3's per-message limit are left out; the returned note says so.
    pub fn add(
        &mut self,
        page: P,
        paths: &[PathBuf],
        host: &Host,
        wake: Option<&Waker>,
    ) -> Option<String> {
        let list = self.pages.entry(page).or_default();
        let mut note = None;
        let mut batch = Vec::new();
        for path in paths {
            if list.len() >= MAX_ATTACHMENTS {
                note = Some(format!(
                    "Tot accepts up to {MAX_ATTACHMENTS} attachments per message."
                ));
                break;
            }
            let Ok(meta) = std::fs::metadata(path) else {
                note = Some("A dropped item couldn’t be read and was skipped.".into());
                continue;
            };
            if !meta.is_file() {
                note = Some("Folders can’t be attached; attach the files inside.".into());
                continue;
            }
            let item = DraftAttachment {
                id: uuid::Uuid::new_v4().to_string(),
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "file".into()),
                size: meta.len(),
                comment: None,
                source: Some(Source::File(path.clone())),
                thumbnail: None,
                status: DraftStatus::Uploading,
            };
            batch.push((item.id.clone(), Source::File(path.clone())));
            list.push(item);
        }
        if !batch.is_empty() {
            self.start(batch, host, wake);
        }
        note
    }

    pub fn add_simulator_capture(
        &mut self, page: P, bytes: Vec<u8>, host: &Host, wake: Option<&Waker>,
    ) -> Option<String> {
        self.add_png(page, "Simulator screenshot.png", bytes, host, wake)
    }

    pub fn add_png(
        &mut self, page: P, name: &str, bytes: impl Into<Arc<[u8]>>, host: &Host, wake: Option<&Waker>,
    ) -> Option<String> {
        self.add_bytes(page, name, "image/png", bytes.into(), host, wake)
    }

    pub fn add_annotation(
        &mut self, page: P, bytes: Vec<u8>, comment: &str, host: &Host, wake: Option<&Waker>,
    ) -> Option<String> {
        let note = self.add_png(page.clone(), "Annotation.png", bytes, host, wake);
        if note.is_none() && !comment.is_empty()
            && let Some(item) = self.pages.get_mut(&page).and_then(|items| items.last_mut())
        {
            item.comment = Some(comment.to_owned());
        }
        note
    }

    // The host takes one message and an ordered file list. Number only at serialization
    // so removing a file or retrying an upload cannot shift a comment to another image.
    pub fn with_comments<'a>(&self, page: &P, mut body: std::borrow::Cow<'a, str>) -> std::borrow::Cow<'a, str> {
        for (index, item) in self.entries(page).iter().enumerate() {
            if let Some(comment) = &item.comment {
                if !body.is_empty() { body.to_mut().push_str("\n\n"); }
                body.to_mut().push_str(&format!("Attachment {} ({}): {comment}", index + 1, item.name));
            }
        }
        body
    }

    pub fn add_pasted_text(
        &mut self, page: P, text: &str, host: &Host, wake: Option<&Waker>,
    ) -> Result<(), String> {
        let list = self.entries(&page);
        let name = (1..).map(|n| if n == 1 { "pasted-text.txt".into() } else {
            format!("pasted-text-{n}.txt")
        }).find(|name| !list.iter().any(|item| item.name.eq_ignore_ascii_case(name))).unwrap();
        let mime = "text/plain;charset=utf-8";
        crate::host::check_attachment_size(&name, mime, text.len() as u64)?;
        match self.add_bytes(page, &name, mime, Arc::from(text.as_bytes()), host, wake) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    pub(crate) fn add_bytes(
        &mut self, page: P, name: &str, mime: &'static str, bytes: Arc<[u8]>,
        host: &Host, wake: Option<&Waker>,
    ) -> Option<String> {
        let list = self.pages.entry(page).or_default();
        if list.len() >= MAX_ATTACHMENTS {
            return Some(format!("Tot accepts up to {MAX_ATTACHMENTS} attachments per message."));
        }
        let size = bytes.len() as u64;
        let thumbnail = (mime == "image/png" && crate::host::check_attachment_size(name, mime, size).is_ok())
            .then(|| {
                let cache = self.thumbnails.get_or_insert_with(|| ImageCache::new(wake.cloned().unwrap_or_else(|| Arc::new(|| {}))));
                DraftThumbnail::Decoding(cache.load_scaled(bytes.clone(), 48., 3.))
            });
        let source = Source::Bytes { name: name.into(), mime, bytes };
        let id = uuid::Uuid::new_v4().to_string();
        list.push(DraftAttachment { id: id.clone(), name: name.into(), size, comment: None,
            source: Some(source.clone()), thumbnail, status: DraftStatus::Uploading });
        self.start(vec![(id, source)], host, wake);
        None
    }

    fn start(&mut self, batch: Vec<(String, Source)>, host: &Host, wake: Option<&Waker>) {
        match upload_lane(batch.clone(), host, wake) {
            Some(lane) => self.lanes.push(lane),
            None => {
                for (id, _) in batch {
                    self.set_status(&id, DraftStatus::Failed("Couldn’t start the upload. Retry.".into()));
                }
            }
        }
    }

    fn set_status(&mut self, id: &str, status: DraftStatus) -> bool {
        match self.pages.values_mut().flatten().find(|i| i.id == id) {
            Some(item) => {
                if matches!(status, DraftStatus::Ready(_)) {
                    item.source = None;
                }
                item.status = status;
                true
            }
            None => false,
        }
    }

    /// Takes finished uploads and local thumbnails. Returns whether any draft changed.
    pub fn poll(&mut self, host: &Host) -> bool {
        let mut changed = false;
        for item in self.pages.values_mut().flatten() {
            changed |= item.poll_thumbnail();
        }
        let mut finished = Vec::new();
        let mut interrupted = Vec::new();
        self.lanes.retain(|lane| loop {
            match lane.results.try_recv() {
                Ok(answer) => finished.push(answer),
                Err(TryRecvError::Empty) => return true,
                Err(TryRecvError::Disconnected) => {
                    interrupted.extend(lane.ids.iter().cloned());
                    return false;
                }
            }
        });
        for (id, result) in finished {
            let status = match result {
                Ok(attachment) => {
                    let host_id = attachment.id.clone();
                    if !self.set_status(&id, DraftStatus::Ready(attachment)) {
                        self.orphans.push(host_id);
                    }
                    changed = true;
                    continue;
                }
                Err(error) => DraftStatus::Failed(error),
            };
            changed |= self.set_status(&id, status);
        }
        // A lane that ended without answering for a file leaves it failed, never uploading.
        for id in interrupted {
            if self
                .pages
                .values()
                .flatten()
                .any(|i| i.id == id && i.is_uploading())
            {
                changed |= self.set_status(
                    &id,
                    DraftStatus::Failed("The upload was interrupted. Retry.".into()),
                );
            }
        }
        for id in self.orphans.drain(..) {
            release(host, id);
        }
        changed
    }

    /// Uploads a failed file again from its original bytes.
    pub fn retry(&mut self, page: &P, id: &str, host: &Host, wake: Option<&Waker>) -> bool {
        let Some(item) = self
            .pages
            .get_mut(page)
            .and_then(|list| list.iter_mut().find(|i| i.id == id))
        else {
            return false;
        };
        if item.error().is_none() {
            return false;
        }
        let Some(source) = item.source.clone() else { return false; };
        item.status = DraftStatus::Uploading;
        let batch = vec![(item.id.clone(), source)];
        self.start(batch, host, wake);
        true
    }

    /// Removes one file from the draft and releases its upload on the host.
    pub fn remove(&mut self, page: &P, id: &str, host: &Host) -> bool {
        let Some(list) = self.pages.get_mut(page) else {
            return false;
        };
        let Some(index) = list.iter().position(|i| i.id == id) else {
            return false;
        };
        let item = list.remove(index);
        if list.is_empty() {
            self.pages.remove(page);
        }
        for lane in &self.lanes {
            if let Some(at) = lane.ids.iter().position(|item| item == id) {
                lane.cancelled[at].store(true, Ordering::Relaxed);
            }
        }
        // A running single request is released when it finishes (see `poll`).
        if let DraftStatus::Ready(attachment) = item.status {
            release(host, attachment.id);
        }
        true
    }

    /// Whether `page`'s draft has files and every one is uploaded.
    pub fn all_ready(&self, page: &P) -> bool {
        let entries = self.entries(page);
        !entries.is_empty()
            && entries
                .iter()
                .all(|i| matches!(i.status, DraftStatus::Ready(_)))
    }

    /// A room post can finish after more files have been added to the next draft.
    pub fn forget_sent(&mut self, page: &P, sent: &[Attachment]) {
        if let Some(entries) = self.pages.get_mut(page) {
            entries.retain(|entry| !matches!(&entry.status, DraftStatus::Ready(file) if sent.contains(file)));
            if entries.is_empty() { self.pages.remove(page); }
        }
    }

    /// Takes `page`'s uploaded files, in order, for sending. Empty unless all are uploaded.
    pub fn take_ready(&mut self, page: &P) -> Vec<Attachment> {
        if !self.all_ready(page) {
            return Vec::new();
        }
        self.pages
            .remove(page)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|item| match item.status {
                DraftStatus::Ready(attachment) => Some(attachment),
                _ => None,
            })
            .collect()
    }

    /// Puts an unsent message's files back in front of `page`'s draft (Edit on a failed send).
    pub fn restore(&mut self, page: P, attachments: Vec<Attachment>) {
        if attachments.is_empty() {
            return;
        }
        let list = self.pages.entry(page).or_default();
        let restored = attachments.into_iter().map(|attachment| DraftAttachment {
            id: uuid::Uuid::new_v4().to_string(),
            name: attachment.name.clone(),
            size: attachment.size_bytes,
            comment: None,
            source: None,
            thumbnail: None,
            status: DraftStatus::Ready(attachment),
        });
        let later = std::mem::take(list);
        list.extend(restored);
        list.extend(later);
    }


}

/// Releases a removed draft upload on the host. Best effort: the host also sweeps unclaimed
/// uploads.
fn release(host: &Host, id: String) {
    let host = host.clone();
    let _ = std::thread::Builder::new()
        .name("tot-upload-release".into())
        .spawn(move || {
            let _ = host.discard_attachment(&id);
        });
}
