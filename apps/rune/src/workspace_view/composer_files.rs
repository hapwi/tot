//! Photos and files on a message: the composer's attach control, drop target and removable
//! draft chips, and the read-only chips a sent message shows.

use super::Colors;
use crate::{
    State,
    attachments::{DraftAttachment, DraftStatus},
    transcript::{Attachment, size_label},
};
use rune::{Cursor, El, FileDialogOptions, Icon, TextStyle, col, el, icon, row, text};

const NAME: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(11., 400.).lh(14.);

/// Paperclip for Attach photos or files.
const ATTACH: Icon = Icon {
    name: "attach",
    view: 16.0,
    body: r#"<path d="M13 7.4L7.9 12.5C6.6 13.8 4.5 13.8 3.3 12.5C2 11.2 2 9.2 3.3 7.9L8.6 2.6C9.5 1.7 10.9 1.7 11.8 2.6C12.7 3.5 12.7 4.9 11.8 5.8L6.7 10.9C6.2 11.4 5.5 11.4 5 10.9C4.5 10.4 4.5 9.7 5 9.2L9.6 4.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
const PHOTO: Icon = Icon {
    name: "attachment-photo",
    view: 16.0,
    body: r#"<rect x="2.2" y="3" width="11.6" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/>
<circle cx="6" cy="6.6" r="1.2" fill="currentColor"/>
<path d="M2.8 11.6L6.4 8.6L8.6 10.4L10.6 8.8L13.2 11" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>"#,
};
const FILE: Icon = Icon {
    name: "attachment-file",
    view: 16.0,
    body: r#"<path d="M4 2.2H9.2L12.4 5.4V13.8H4Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
<path d="M9 2.4V5.6H12.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>"#,
};
const REMOVE: Icon = Icon {
    name: "attachment-remove",
    view: 16.0,
    body: r#"<path d="M5 5L11 11M11 5L5 11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Whether Send may go: words or files, every file uploaded, and within the length limit.
pub(crate) fn send_ready(s: &State) -> bool {
    let text = s.composed_text();
    let files = s.accepts_attachments() && !s.attachments.entries(&s.page).is_empty();
    if files && !s.attachments.all_ready(&s.page) {
        return false;
    }
    (!text.is_empty() || files) && text.chars().count() <= 20000
}

/// Stage the image separately and let Rune insert the plain text with native caret and undo.
pub(crate) fn paste_image(s: &mut State, content: &rune::ClipboardContent, _: &mut rune::Tx) -> bool {
    if s.accepts_attachments() && let Some(image) = content.image() {
        let page = s.page.clone();
        s.attachment_note = s.attachments.add_png(page.clone(), "Pasted image.png", image.png().to_vec(), &s.host, s.wake.as_ref())
            .map(|note| (page, note));
    }
    false
}

/// The composer's Attach control opens the system picker for several files at once.
pub(crate) fn attach_button(s: &State, c: &Colors) -> Option<El> {
    if !s.accepts_attachments() {
        return None;
    }
    Some(
        el().size(36., 44.)
            .key("attach-files")
            .center()
            .radius(10.)
            .continuous_corners()
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .role("button")
            .label("Attach photos or files")
            .help("Attach photos or files")
            .focusable(true)
            .child(icon(&ATTACH, 16.).color(c.secondary))
            .on_press_tx(|s: &mut State, tx| {
                // Files land on the conversation the picker opened from, even if the user
                // moves elsewhere while it is open.
                let page = s.page.clone();
                let options = FileDialogOptions {
                    title: "Attach photos or files".into(),
                    ..Default::default()
                };
                tx.open_files(options, move |s: &mut State, result, _| match result {
                    Ok(Some(paths)) => s.attach(page, &paths),
                    Ok(None) => {}
                    Err(error) => s.attachment_note = Some((page, error.to_string())),
                });
            }),
    )
}

/// The composer with its draft files above it, taking files dropped onto either.
pub(crate) fn with_draft_files(s: &State, c: &Colors, width: f32, composer: El) -> El {
    if !s.accepts_attachments() {
        return composer;
    }
    let entries = s.attachments.entries(&s.page);
    let note = s
        .attachment_note
        .as_ref()
        .filter(|(page, _)| *page == s.page)
        .map(|(_, note)| note.as_str());
    let mut stack = col()
        .key("composer-files")
        .w(width)
        .gap(6.)
        .on_drop_hover(|s: &mut State, over, tx| {
            s.file_hover = over.then(|| (s.page.clone(), tx.drag_paths().map_or(0, |p| p.len())));
        })
        .on_drop_files(|s: &mut State, paths, tx| {
            s.file_hover = None;
            tx.focus("message", false);
            let page = s.page.clone();
            s.attach(page, paths);
        });
    if let Some(refs) = s.references.get(&s.page) && !refs.is_empty() {
        let mut chips = row().w_full().flex_wrap().gap(6.).role("list").label("Project references");
        for (index, reference) in refs.iter().enumerate() {
            let short = reference.split('`').nth(1).and_then(|p| p.rsplit('/').next()).unwrap_or(reference);
            let page = s.page.clone();
            chips = chips.child(row().max_w(width.min(280.)).min_w(0.).items_center().px(8.).h(30.).gap(6.)
                .radius(7.).fill(c.well).border(1., c.edge).help(reference.clone())
                .child(icon(&FILE, 14.).color(c.secondary))
                .child(text(short.to_owned()).font(NAME).color(c.text).shrink().min_w(0.).truncate())
                .child(el().size(22., 24.).center().key(format!("remove-reference-{index}"))
                    .label(format!("Remove reference {short}")).role("button").focusable(true)
                    .hover_fill(c.hover).cursor(Cursor::Pointer).child(icon(&REMOVE, 12.).color(c.secondary))
                    .on_press(move |s: &mut State| {
                        if let Some(refs) = s.references.get_mut(&page) && index < refs.len() { refs.remove(index); }
                    })));
        }
        stack = stack.child(chips);
    }
    if !entries.is_empty() {
        let mut chips = row()
            .key("draft-attachments")
            .w(width)
            .gap(6.)
            .flex_wrap()
            .role("list")
            .label("Draft attachments");
        for item in entries {
            chips = chips.child(draft_chip(s, item, c));
        }
        stack = stack.child(chips);
    }
    if let Some(note) = note {
        stack = stack.child(
            text(note.to_owned())
                .font(META)
                .color(c.waiting)
                .key("attachment-note")
                .wrap(),
        );
    }
    stack = stack.child(composer);
    if let Some((page, count)) = &s.file_hover && page == &s.page {
        let hint = match count {
            0 => "Drop photos or files here".to_owned(),
            1 => "Drop to attach file".to_owned(),
            n => format!("Drop to attach {n} files"),
        };
        stack = stack.child(row().key("composer-file-drop-hint").absolute(0., 0.)
            .w_full().h_full().center().gap(8.).radius(16.).continuous_corners()
            .fill(c.raised).border(1.5, c.accent).role("status").label(hint.clone())
            .child(icon(&ATTACH, 18.).color(c.accent))
            .child(text(hint).font(NAME).color(c.text)));
    }
    stack
}

fn kind_icon(image: bool, c: &Colors) -> El {
    icon(if image { &PHOTO } else { &FILE }, 14.).color(c.secondary)
}

fn chip_frame(key: String, c: &Colors) -> El {
    row()
        .key(key)
        .h(32.)
        .max_w(260.)
        .pl(8.)
        .pr(4.)
        .gap(6.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .fill(c.raised)
        .border_gradient(1., c.edge_top, c.edge)
}

fn names(name: &str, detail: String, detail_color: rune::Color, c: &Colors) -> El {
    col()
        .shrink()
        .min_w(0.)
        .child(text(name.to_owned()).font(NAME).color(c.text).max_lines(1))
        .child(text(detail).font(META).color(detail_color).max_lines(1))
}

/// One draft file: its name, upload state, Retry after a failed upload, and Remove.
fn draft_chip(s: &State, item: &DraftAttachment, c: &Colors) -> El {
    let (detail, color) = match &item.status {
        DraftStatus::Uploading => match size_label(item.size) {
            size if size.is_empty() => ("Uploading…".to_owned(), c.muted),
            size => (format!("Uploading… {size}"), c.muted),
        },
        DraftStatus::Ready(a) => (size_label(a.size_bytes), c.muted),
        DraftStatus::Failed(error) => (error.clone(), c.waiting),
    };
    let mut chip = chip_frame(format!("draft-attachment/{}", item.id), c)
        .role("listitem")
        .label(format!("{}, {}", item.name, if item.is_uploading() { "uploading" } else if item.error().is_some() { "upload failed" } else { "attached" }))
        .help(match item.error() {
            Some(error) => format!("{} — {error}", item.name),
            None => item.name.clone(),
        })
        .child(match &item.status {
            DraftStatus::Ready(a) => s.media.previews.get(&a.id).and_then(Option::as_ref)
                .map(|im| el().size(25.,25.).clip_rounded(4.).pixels_fit(im.pixels(),rune::SurfaceFit::Fill))
                .unwrap_or_else(|| kind_icon(item.is_image(), c)),
            _ => kind_icon(item.is_image(), c),
        })
        .child(names(&item.name, detail, color, c));
    if item.error().is_some() {
        let id = item.id.clone();
        chip = chip.child(
            row()
                .key(format!("retry-attachment/{}", item.id))
                .h(24.)
                .px(6.)
                .items_center()
                .radius(6.)
                .hover_fill(c.hover)
                .cursor(Cursor::Pointer)
                .role("button")
                .label(format!("Retry uploading {}", item.name))
                .focusable(true)
                .child(text("Retry").font(NAME).color(c.action))
                .on_press(move |s: &mut State| {
                    let page = s.page.clone();
                    s.attachments.retry(&page, &id, &s.host, s.wake.as_ref());
                }),
        );
    }
    let id = item.id.clone();
    chip.child(
        el().size(24., 24.)
            .key(format!("remove-attachment/{}", item.id))
            .center()
            .radius(6.)
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .role("button")
            .label(format!("Remove {}", item.name))
            .focusable(true)
            .child(icon(&REMOVE, 12.).color(c.secondary))
            .on_press(move |s: &mut State| {
                let page = s.page.clone();
                s.attachments.remove(&page, &id, &s.host);
                if s.attachments.entries(&page).is_empty() {
                    s.attachment_note = None;
                }
            }),
    )
}

/// A sent message's files, read-only, keyed under its own entry.
pub(crate) fn sent_files(s: &State, key: &str, files: &[Attachment], width: f32, trailing: bool, c: &Colors) -> El {
    let mut chips = row()
        .key(format!("{key}/files"))
        .max_w(width)
        .gap(6.)
        .flex_wrap();
    if trailing {
        chips = chips.justify_end();
    }
    chips = chips
        .role("list")
        .label("Attachments");
    for (index, file) in files.iter().enumerate() {
        let name = if file.name.is_empty() { "Attachment" } else { file.name.as_str() };
        let mut tile = if let Some(image) = s.media.previews.get(&file.id).and_then(Option::as_ref) {
            let [w,h] = image.size().unwrap_or([1,1]);
            let scale = (width.min(256.) / w.max(1) as f32).min(160. / h.max(1) as f32).min(1.);
            el().size((w as f32 * scale).max(1.),(h as f32 * scale).max(1.)).clip_rounded(10.)
                .pixels_fit(image.pixels(),rune::SurfaceFit::Fit)
        } else {
            chip_frame(format!("{key}/file/{index}"), c).pr(10.)
                .child(kind_icon(file.is_image(), c))
                .child(names(name,file.size_label(),c.muted,c))
        };
        let file = file.clone();
        tile = tile.key(format!("{key}/file/{index}")).role("button").focusable(true)
            .cursor(Cursor::Pointer).label(format!("Save {name}")).help(format!("Save {name}"))
            .on_press_tx(move |s: &mut State, tx| super::chat_media::save(s,&file,tx));
        chips = chips.child(tile);
    }
    chips
}
