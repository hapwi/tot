//! Photos and files on a message: the composer's attach control, drop target and removable
//! draft chips, and the read-only chips a sent message shows.

use super::{Colors, chat_media::{Thumbnail, Viewer, ViewerSource}};
use crate::{
    State,
    attachments::{DraftAttachment, DraftStatus},
    transcript::{Attachment, size_label},
};
use rune::{Cursor, Easing, El, FileDialogOptions, Icon, Image, LoopSpec, TextStyle, col, el, icon, row, text};

const NAME: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(11., 400.).lh(14.);

/// Paperclip for Attach photos or files.
const ATTACH: Icon = crate::hugeicons::PAPERCLIP;
const PHOTO: Icon = crate::hugeicons::IMAGE;
const FILE: Icon = crate::hugeicons::FILE;
const REMOVE: Icon = crate::hugeicons::CANCEL;

// T3 Checker folds at 32 KiB of UTF-8, even when the text would fit inline.
const PASTED_TEXT_ATTACHMENT_BYTES: usize = 32 * 1024;

/// Whether Send may go: words or files, every file uploaded, and within the length limit.
pub(crate) fn send_ready(s: &State) -> bool {
    if s.page == crate::Page::Main && s.surfaces.composer_model_switching { return false; }
    let text = s.composed_text();
    #[cfg(not(target_os = "ios"))]
    if super::composer_dictation::recording_error(s, Some(&text)).is_some() { return false; }
    let files = s.accepts_attachments() && !s.attachments.entries(&s.page).is_empty();
    if files && !s.attachments.all_ready(&s.page) {
        return false;
    }
    (!text.is_empty() || files) && (text.len() <= crate::MAX_INLINE_MESSAGE_UNITS
        || text.encode_utf16().count() <= crate::MAX_INLINE_MESSAGE_UNITS)
}

fn paste_exceeds_inline_limit(s: &State, text: &str) -> bool {
    let editor_units = s.editor.text.encode_utf16().count() - s.editor.selected().encode_utf16().count();
    let reference_units = s.references.get(&s.page).into_iter().flatten()
        .map(|reference| reference.encode_utf16().count() + 2).sum::<usize>();
    editor_units + reference_units + text.encode_utf16().count() > crate::MAX_INLINE_MESSAGE_UNITS
}

pub(super) fn paste(s: &mut State, content: &rune::ClipboardContent, _: &mut rune::Tx) -> bool {
    if !s.can_chat { return true; }
    let page = s.page.clone();
    let text = content.text();
    let exceeds_inline = paste_exceeds_inline_limit(s, text);
    if !text.is_empty() && (text.len() >= PASTED_TEXT_ATTACHMENT_BYTES || exceeds_inline) {
        let result = if s.accepts_attachments() {
            s.attachments.add_pasted_text(page.clone(), text, &s.host, s.wake.as_ref())
        } else {
            Err("This conversation doesn’t accept attachments.".into())
        };
        match result {
            Ok(()) => {
                s.attachment_note = None;
                if let Some(image) = content.image() {
                    paste_image(s, image);
                }
                // The file lives in the strip. Keep the editor and its selection intact.
                return true;
            }
            Err(reason) if exceeds_inline => {
                s.attachment_note = Some((page, format!("Couldn’t attach pasted text. {reason}")));
                return true;
            }
            Err(_) => {}
        }
    }
    if s.accepts_attachments() && let Some(image) = content.image() {
        paste_image(s, image);
    }
    false
}

fn paste_image(s: &mut State, image: &rune::ClipboardImage) {
    let page = s.page.clone();
    s.attachment_note = s.attachments.add_png(page.clone(), "Pasted image.png", image.png(), &s.host, s.wake.as_ref())
        .map(|note| (page, note));
}

pub(super) fn paste_inline(s: &State, tx: &mut rune::Tx) {
    let page = s.page.clone();
    tx.read_clipboard(move |s: &mut State, content, tx| {
        if s.page != page || !s.can_chat || tx.focused() != Some("message") || content.text().is_empty() {
            return;
        }
        if paste_exceeds_inline_limit(s, content.text()) {
            s.attachment_note = Some((page, "Pasted text is too large to keep inline. Paste normally to attach it.".into()));
        } else {
            s.attachment_note = None;
            s.editor.paste(content.text());
        }
    });
}

/// The composer's Attach control opens the system picker for several files at once.
pub(crate) fn attach_button(s: &State, c: &Colors) -> Option<El> {
    if !s.accepts_attachments() {
        return None;
    }
    Some(
        super::composer_chrome::attach("attach-files", "Attach photos or files", c)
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

/// The composer and its inset share one drop target.
pub(crate) fn with_draft_files(s: &State, c: &Colors, width: f32, composer: El) -> El {
    let note = s
        .attachment_note
        .as_ref()
        .filter(|(page, _)| *page == s.page)
        .map(|(_, note)| note.as_str());
    #[cfg(not(target_os = "ios"))]
    let note = super::composer_dictation::recording_error(s, None).or(note);
    if !s.accepts_attachments() && note.is_none() { return composer; }
    let mut stack = col()
        .key("composer-files")
        .w(width)
        .items_center()
        .gap(6.)
        .on_drop_hover(|s: &mut State, over, tx| {
            s.file_hover = (over && s.accepts_attachments()).then(|| (s.page.clone(), tx.drag_paths().map_or(0, |p| p.len())));
        })
        .on_drop_files(|s: &mut State, paths, tx| {
            if !s.accepts_attachments() { return; }
            s.file_hover = None;
            #[cfg(not(target_os = "ios"))]
            tx.focus(super::composer_dictation::focus_key(s), false);
            #[cfg(target_os = "ios")]
            tx.focus("message", false);
            let page = s.page.clone();
            s.attach(page, paths);
        });
    if let Some(refs) = s.references.get(&s.page) && !refs.is_empty() {
        let mut chips = row().w_full().px(DRAFT_INSET).flex_wrap().gap(6.).role("list").label("Project references");
        for (index, reference) in refs.iter().enumerate() {
            let short = reference.split('`').nth(1).and_then(|p| p.rsplit('/').next()).unwrap_or(reference);
            let page = s.page.clone();
            chips = chips.child(draft_frame(format!("reference/{index}"), c).max_w((width - 2. * DRAFT_INSET).clamp(1., 280.)).h(34.).pl(10.)
                .help(reference.clone())
                .child(icon(&FILE, 14.).color(c.secondary))
                .child(text(short.to_owned()).font(NAME).color(c.text).shrink().min_w(0.).truncate())
                .child(el().size(26., 26.).center().radius(7.).key(format!("remove-reference-{index}"))
                    .label(format!("Remove reference {short}")).role("button").focusable(true)
                    .hover_fill(c.well_hover).cursor(Cursor::Pointer).child(icon(&REMOVE, 12.).color(c.secondary))
                    .on_press(move |s: &mut State| {
                        if let Some(refs) = s.references.get_mut(&page) && index < refs.len() { refs.remove(index); }
                    })));
        }
        stack = stack.child(chips);
    }
    if let Some(note) = note {
        stack = stack.child(text(note.to_owned()).font(META).color(c.waiting).key("attachment-note")
            .role("status").wrap());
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

pub(super) fn draft_strip(s: &State, c: &Colors, width: f32) -> Option<El> {
    let entries = if s.show_groups {
        s.group_chat.photos.entries(s.group_chat.room.as_ref()?)
    } else {
        if !s.accepts_attachments() { return None; }
        s.attachments.entries(&s.page)
    };
    let recipient = super::composer_commands::recipient(s).filter(|_| !s.show_groups);
    if entries.is_empty() && recipient.is_none() { return None; }
    let limit = (width - 2. * DRAFT_INSET).max(1.);
    // Fit the recipient and one caption together even in the floating chat.
    let paired = recipient.is_some() && entries.iter().any(|item| item.comment.is_some());
    let recipient_width = if paired { (limit - DRAFT_GAP - 184.).clamp(148., 176.) } else { 176. };
    let mut strip_width = (entries.len() + usize::from(recipient.is_some()) - 1) as f32 * DRAFT_GAP;
    let mut chips = row().key("draft-attachments").h(DRAFT_TILE).items_center().gap(DRAFT_GAP)
        .role("list").label("Draft attachments");
    if let Some(to) = recipient {
        let width = limit.min(recipient_width);
        let small = width < 176.;
        strip_width += width;
        chips = chips.child(draft_frame("composer-recipient".into(), c)
            .size(width, DRAFT_TILE).pl(if small { 6. } else { 8. }).gap(if small { 4. } else { 8. })
            .role("listitem").label(format!("To {}", to.name))
            .child(super::recipient_mark(s, to, if small { 22. } else { 28. }, c))
            .child(names(&to.name, if to.project { "Project bot" } else { "Persona" }.into(), c.muted, c).grow(1.))
            .child(small_button("composer-recipient-clear".into(), format!("Remove {} as recipient", to.name), c)
                .child(icon(&REMOVE, 12.).color(c.secondary))
                .on_press_tx(|s: &mut State, tx| {
                    s.composer_commands.selected = None;
                    tx.focus_when_shown("message", false);
                })));
    }
    for item in entries {
        let card_width = limit.min(if item.comment.is_some() {
            if paired && item.error().is_none() {
                (limit - recipient_width - DRAFT_GAP).clamp(176., 240.)
            } else { 240. }
        } else if item.is_image() && item.error().is_none() {
            DRAFT_TILE
        } else if item.error().is_some() {
            216.
        } else {
            176.
        });
        strip_width += card_width;
        chips = chips.child(draft_chip(s, item, c, card_width));
    }
    Some(row().w_full().px(DRAFT_INSET).pt(4.).child(
        col().key("attachment-strip").size(strip_width.min(limit), DRAFT_TILE)
            .scroll_x().scroll_edge_fade(10.).child(chips),
    ))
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

/// Draft cards sit in from the composer's edge, in line with its inner controls.
const DRAFT_INSET: f32 = 10.;
const DRAFT_TILE: f32 = 48.;
const DRAFT_GAP: f32 = 6.;

/// A draft card's recessed surface (sent cards keep [`chip_frame`]).
fn draft_frame(key: String, c: &Colors) -> El {
    row()
        .key(key)
        .min_w(0.)
        .pr(4.)
        .gap(8.)
        .items_center()
        .radius(10.)
        .continuous_corners()
        .fill(c.well)
        .border_gradient(1., c.well_top, c.well_rim)
}

fn small_button(key: String, name: String, c: &Colors) -> El {
    el().key(key)
        .size(26., 26.)
        .center()
        .radius(7.)
        .continuous_corners()
        .hover_fill(c.well_hover)
        .focus_fill(c.well_hover)
        .cursor(Cursor::Pointer)
        .role("button")
        .label(name.clone())
        .help(name)
        .focusable(true)
        .press_on_return()
}

/// One draft file: images render as compact rounded thumbnail tiles with a corner remove button
/// (matching T3 Code); other files and failed uploads keep a readable horizontal chip with Retry.
fn draft_chip(s: &State, item: &DraftAttachment, c: &Colors, width: f32) -> El {
    let (detail, color) = match &item.status {
        DraftStatus::Uploading => match size_label(item.size) {
            size if size.is_empty() => ("Uploading…".to_owned(), c.muted),
            size => (format!("Uploading… {size}"), c.muted),
        },
        DraftStatus::Ready(a) if a.mime_type == "audio/wav" && a.name.starts_with("Voice ") => {
            let seconds = a.size_bytes.saturating_sub(44).div_ceil(32_000);
            (format!("Audio · {}:{:02}", seconds / 60, seconds % 60), c.muted)
        }
        DraftStatus::Ready(a) => (size_label(a.size_bytes), c.muted),
        DraftStatus::Failed(error) => (error.clone(), c.waiting),
    };
    let state = if item.is_uploading() { "uploading" } else if item.error().is_some() { "upload failed" } else { "attached" };
    if item.comment.is_none() && item.is_image() && item.error().is_none() {
        let preview = item.local_preview().or_else(|| match &item.status {
            DraftStatus::Ready(a) => s.media.preview(a),
            _ => None,
        })
        .map(|im| el().key("draft-thumbnail").size(DRAFT_TILE, DRAFT_TILE).radius(9.).clip_rounded(9.).pixels_fit(im.pixels(), rune::SurfaceFit::Fill))
        .unwrap_or_else(|| el().size(DRAFT_TILE, DRAFT_TILE).radius(9.).continuous_corners().fill(c.pill).center().child(kind_icon(true, c)));
        let open_id = item.id.clone();
        let help = if detail.is_empty() {
            format!("Preview {}", item.name)
        } else {
            format!("Preview {} ({detail})", item.name)
        };
        let mut open = el()
            .key(format!("draft-open/{}", item.id))
            .size(DRAFT_TILE, DRAFT_TILE)
            .radius(9.)
            .continuous_corners()
            .clip_rounded(9.)
            .border_gradient(1., c.well_top, c.well_rim)
            .focus_border(c.accent)
            .cursor(Cursor::Pointer)
            .role("button")
            .focusable(true)
            .label(format!("Preview {}, {state}", item.name))
            .help(help)
            .child(preview)
            .on_press(move |s: &mut State| super::chat_media::open_draft(s, &open_id));
        if item.is_uploading() {
            open = open.child(
                row()
                    .absolute(5., DRAFT_TILE - 20.)
                    .h(16.)
                    .px(5.)
                    .items_center()
                    .radius(5.)
                    .fill(c.chrome.alpha(0.84))
                    .child(text("…").font(META).color(c.text)),
            );
        }
        let remove = remove_draft_button(item, c)
            .absolute(DRAFT_TILE - 23., 2.)
            .size(22., 22.)
            .radius(11.)
            .fill(c.chrome.alpha(0.86))
            .hover_fill(c.raised)
            .focus_fill(c.raised)
            .border(1., c.edge)
            .child(icon(&REMOVE, 10.).color(c.text));
        return el()
            .key(format!("draft-attachment/{}", item.id))
            .size(DRAFT_TILE, DRAFT_TILE)
            .role("listitem")
            .label(format!("{}, {state}", item.name))
            .child(open)
            .child(remove);
    }
    let thumb = item.local_preview().or_else(|| match &item.status {
        DraftStatus::Ready(a) => s.media.preview(a),
        _ => None,
    })
    .map(|im| el().size(32., 32.).radius(7.).clip_rounded(7.).pixels_fit(im.pixels(), rune::SurfaceFit::Fill))
    .unwrap_or_else(|| el().size(32., 32.).radius(7.).continuous_corners().fill(c.pill).center().child(kind_icon(item.is_image(), c)));
    let title = item.comment.as_deref().unwrap_or(&item.name);
    let open_id = item.id.clone();
    let open = row()
        .key(format!("draft-open/{}", item.id))
        .grow(1.).shrink()
        .min_w(0.)
        .padding(4.)
        .gap(8.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .hover_fill(c.well_hover)
        .focus_fill(c.well_hover)
        .cursor(Cursor::Pointer)
        .role("button")
        .focusable(true)
        .label(format!("Preview {}, {state}", title))
        .help(match item.error() {
            Some(error) => format!("{} — {error}", title),
            None => format!("Preview {title}"),
        })
        .child(thumb)
        .child(if let Some(comment) = &item.comment {
            if width < 224. && matches!(item.status, DraftStatus::Ready(_)) {
                text(comment.clone()).font(NAME).color(c.text).min_w(0.).shrink().wrap_anywhere().max_lines(2)
            } else {
                let subtitle = if matches!(item.status, DraftStatus::Ready(_)) { "Annotation".into() } else { detail };
                names(comment, subtitle, color, c).pr(2.)
            }
        } else {
            names(&item.name, detail, color, c).pr(2.)
        })
        .on_press(move |s: &mut State| super::chat_media::open_draft(s, &open_id));
    let mut chip = draft_frame(format!("draft-attachment/{}", item.id), c)
        .w(width)
        .pl(2.)
        .gap(2.)
        .role("listitem")
        .label(format!("{}, {state}", title))
        .child(open);
    if item.error().is_some() {
        let id = item.id.clone();
        chip = chip.child(
            row()
                .key(format!("retry-attachment/{}", item.id))
                .h(26.)
                .px(8.)
                .items_center()
                .radius(7.)
                .hover_fill(c.well_hover)
                .focus_fill(c.well_hover)
                .cursor(Cursor::Pointer)
                .role("button")
                .label(format!("Retry uploading {}", item.name))
                .focusable(true)
                .press_on_return()
                .child(text("Retry").font(NAME).color(c.action))
                .on_press(move |s: &mut State| {
                    if s.show_groups && let Some(room) = &s.group_chat.room {
                        s.group_chat.photos.retry(room, &id, &s.host, s.wake.as_ref());
                        return;
                    }
                    let page = s.page.clone();
                    s.attachments.retry(&page, &id, &s.host, s.wake.as_ref());
                }),
        );
    }
    chip.child(remove_draft_button(item, c).child(icon(&REMOVE, 12.).color(c.secondary)))
}

fn remove_draft_button(item: &DraftAttachment, c: &Colors) -> El {
    let id = item.id.clone();
    let key = format!("remove-attachment/{id}");
    small_button(key.clone(), format!("Remove {}", item.name), c)
        .focus_border(c.accent)
        .on_press_tx(move |s: &mut State, tx| {
            if s.show_groups && let Some(room) = &s.group_chat.room {
                s.group_chat.photos.remove(room, &id, &s.host);
                tx.focus("group-input", false);
                return;
            }
            let page = s.page.clone();
            s.attachments.remove(&page, &id, &s.host);
            if s.attachments.entries(&page).is_empty() {
                s.attachment_note = None;
            }
            if tx.focused() == Some(key.as_str()) {
                tx.focus("message", false);
            }
        })
}

fn fit_picture(image: &Image, bounds: (f32, f32), max_scale: f32) -> (f32, f32) {
    let [w, h] = image.size().unwrap_or([1, 1]).map(|value| value as f32);
    fit_dimensions((w, h), bounds, max_scale)
}

fn fit_dimensions((w, h): (f32, f32), bounds: (f32, f32), max_scale: f32) -> (f32, f32) {
    let scale = (bounds.0 / w).min(bounds.1 / h).min(max_scale);
    (w * scale, h * scale)
}

fn preview_picture(v: &Viewer, image: &Image, size: (f32, f32), c: &Colors) -> El {
    el().key("draft-preview-image").size(size.0, size.1)
        .radius(10.).continuous_corners().clip_rounded(10.).fill(c.well).border(1., c.edge_soft)
        .label(format!("{} preview", v.name)).role("img")
        .pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
}

fn preview_placeholder(v: &Viewer, c: &Colors) -> El {
    text(v.error.as_deref().unwrap_or("Loading preview…"))
        .font(NAME).color(c.secondary).padding(24.).wrap().role("status")
}

fn sent_preview_body(v: &Viewer, thumbnail: Option<&Image>, bounds: (f32, f32), scale: f32, c: &Colors) -> El {
    let stage = thumbnail.map_or(bounds, |image| fit_picture(image, bounds, f32::INFINITY));
    let body = if let Some(image) = v.picture.as_ref().or(thumbnail) {
        preview_picture(v, image, fit_picture(image, stage, 1. / scale), c)
    } else {
        preview_placeholder(v, c)
    };
    el().size(stage.0, stage.1).center().clip_rounded(10.).fill(c.well).child(body)
}

pub(crate) fn viewer(s: &State, c: &Colors, window: (f32, f32), scale: f32) -> Option<El> {
    let v = s.media.viewer.as_ref()?;
    let linked = v.file.is_none() && matches!(v.source, ViewerSource::Sent { .. });
    let max_w = (window.0 - 64.).clamp(1., if linked { 1440. } else { 720. });
    let max_h = (window.1 - 140.).clamp(1., if linked { 1080. } else { 640. });
    let bounds = (max_w, max_h);
    let detail = if linked { "Image preview".into() } else { size_label(v.size) };
    let header = row().w_full().h(44.).pl(14.).pr(6.).gap(10.).items_center()
        .child(kind_icon(v.image, c))
        .child(col().grow(1.).shrink().min_w(0.)
            .child(text(v.name.clone()).font(NAME).color(c.text).max_lines(1))
            .child(text(detail).font(META).color(c.muted).max_lines(1)))
        .child(small_button("draft-preview-close".into(), "Close preview".into(), c)
            .child(icon(&REMOVE, 12.).color(c.secondary))
            .on_press_tx(|s: &mut State, tx| {
                super::chat_media::close_viewer(s);
                tx.focus_when_shown("message", false);
            }));
    let body = if linked {
        v.picture.as_ref().map_or_else(|| preview_placeholder(v, c).max_w(max_w),
            |image| preview_picture(v, image, fit_picture(image, bounds, 2.), c))
    } else if v.image && matches!(v.source, ViewerSource::Sent { .. }) {
        let thumbnail = v.file.as_ref().and_then(|file| s.media.preview(file));
        sent_preview_body(v, thumbnail, bounds, scale, c)
    } else if let Some(image) = &v.picture {
        preview_picture(v, image, fit_picture(image, bounds, 2.), c)
    } else if v.image {
        preview_placeholder(v, c).max_w(max_w)
    } else {
        super::document_preview::body(s, v, v.document.as_ref()?, bounds, c)
    };
    let card = col().key("draft-preview").role("dialog").label(format!("Preview {}", v.name))
        .max_w(max_w + 24.).min_w(280f32.min(max_w)).items_center()
        .fill(c.panel).radius(14.).continuous_corners().clip_rounded(14.)
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(8., 28., c.shadow.alpha(if c.dark { 0.65 } else { 0.25 }))
        .child(header.border_sides([0., 0., 1., 0.], c.edge_soft))
        .child(el().padding(12.).child(body))
        .modal_tx(true, |s: &mut State, tx| {
            super::chat_media::close_viewer(s);
            tx.focus_when_shown("message", false);
        })
        .transition(rune::Transition::scale(0.97).combined(rune::Transition::opacity()));
    Some(el().key("draft-preview-scrim").pin(Some(0.), Some(0.), Some(0.), Some(0.)).center()
        .fill(rune::Color { r: 0., g: 0., b: 0., a: if c.dark { 0.68 } else { 0.38 } })
        .child(card))
}

fn image_shimmer(width: f32, height: f32, c: &Colors) -> El {
    let band = 72.;
    let clear = c.secondary.alpha(0.);
    el().key("image-shimmer").size(band, height).absolute(-band, 0.)
        .linear_gradient(90., [(0., clear), (0.5, c.secondary.alpha(0.14)), (1., clear)])
        .looping(LoopSpec::slide(1.8, [0., 0.], [1. + width / band, 0.]).easing(Easing::LINEAR))
}

pub(super) fn generation_status(s: &State, c: &Colors) -> Option<El> {
    if s.embedded || !s.generating_image() { return None; }
    let (width, height) = (176., 34.);
    let title = "Generating image…";
    Some(el().key("image-generation").size(width, height).clip_rounded(8.)
        .fill(c.pill).center().role("status").label(title)
        .children(s.activity.motion_allowed(s.surfaces.motion_enabled()).then(|| image_shimmer(width, height, c)))
        .child(text(title).font(NAME).color(c.text)))
}

/// A sent message's files, read-only, keyed under its own entry.
pub(crate) fn sent_files(s: &State, key: &str, files: &[Attachment], width: f32, trailing: bool, c: &Colors) -> El {
    let gap = 8.;
    let paired = width >= 264. && files.iter().filter(|file| file.is_image()).take(2).count() == 2;
    let photo_width = width.min(232.).min(if paired { (width - gap) / 2. } else { width });
    let mut chips = row()
        .key(format!("{key}/files"))
        .max_w(width)
        .gap(gap)
        .items_start()
        .flex_wrap();
    if trailing {
        chips = chips.justify_end();
    }
    chips = chips
        .role("list")
        .label("Attachments");
    for (index, file) in files.iter().enumerate() {
        let name = if file.name.is_empty() { "Attachment" } else { file.name.as_str() };
        let tile_key = format!("{key}/file/{index}");
        let tile = if let Some(visual) = file.visual().filter(|_| !trailing) {
            super::visual_card::visual_card(s, &tile_key, file, visual, width, c)
        } else if file.is_image() {
            let thumbnail = s.media.thumbnail(file);
            let dimensions = file.image_dimensions.filter(|d| d.width > 0 && d.height > 0)
                .map(|d| (d.width as f32, d.height as f32))
                .or_else(|| match &thumbnail {
                    Thumbnail::Ready(image) => image.size().map(|[w, h]| (w as f32, h as f32)),
                    _ => None,
                });
            let (width, height) = if !trailing && file.is_generated_image() {
                let available = if paired { (width - gap) / 2. } else { width };
                let bounds = (available.min(560.), 420.);
                dimensions.map_or_else(|| fit_dimensions((480., 320.), bounds, 1.),
                    |size| fit_dimensions(size, bounds, 1.))
            } else {
                dimensions.map_or((photo_width.min(160.), 100.), |size| {
                    fit_dimensions(size, (photo_width, 156.), 1.)
                })
            };
            let frame = el().size(width, height).clip_rounded(10.).center();
            let (frame, label, help) = match thumbnail {
                Thumbnail::Ready(image) => (frame.pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                    format!("Preview {name}"), format!("Preview {name}")),
                Thumbnail::Loading => (frame.fill(c.pill)
                        .children(s.activity.motion_allowed(s.surfaces.motion_enabled()).then(|| image_shimmer(width, height, c)))
                        .children((width >= 104. && height >= 24.)
                            .then(|| text("Loading image…").font(META).color(c.secondary).role("status"))),
                    format!("Loading {name}"), format!("Preview {name}")),
                Thumbnail::Failed(error) => (frame.fill(c.pill).child(if width >= 124. && height >= 52. {
                    col().gap(4.).items_center()
                        .child(text("Image unavailable").font(NAME).color(c.text))
                        .child(text("Open for details").font(META).color(c.secondary))
                } else if width >= 72. && height >= 24. {
                    text("Unavailable").font(META).color(c.secondary)
                } else {
                    kind_icon(true, c)
                }),
                    format!("{name}, image unavailable. Open for details"),
                    error.to_owned()),
                Thumbnail::Unrequested => (frame.fill(c.pill).child(kind_icon(true, c)),
                    format!("Preview {name}"), format!("Preview {name}")),
            };
            let file = file.clone();
            el().key(tile_key).size(width.max(24.), height.max(24.)).center().radius(10.)
                .focus_border(c.accent).child(frame)
                .role("button").focusable(true).cursor(Cursor::Pointer)
                .label(label).help(help)
                .on_press(move |s: &mut State| super::chat_media::open_sent(s, &file))
        } else {
            let file = file.clone();
            let kind = super::document_preview::classify(&file.name, &file.mime_type);
            let label = super::document_preview::label(&kind);
            let size = file.size_label();
            let detail = if size.is_empty() { label.into() } else { format!("{label} · {size}") };
            chip_frame(tile_key, c).h(38.).pr(10.).focus_border(c.accent).hover_fill(c.well_hover)
                .child(kind_icon(false, c))
                .child(names(name, detail, c.muted, c))
                .role("button").focusable(true).press_on_return().cursor(Cursor::Pointer)
                .label(format!("Preview {name}")).help(format!("Preview {name}"))
                .on_press(move |s: &mut State| super::chat_media::open_sent(s, &file))
        };
        chips = chips.child(tile);
    }
    chips
}

#[cfg(test)]
mod tests {
    use super::super::view;
    use crate::{Page, State, tests::{find, press, settle, state}};
    use rune::{Env, Key, KeyEvent, Runtime};
    use std::time::{Duration, Instant};

    fn wait_for_picture(rt: &mut Runtime<State>) {
        let start = Instant::now();
        while rt.state.media.viewer.as_ref().is_some_and(|v| v.image && v.picture.is_none() && v.error.is_none()) {
            assert!(start.elapsed() < Duration::from_secs(5), "preview never decoded");
            super::super::chat_media::poll(&mut rt.state);
            std::thread::sleep(Duration::from_millis(5));
        }
        rt.invalidate();
        settle(rt);
    }

    fn drawer_fixture(count: usize) -> State {
        let mut s = state("http://127.0.0.1:1", false);
        s.rail_hidden = true;
        s.history_loaded = true;
        s.next_read = f64::MAX;
        s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
            state: "running".into(), ..Default::default()
        }));
        s.attachments.restore(Page::Main, (0..count).map(|i| {
            let (name, mime) = if i % 3 == 0 {
                (format!("Screenshot {}.png", i + 1), "image/png")
            } else {
                (format!("Project notes {}.pdf", i + 1), "application/pdf")
            };
            serde_json::from_value(serde_json::json!({"id": format!("file-{i}"), "name": name,
                "mimeType": mime, "sizeBytes": 81200})).unwrap()
        }).collect());
        s
    }

    #[test]
    fn attachment_strip_stays_inside_composer_and_reveals_keyboard_focus() {
        for size in [(1040., 680.), (390., 640.)] {
            let mut rt = Runtime::new(drawer_fixture(1), view, size, Env::new(true, 1.));
            settle(&mut rt);
            let composer = find(&rt, "composer").unwrap();
            let status = find(&rt, "composer-activity-slot").unwrap();
            let input = find(&rt, "composer-input-row").unwrap();
            let single = find(&rt, "attachment-strip").unwrap();
            assert!(single[2] <= 48. && single[3] <= 48., "{size:?}: {single:?}");
            assert_eq!(status[0], composer[0]);
            assert!(status[1] + status[3] <= composer[1]);
            assert!(single[0] >= composer[0] + 8. && single[1] >= composer[1]);
            assert!(single[1] + single[3] <= input[1], "the previews are inside the composer above input");

            let files = drawer_fixture(10).attachments.take_ready(&Page::Main);
            let first = rt.state.attachments.entries(&Page::Main)[0].id.clone();
            rt.update(|s, tx| {
                s.attachments.restore(Page::Main, files);
                tx.focus("message", false);
            });
            settle(&mut rt);
            assert_eq!(find(&rt, "composer").unwrap(), composer);
            assert_eq!(find(&rt, "composer-activity-slot").unwrap(), status);
            let full = find(&rt, "attachment-strip").unwrap();
            assert!(full[2] > single[2] && full[0] + full[2] <= composer[0] + composer[2] - 8.);
            assert_eq!(full[3], single[3]);
            let nodes = rt.accessibility_tree().nodes;
            assert!(nodes.iter().any(|(_, n)| n.label() == Some("Draft attachments")));
            assert_eq!(nodes.iter().filter(|(_, n)| n.label() == Some("Attach photos or files")).count(), 1);

            let leading = format!("draft-open/{}", rt.state.attachments.entries(&Page::Main)[0].id);
            let last = format!("remove-attachment/{first}");
            let key = |key| KeyEvent { key, mods: Default::default() };
            rt.update(|_, tx| tx.focus(&leading, true));
            settle(&mut rt);
            for _ in 0..rt.state.attachments.entries(&Page::Main).len() * 2 - 1 {
                rt.key(key(Key::Tab));
                settle(&mut rt);
            }
            let remove = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(last.as_str())).unwrap();
            let strip = find(&rt, "attachment-strip").unwrap();
            assert!(remove.focused && remove.rect[0] >= strip[0] && remove.rect[0] + remove.rect[2] <= strip[0] + strip[2] + 1.,
                "{size:?}: keyboard focus follows the attachment into view");
            rt.key(key(Key::Text(" ".into())));
            settle(&mut rt);
            assert!(rt.state.attachments.entries(&Page::Main).iter().all(|item| item.id != first));
            assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("message")));
            assert_eq!(find(&rt, "composer").unwrap(), composer);

            rt.update(|s, _| { s.attachments.take_ready(&Page::Main); });
            settle(&mut rt);
            assert!(find(&rt, "attachment-strip").is_none());
            let empty = find(&rt, "composer").unwrap();
            assert_eq!(empty[0], composer[0]);
            assert_eq!(empty[1] + empty[3], composer[1] + composer[3]);
            assert_eq!(find(&rt, "composer-input-row").unwrap(), input);
            assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("message")));
        }
    }

    #[test]
    #[ignore = "writes native visual evidence to TOT_DRAWER_SNAP_DIR"]
    fn attachment_drawer_native_snapshots() {
        let dir = std::env::var("TOT_DRAWER_SNAP_DIR").unwrap();
        for (name, size, theme, count) in [
            ("wide-single", "1040x680", "dark", 1),
            ("wide-mixed", "1040x680", "light", 4),
            ("narrow-overflow", "390x640", "dark", 10),
        ] {
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS, families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Attachment drawer fixture", (1040., 680.), || unreachable!(), view)
            };
            let out = format!("{dir}/{name}.png");
            rune::App::new(spec).init(move || drawer_fixture(count))
                .args(["--snap", &out, "--size", size, "--theme", theme, "--settle"].map(String::from))
                .try_run().unwrap();
        }
    }

    #[test]
    fn sent_preview_stays_bounded_while_the_original_loads() {
        use std::{io::{BufRead, BufReader, Write}, net::TcpListener, sync::mpsc, thread};

        for (viewport, scale, warm, success, sharp_thumbnail) in [
            ((940., 1004.), 1., true, true, false),
            ((414., 480.), 2., true, true, false),
            ((414., 480.), 1., true, true, true),
            ((680., 360.), 1., false, true, false),
            ((940., 1004.), 2., true, false, false),
            ((414., 480.), 1., false, false, false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let mut s = state(&format!("http://{}", listener.local_addr().unwrap()), false);
            s.rail_hidden = true;
            s.messages = serde_json::from_value(serde_json::json!([{
                "id": "fixture", "role": "user", "text": "Photo",
                "photos": [{"id": "photo", "type": "image", "name": "Portrait.png", "mimeType": "image/png",
                    "imageDimensions":{"width":1000,"height":1250}}],
            }])).unwrap();
            let file = s.messages[0].photos[0].clone();
            let (release, wait) = mpsc::channel();
            let (requested, fetching) = mpsc::channel();
            let server = thread::spawn(move || {
                let photo = rune::FramePixels {
                    width: 1000, height: 1250, scale: 1.,
                    rgba: [52, 140, 205, 255].repeat(1_250_000).into(),
                }.to_png().unwrap();
                for thumbnail in [true, false].into_iter().filter(|thumbnail| !thumbnail || warm) {
                    let (mut socket, _) = listener.accept().unwrap();
                    let mut reader = BufReader::new(&socket);
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    assert!(line.starts_with("GET /api/photo?"), "{line}");
                    while line != "\r\n" {
                        line.clear();
                        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                    }
                    if !thumbnail {
                        requested.send(()).unwrap();
                        wait.recv_timeout(Duration::from_secs(5)).unwrap();
                    }
                    let (status, body): (&str, &[u8]) = if thumbnail || success {
                        ("200 OK", &photo)
                    } else {
                        ("503 Unavailable", b"")
                    };
                    write!(socket, "HTTP/1.1 {status}\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
                    socket.write_all(body).unwrap();
                }
            });
            let mut rt = Runtime::new(s, view, viewport, Env::new(true, scale));
            let poll = |rt: &mut Runtime<State>| {
                let start = Instant::now();
                while !super::super::chat_media::poll(&mut rt.state) {
                    assert!(start.elapsed() < Duration::from_secs(5), "photo request never resolved");
                    thread::sleep(Duration::from_millis(5));
                }
                rt.invalidate();
                settle(rt);
            };
            settle(&mut rt);
            let slot = find(&rt, "entry/fixture/file/0").unwrap();
            assert!((slot[2] / slot[3] - 0.8).abs() < 0.01);
            if warm {
                assert!(super::super::chat_media::load_visible(&mut rt.state));
                poll(&mut rt);
                assert_eq!(rt.state.media.preview(&file).unwrap().size(), Some([282, 352]));
                assert_eq!(find(&rt, "entry/fixture/file/0").unwrap(), slot);
            } else {
                settle(&mut rt);
            }
            press(&mut rt, "entry/fixture/file/0");
            fetching.recv_timeout(Duration::from_secs(5)).unwrap();
            settle(&mut rt);
            let opening = find(&rt, "draft-preview").unwrap();
            let opening_photo = find(&rt, "draft-preview-image");
            release.send(()).unwrap();
            poll(&mut rt);
            server.join().unwrap();

            let finished = find(&rt, "draft-preview").unwrap();
            let finished_photo = find(&rt, "draft-preview-image");
            assert_eq!(opening, finished, "photo completion moved the dialog at {viewport:?} ({opening_photo:?} to {finished_photo:?})");
            let [x, y, w, h] = finished;
            assert!(x >= 20. && x + w <= viewport.0 - 20. && y >= 36. && y + h <= viewport.1 - 36.);
            assert!(w <= 744. && h <= 708.);
            if warm {
                let [_, _, w, h] = opening_photo.expect("a cached thumbnail appears immediately");
                assert!(w * scale <= 282. && h * scale <= 352.);
                if sharp_thumbnail { assert!((h - 340.).abs() < 1.); }
            } else {
                assert!(opening_photo.is_none(), "show loading without a cached thumbnail");
            }
            if success {
                assert_eq!(rt.state.media.viewer.as_ref().unwrap().picture.as_ref().unwrap().size(), Some([1000, 1250]));
                let [_, _, w, h] = finished_photo.unwrap();
                assert!((w / h - 0.8).abs() < 0.01);
            } else if warm {
                let [_, _, w, h] = finished_photo.unwrap();
                assert!(w * scale <= 282. && h * scale <= 352., "fallback must not upscale");
            } else {
                assert!(finished_photo.is_none());
                assert!(rt.state.media.viewer.as_ref().unwrap().error.is_some());
            }
        }
    }

    #[test]
    fn attachment_preview_is_modal_above_desktop_chrome() {
        let mut s = state("http://127.0.0.1:1", false);
        let host = s.host.clone();
        let png = include_bytes!("../provider-antigravity.png").to_vec();
        assert!(s.attachments.add_png(Page::Main, "Pasted image.png", png, &host, None).is_none());
        let draft = format!("draft-open/{}", s.attachments.entries(&Page::Main)[0].id);
        let mut rt = Runtime::new(s, view, (1124., 690.), Env::new(true, 1.));
        rt.on_key = Some(crate::on_key);
        rt.set_titlebar_inset(76.);
        let key = |key| KeyEvent { key, mods: Default::default() };
        let chord = |c| KeyEvent { key: Key::Command(c), mods: rune::Mods { cmd: true, ..Default::default() } };

        for (width, height, rail_hidden) in [(1124., 690., false), (960., 620., true)] {
            rt.state.rail_hidden = rail_hidden;
            rt.set_viewport((width, height), 1.);
            rt.invalidate();
            settle(&mut rt);
            press(&mut rt, &draft);
            wait_for_picture(&mut rt);

            let elements = rt.elements();
            let at = |key| elements.iter().position(|e| e.key.as_deref() == Some(key) && !e.exiting).unwrap();
            for key in ["chrome-band", "sidebar-toggle", "work-area-chrome-lane"] {
                assert!(at("draft-preview-scrim") > at(key), "the preview paints under {key}");
            }
            let tree = rt.accessibility_tree();
            assert!(tree.nodes.iter().any(|(_, n)| n.label() == Some("Preview Pasted image.png") && n.is_modal()));
            assert!(!tree.nodes.iter().any(|(_, n)| matches!(n.label(), Some("Hide sidebar" | "Show sidebar"))));
            for _ in 0..2 {
                rt.key(key(Key::Tab));
                rt.frame(0.);
                assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("draft-preview-close")));
            }

            for c in ['b', 'k', 'e', ','] {
                rt.key(chord(c));
                rt.frame(0.);
                assert_eq!(rt.state.rail_hidden, rail_hidden, "the sidebar changed behind the preview");
                assert!(!rt.state.work_area && rt.state.surfaces.active().is_none());
            }
            press(&mut rt, "sidebar-toggle");
            settle(&mut rt);
            assert!(rt.state.media.viewer.is_none(), "a click outside dismisses the preview");
            assert_eq!(rt.state.rail_hidden, rail_hidden, "dismissal must not toggle the sidebar");

            press(&mut rt, &draft);
            wait_for_picture(&mut rt);
            rt.key(key(Key::Escape));
            settle(&mut rt);
            assert!(rt.state.media.viewer.is_none());
            assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("message")));
            press(&mut rt, "sidebar-toggle");
            assert_ne!(rt.state.rail_hidden, rail_hidden, "the sidebar toggle works after dismissal");
        }
    }

    #[test]
    fn draft_images_open_larger_before_send_and_close_without_losing_the_draft() {
        // An unreachable host: the paste never uploads, so the preview reads the local bytes.
        let mut s = state("http://127.0.0.1:1", false);
        s.next_read = f64::MAX;
        let host = s.host.clone();
        let png = include_bytes!("../provider-antigravity.png").to_vec();
        assert!(s.attachments.add_png(Page::Main, "Pasted image.png", png, &host, None).is_none());
        let notes = std::env::temp_dir().join(format!("tot-draft-preview-{}.txt", std::process::id()));
        std::fs::write(&notes, "notes").unwrap();
        assert!(s.attachments.add(Page::Main, &[notes.clone()], &host, None).is_none());
        let ids: Vec<String> = s.attachments.entries(&Page::Main).iter().map(|i| i.id.clone()).collect();
        let (image, file) = (ids[0].clone(), ids[1].clone());
        let mut rt = Runtime::new(s, view, (900., 640.), Env::new(true, 1.));
        settle(&mut rt);

        // Cards sit inside the composer's edge, and wrap within its width.
        let composer = find(&rt, "composer").unwrap();
        for id in &ids {
            let card = find(&rt, &format!("draft-attachment/{id}")).unwrap();
            assert!(card[0] >= composer[0] + 8., "draft card is inset from the composer edge");
            assert!(card[0] + card[2] <= composer[0] + composer[2] - 8.);
        }

        // Pointer: the thumbnail opens a window-sized preview; Escape closes it.
        press(&mut rt, &format!("draft-open/{image}"));
        wait_for_picture(&mut rt);
        let shown = find(&rt, "draft-preview-image").expect("the pasted image shows larger");
        assert!(shown[2] <= 900. - 64. && shown[3] <= 640. - 140.);
        assert!(find(&rt, &format!("remove-attachment/{image}")).is_some());
        rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
        settle(&mut rt);
        assert!(rt.state.media.viewer.is_none());
        assert_eq!(rt.state.attachments.entries(&Page::Main).len(), 2, "closing keeps the draft");

        // Keyboard: focus the card's preview button and press Space; the close button closes.
        let key = format!("draft-open/{image}");
        rt.update(move |_, tx| tx.focus(&key, true));
        rt.frame(0.);
        rt.key(KeyEvent { key: Key::Text(" ".into()), mods: Default::default() });
        rt.frame(0.);
        assert!(rt.state.media.viewer.is_some(), "Space on the card opens its preview");
        wait_for_picture(&mut rt);
        assert!(find(&rt, "draft-preview-image").is_some());
        press(&mut rt, "draft-preview-close");
        settle(&mut rt);
        assert!(rt.state.media.viewer.is_none());

        // Other files say plainly that there is no preview.
        press(&mut rt, &format!("draft-open/{file}"));
        settle(&mut rt);
        let viewer = rt.state.media.viewer.as_ref().expect("file summary opens");
        assert!(!viewer.image && viewer.picture.is_none());
        assert!(find(&rt, "draft-preview-image").is_none());
        rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
        settle(&mut rt);

        // Remove stays its own action.
        press(&mut rt, &format!("remove-attachment/{image}"));
        settle(&mut rt);
        assert_eq!(rt.state.attachments.entries(&Page::Main).len(), 1);
        assert!(rt.state.media.viewer.is_none());
        let _ = std::fs::remove_file(notes);
    }
}
