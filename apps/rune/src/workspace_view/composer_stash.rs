//! Shared saved prompts. Only consume an entry after restoring its complete draft.
use super::{Colors, label, META, NAV_ITEM, well};
use crate::{Page, State, attachments::DraftStatus, host::{Host, stash::Prompt}, transcript::Attachment};
use rune::{Cursor, El, Latest, ScrollSpec, TextEdit, col, row};
use std::sync::Arc;

type Read = Result<Vec<Prompt>, String>;

enum Operation {
    Saved(Page, String, Vec<String>),
    Restored(Page, String, String, Vec<Attachment>),
    Removed,
}

#[derive(Default)]
pub(crate) struct Stash {
    pub open: bool,
    entries: Vec<Arc<Prompt>>,
    note: Option<String>,
    read: Latest<Read>,
    write: Latest<Result<Operation, String>>,
}

impl Stash {
    fn refresh(&mut self, host: Host, wake: Option<&rune::Waker>) {
        if let Some(wake) = wake {
            self.read.set_waker(wake.clone());
            self.write.set_waker(wake.clone());
        }
        self.read.request((), move |_| host.saved_prompts());
    }
}

pub(crate) fn toggle(s: &mut State) {
    s.stash.open = !s.stash.open;
    if s.stash.open {
        s.surfaces.close_composer_model_picker();
        s.stash.note = None;
        s.stash.refresh(s.host.clone(), s.wake.as_ref());
    }
}

pub(crate) fn save(s: &mut State) {
    if s.embedded || !s.can_chat || s.stash.write.is_pending() { return; }
    let page = s.page.clone();
    let prompt = s.editor.text.clone();
    let items = s.attachments.entries(&page);
    if prompt.trim().is_empty() && items.is_empty() { return; }
    let files: Option<Vec<_>> = items.iter().map(|i| match &i.status {
        DraftStatus::Ready(f) => Some(f.clone()),
        _ => None,
    }).collect();
    let ids = items.iter().map(|i| i.id.clone()).collect();
    if !s.stash.open { toggle(s); }
    let Some(files) = files else {
        s.stash.note = Some("Finish attaching the files before saving this draft.".into());
        return;
    };
    let host = s.host.clone();
    let id = uuid::Uuid::new_v4().to_string();
    s.stash.note = None;
    s.stash.write.request((), move |_| {
        host.save_prompt(&id, &prompt, &files)?;
        Ok(Operation::Saved(page, prompt, ids))
    });
}

fn restore(s: &mut State, entry: Arc<Prompt>) {
    if s.stash.write.is_pending() { return; }
    if !s.editor.text.is_empty() || !s.attachments.entries(&s.page).is_empty() {
        s.stash.note = Some("Save or clear your current draft first.".into());
        return;
    }
    if entry.incomplete() || (entry.file_count() > 0 && !s.accepts_attachments()) {
        s.stash.note = Some("This conversation can’t restore all the context in that prompt.".into());
        return;
    }
    let page = s.page.clone();
    let host = s.host.clone();
    s.stash.note = None;
    s.stash.write.request((), move |_| {
        let files = host.restore_prompt_files(&entry)?;
        Ok(Operation::Restored(page, entry.id.clone(), entry.prompt.clone(), files))
    });
}

fn remove(s: &mut State, id: String) {
    if s.stash.write.is_pending() { return; }
    let host = s.host.clone();
    s.stash.write.request((), move |_| {
        host.forget_saved_prompt(&id)?;
        Ok(Operation::Removed)
    });
}

pub(crate) fn poll(s: &mut State) -> bool {
    let mut changed = false;
    if let Some(read) = s.stash.read.take() {
        match read {
            Ok(entries) => s.stash.entries = entries.into_iter().map(Arc::new).collect(),
            Err(err) => s.stash.note = Some(err),
        }
        changed = true;
    }
    let Some(result) = s.stash.write.take() else { return changed };
    match result {
        Err(error) => { s.stash.note = Some(error); return true; }
        Ok(Operation::Saved(page, text, ids)) => {
            let same_files = s.attachments.entries(&page).iter().map(|f| &f.id).eq(ids.iter());
            let same_text = if s.page == page { s.editor.text == text } else { s.drafts.get(&page).map(String::as_str).unwrap_or("") == text };
            if same_files && same_text {
                if page == s.page { s.editor = TextEdit::new(""); }
                s.drafts.remove(&page);
                for id in ids { s.attachments.remove(&page, &id, &s.host); }
            }
            s.stash.note = Some("Draft saved.".into());
        }
        Ok(Operation::Restored(page, id, text, files)) => {
            let empty = if s.page == page { s.editor.text.is_empty() } else { s.drafts.get(&page).is_none_or(String::is_empty) };
            if !empty || !s.attachments.entries(&page).is_empty() {
                let host = s.host.clone();
                std::thread::spawn(move || { for f in files { let _ = host.discard_attachment(&f.id); } });
                s.stash.note = Some("Your draft changed. The prompt is still saved.".into());
                return true;
            }
            if page == s.page { s.editor = TextEdit::new(&text); }
            s.drafts.insert(page.clone(), text);
            s.attachments.restore(page, files);
            remove(s, id);
            s.stash.open = false;
            return true;
        }
        Ok(Operation::Removed) => {}
    }
    s.stash.refresh(s.host.clone(), s.wake.as_ref());
    true
}

fn button(key: &str, name: &str, c: &Colors) -> El {
    row().key(key).label(name).help(name).role("button").focusable(true)
        .cursor(Cursor::Pointer).min_h(26.).px(8.).items_center().radius(7.)
        .hover_fill(c.hover).focus_fill(c.hover)
}

pub(super) fn chip(c: &Colors) -> El {
    button("composer-stash", "Saved prompts", c)
        .help(if cfg!(target_os = "macos") { "Saved prompts · ⌘S to save draft" } else { "Saved prompts · Ctrl+S to save draft" })
        .child(rune::icon(&crate::icons::ARCHIVE, 15.).color(c.secondary)).on_press(toggle)
}

pub(super) fn panel(s: &State, c: &Colors) -> El {
    let busy = s.stash.write.is_pending();
    let mut list = col().w_full().shrink().min_h(0.).scroll(ScrollSpec {stick_bottom:false});
    for entry in &s.stash.entries {
        let id = entry.id.clone();
        let prompt = Arc::clone(entry);
        let count = entry.file_count();
        let name = if entry.prompt.trim().is_empty() { format!("{count} attachments") }
            else { entry.prompt.split_whitespace().collect::<Vec<_>>().join(" ") };
        list = list.child(row().w_full().items_center()
            .child(button(&format!("stash-restore/{id}"), &name, c).grow(1.).shrink().min_w(0.).disabled(busy)
                .child(label(&name,NAV_ITEM,c.text).shrink().min_w(0.).max_lines(1))
                .on_press(move |s| restore(s, Arc::clone(&prompt))))
            .child(button(&format!("stash-remove/{id}"), "Delete saved prompt", c).disabled(busy)
                .child(rune::icon(&crate::icons::CLEAR, 11.).color(c.muted))
                .on_press(move |s| remove(s, id.clone()))));
    }
    if s.stash.entries.is_empty() && s.stash.note.is_none() {
        list = list.child(label(if s.stash.read.is_pending() { "Loading saved prompts…" }
            else { "No saved prompts" }, META,c.secondary).padding(8.));
    }
    let mut panel = col().key("saved-prompts").w_full().max_h(225.).padding(6.).gap(4.)
        .child(row().w_full().items_center()
            .child(label("Saved prompts",NAV_ITEM,c.text).px(8.).grow(1.))
            .child(button("stash-save","Save draft",c).disabled(busy || (s.editor.text.trim().is_empty() && s.attachments.entries(&s.page).is_empty()))
                .child(label("Save draft",META,c.text)).on_press(save)))
        .child(list);
    if let Some(note) = &s.stash.note { panel = panel.child(label(note,META,c.secondary).wrap().px(8.)); }
    well(panel,c,10.)
}
