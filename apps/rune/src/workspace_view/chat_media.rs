//! Bounded inline photo previews and user-directed downloads of chat attachments.
use crate::{attachments::DraftStatus, transcript::Attachment, Page, State};
use rune::{FileDialogOptions, Image, ImageCache, Latest, Tx};
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
pub(crate) struct Media {
    pub previews: HashMap<String, Option<Image>>,
    thumbnail: Latest<(String, Option<Image>)>,
    download: Latest<(Page, Result<(), String>)>,
}

pub(crate) fn poll(s: &mut State) -> bool {
    let mut changed = false;
    if let Some((page,result)) = s.media.download.take() {
        s.attachment_note = result.err().map(|error| (page,error));
        changed = true;
    }
    if let Some((id,thumbnail)) = s.media.thumbnail.take() {
        s.media.previews.insert(id,thumbnail);
        changed = true;
    }
    changed
}

/// Called after conversation history or attachments change. One background read at a time.
pub(crate) fn load_visible(s: &mut State) {
    if s.media.thumbnail.is_pending() { return; }
    let drafts = s.attachments.entries(&s.page).iter().filter_map(|item| {
        if let DraftStatus::Ready(a) = &item.status { Some(a) } else { None }
    });
    let outgoing = s.outbox.entries(&s.page).iter().rev().flat_map(|entry| &entry.attachments);
    let history = s.older_messages.iter().chain(&s.messages).rev().flat_map(|m| &m.photos);
    let recent: Vec<_> = drafts.chain(outgoing).chain(history).filter(|a| a.is_image()).take(24).collect();
    s.media.previews.retain(|id,_| recent.iter().any(|a| &a.id == id));
    let Some(item) = recent.into_iter().find(|a| !s.media.previews.contains_key(&a.id)).cloned()
        else { return };
    let host = s.host.clone();
    if let Some(wake) = &s.wake { s.media.thumbnail.set_waker(wake.clone()); }
    s.media.thumbnail.request((), move |_| {
        let image = host.attachment_bytes(&item).ok().and_then(|bytes| {
            let cache = ImageCache::new(Arc::new(|| {}));
            let image = cache.load_mime(bytes,&item.mime_type,256.,2.);
            image.wait().ok()?;
            Some(image)
        });
        (item.id, image)
    });
}

pub(super) fn save(s: &mut State, file: &Attachment, tx: &mut Tx) {
    if s.media.download.is_pending() { return; }
    let file = file.clone();
    let page = s.page.clone();
    let name = std::path::Path::new(&file.name).file_name()
        .and_then(|s| s.to_str()).filter(|s| !s.is_empty()).unwrap_or("Attachment").to_owned();
    tx.save_file(FileDialogOptions { title: "Save attachment".into(),file_name:Some(name),..Default::default() },
        move |s:&mut State, result, _| {
            let path = match result {
                Ok(Some(path)) => path,
                Ok(None) => return,
                Err(err) => { s.attachment_note = Some((page,err.to_string())); return; }
            };
            let host = s.host.clone();
            if let Some(wake) = &s.wake { s.media.download.set_waker(wake.clone()); }
            s.media.download.request((), move |_| {
                let outcome = host.attachment_bytes(&file).and_then(|bytes| {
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
