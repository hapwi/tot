//! Shared saved prompts. Only consume an entry after restoring its complete draft.
use super::{Colors, label, META, NAV_ITEM};
use crate::{Page, State, attachments::DraftStatus, host::{Host, stash::{Prompt, Refresh}}, transcript::Attachment};
use rune::{Cursor, El, Latest, ScrollSpec, TextEdit, col, row};
use std::sync::Arc;

type Read = Result<Refresh, String>;

enum Operation {
    Saved(Page, String, Vec<String>),
    Restored(Page, String, String, Vec<Attachment>),
    Removed,
}

#[derive(Default)]
pub(crate) struct Stash {
    pub open: bool,
    identity: String,
    revision: Option<u64>,
    confirmed: bool,
    entries: Vec<Arc<Prompt>>,
    note: Option<String>,
    read: Latest<Read>,
    write: Latest<Result<Operation, String>>,
}

impl Stash {
    fn ready(&self, host: &Host) -> bool {
        self.confirmed && self.identity == host.cache_identity && !self.write.is_pending()
    }

    fn bind(&mut self, host: &Host) {
        if self.identity != host.cache_identity {
            *self = Self {
                open: self.open,
                identity: host.cache_identity.clone(),
                ..Self::default()
            };
        }
    }

    fn refresh(&mut self, host: Host, wake: Option<&rune::Waker>) {
        self.bind(&host);
        if let Some(wake) = wake {
            self.read.set_waker(wake.clone());
            self.write.set_waker(wake.clone());
        }
        // Latest discards superseded replies, including reads started before a write.
        self.confirmed = false;
        self.read.request(self.revision, move |known| host.saved_prompts(known));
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
    if !s.can_chat || s.stash.write.is_pending() { return; }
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
    let saved = s.attachments.with_comments(&page, prompt.as_str().into()).into_owned();
    s.stash.write.request((), move |_| {
        host.save_prompt(&id, &saved, &files)?;
        Ok(Operation::Saved(page, prompt, ids))
    });
}

fn restore(s: &mut State, entry: Arc<Prompt>) {
    if !s.stash.ready(&s.host) { return; }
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
    if !s.stash.identity.is_empty() && s.stash.identity != s.host.cache_identity {
        s.stash.bind(&s.host);
        if s.stash.open { s.stash.refresh(s.host.clone(), s.wake.as_ref()); }
        return true;
    }
    if let Some(read) = s.stash.read.take() {
        s.stash.confirmed = read.is_ok();
        match read {
            Ok(Refresh::Snapshot { revision, entries }) => {
                s.stash.entries = entries.into_iter().map(Arc::new).collect();
                s.stash.revision = revision;
            }
            Ok(Refresh::Unchanged) => {}
            Err(err) => s.stash.note = Some(err),
        }
        changed = true;
    }
    let Some(result) = s.stash.write.take() else { return changed };
    match result {
        Err(error) => { s.stash.note = Some(error); return true; }
        Ok(Operation::Saved(page, text, ids)) => {
            let same_files = s.attachments.entries(&page).iter().map(|f| &f.id).eq(ids.iter());
            let same_text = s.draft_text(&page) == text;
            if same_files && same_text {
                if page == s.page { s.editor = TextEdit::new(""); }
                s.drafts.remove(&page);
                for id in ids { s.attachments.remove(&page, &id, &s.host); }
            }
            s.stash.note = Some("Draft saved.".into());
        }
        Ok(Operation::Restored(page, id, text, files)) => {
            let empty = s.draft_text(&page).is_empty();
            if !empty || !s.attachments.entries(&page).is_empty() {
                let host = s.host.clone();
                std::thread::spawn(move || { for f in files { let _ = host.discard_attachment(&f.id); } });
                s.stash.note = Some("Your draft changed. The prompt is still saved.".into());
                return true;
            }
            if page == s.page { s.editor = TextEdit::new(&text); }
            else { s.drafts.insert(page.clone(), TextEdit::new(&text)); }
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

pub(super) fn chip(s: &State, c: &Colors) -> El {
    let open = s.stash.open;
    let chip = button("composer-stash", "Saved prompts", c)
        .help(if cfg!(target_os = "macos") { "Saved prompts · ⌘S to save draft" } else { "Saved prompts · Ctrl+S to save draft" })
        .child(crate::icons::steady(&crate::icons::ARCHIVE, 15., if open { c.text } else { c.secondary }))
        .on_press(toggle);
    chip.gradient(if open { c.active } else { c.raised }, c.card)
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(1., 2., c.shadow.alpha(if c.dark { 0.35 } else { 0.09 }))
}

/// Saved prompts float above the composer, as the model picker does.
pub(super) fn panel(s: &State, c: &Colors, window: (f32, f32)) -> El {
    let busy = !s.stash.ready(&s.host);
    let mut list = col().w_full().gap(2.).padding(5.);
    for entry in &s.stash.entries {
        let id = entry.id.clone();
        let prompt = Arc::clone(entry);
        let count = entry.file_count();
        let name = if entry.prompt.trim().is_empty() { format!("{count} attachments") }
            else { entry.prompt.split_whitespace().collect::<Vec<_>>().join(" ") };
        let mut item = row()
            .key(format!("stash-restore/{id}"))
            .label(&name)
            .help(&name)
            .role("button")
            .focusable(true)
            .disabled(busy)
            .cursor(if busy { Cursor::Default } else { Cursor::Pointer })
            .grow(1.)
            .shrink()
            .min_w(0.)
            .min_h(34.)
            .px(10.)
            .gap(8.)
            .items_center()
            .radius(7.)
            .continuous_corners()
            .hover_fill(c.well_hover)
            .focus_fill(c.well_hover)
            .child(label(&name, NAV_ITEM, c.text).shrink().grow(1.).min_w(0.).max_lines(1));
        if count > 0 && !entry.prompt.trim().is_empty() {
            item = item.child(
                row().h(18.).px(6.).items_center().radius(5.).continuous_corners().fill(c.pill)
                    .child(label(&format!("{count} file{}", if count == 1 { "" } else { "s" }), META, c.secondary)),
            );
        }
        let remove_btn = row()
            .key(format!("stash-remove/{id}"))
            .label("Delete saved prompt")
            .help("Delete saved prompt")
            .role("button")
            .focusable(true)
            .disabled(busy)
            .cursor(if busy { Cursor::Default } else { Cursor::Pointer })
            .size(28., 28.)
            .justify_center()
            .items_center()
            .radius(7.)
            .continuous_corners()
            .hover_fill(c.well_hover)
            .focus_fill(c.well_hover)
            .child(rune::icon(&crate::icons::CLEAR, 11.).color(c.muted))
            .on_press(move |s: &mut State| {
                if s.stash.ready(&s.host) { remove(s, id.clone()); }
            });
        list = list.child(
            row().w_full().gap(2.).items_center()
                .child(item.on_press(move |s| restore(s, Arc::clone(&prompt))))
                .child(remove_btn),
        );
    }
    if s.stash.entries.is_empty() && s.stash.note.is_none() {
        list = list.child(label(if s.stash.read.is_pending() { "Loading saved prompts…" }
            else { "No saved prompts yet. Save a draft to keep it here." }, META, c.secondary).wrap().padding(10.));
    }
    let empty_draft = s.editor.text.trim().is_empty() && s.attachments.entries(&s.page).is_empty();
    let save_disabled = s.stash.write.is_pending() || empty_draft;
    let mut save_btn = row()
        .key("stash-save")
        .label("Save draft")
        .help("Save draft")
        .role("button")
        .focusable(true)
        .disabled(save_disabled)
        .cursor(if save_disabled { Cursor::Default } else { Cursor::Pointer })
        .h(26.)
        .px(10.)
        .items_center()
        .radius(7.)
        .continuous_corners()
        .child(label("Save draft", META, if save_disabled { c.muted } else { c.text }))
        .on_press(save);
    if !save_disabled {
        save_btn = super::selected_fill(save_btn, c)
            .hover_fill(c.hover)
            .focus_fill(c.hover);
    }
    let header = row().w_full().h(40.).pl(14.).pr(8.).items_center()
        .child(label("Saved prompts", crate::desktop_surfaces::ui::SECTION_TITLE, c.text).grow(1.))
        .child(save_btn);
    let inset_entries = super::list_well(
        col().w_full().shrink().min_h(0.).scroll_edge_fade(10.).scroll(ScrollSpec { stick_bottom: false }).child(list),
        c,
        10.,
    )
    .w_full()
    .shrink()
    .min_h(0.);
    let mut panel = col().key("saved-prompts").label("Saved prompts").w(420f32.min(window.0 - 16.).max(1.)).max_h((window.1 - 140.).clamp(80., 320.))
        .child(header)
        .child(col().w_full().shrink().min_h(0.).px(8.).pb(8.).child(inset_entries));
    if let Some(note) = &s.stash.note {
        panel = panel.child(label(note, META, c.secondary).wrap().px(14.).py(8.).border_sides([1., 0., 0., 0.], c.edge_soft));
    }
    super::composer_model::floating(panel, c, 12.)
}

#[cfg(test)]
#[test]
fn saved_prompts_keep_their_anchor_during_entry() {
    use crate::tests::{capture_surface, find, settle, state};
    let mut s = state("http://127.0.0.1:1", false);
    s.stash.entries = ["Check the release notes", "Summarize the open pull requests", "Review the project status"]
        .iter().enumerate().map(|(i, prompt)| Arc::new(serde_json::from_value(
            serde_json::json!({"id": i.to_string(), "prompt": prompt})
        ).unwrap())).collect();
    let mut rt = rune::Runtime::new(s, super::view, (920., 640.), rune::Env::new(true, 1.));
    settle(&mut rt);
    let composer = find(&rt, "composer").unwrap();
    rt.state.stash.open = true;
    rt.invalidate();
    rt.frame(1. / 60.);
    let first = find(&rt, "saved-prompts").unwrap();
    settle(&mut rt);
    let panel = find(&rt, "saved-prompts").unwrap();
    assert_eq!(find(&rt, "composer").unwrap(), composer);
    assert_eq!(first[2..], panel[2..]);
    assert!((first[1] - panel[1]).abs() <= 5.1);
    assert!(panel[1] + panel[3] <= composer[1]);
    capture_surface(&mut rt, "prompts", 920, 640);
}

#[test]
fn saved_prompt_refresh_revalidates_the_current_pairing_only() {
    use std::{io::{BufRead, BufReader, Write}, net::{TcpListener, TcpStream}, time::{Duration, Instant}};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let mut s = crate::tests::state(&format!("http://{}", listener.local_addr().unwrap()), false);
    s.stash.open = true;
    let request = |s: &mut State, query: &str| {
        s.stash.refresh(s.host.clone(), None);
        assert!(!s.stash.confirmed);
        let deadline = Instant::now() + Duration::from_secs(5);
        let socket = loop {
            match listener.accept() {
                Ok((socket, _)) => break socket,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline =>
                    std::thread::sleep(Duration::from_millis(1)),
                Err(e) => panic!("Expected saved prompt request: {e}"),
            }
        };
        socket.set_nonblocking(false).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut lines = BufReader::new(&socket).lines();
        assert_eq!(lines.next().unwrap().unwrap(), format!("GET /api/prompt-stash{query} HTTP/1.1"));
        while !lines.next().unwrap().unwrap().is_empty() {}
        socket
    };
    let reply = |mut socket: TcpStream, body: &str| {
        write!(socket, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
    };
    let wait = |s: &mut State| {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !poll(s) {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(1));
        }
    };

    reply(request(&mut s, ""), r#"{"revision":0,"entries":[]}"#);
    wait(&mut s);
    let slow = request(&mut s, "?revision=0");
    reply(request(&mut s, "?revision=0"), r#"{"revision":1,"entries":[{"id":"a","prompt":"updated"}]}"#);
    wait(&mut s);
    reply(slow, r#"{"revision":0,"entries":[]}"#);
    let prompt = s.stash.entries[0].clone();
    drop(request(&mut s, "?revision=1"));
    wait(&mut s);
    assert!(!s.stash.confirmed && s.stash.note.is_some());
    reply(request(&mut s, "?revision=1"), r#"{"revision":1}"#);
    wait(&mut s);
    assert!(s.stash.confirmed && Arc::ptr_eq(&prompt, &s.stash.entries[0]));

    s.host.cache_identity.push_str("-new-pairing");
    let fresh = request(&mut s, "");
    assert!(s.stash.entries.is_empty());
    reply(fresh, r#"{"revision":1,"entries":[]}"#);
    wait(&mut s);
    assert!(s.stash.confirmed && s.stash.entries.is_empty());
}
