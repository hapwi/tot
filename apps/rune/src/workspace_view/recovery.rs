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
            let copy = host.attachment_bytes(&file)
                .and_then(|bytes| host.upload_attachment_bytes(&file.name, &file.mime_type, bytes));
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
}
