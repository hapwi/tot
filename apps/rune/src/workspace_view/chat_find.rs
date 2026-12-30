use super::*;
use rune::{TextEdit, Tx};
use crate::host::HistoryCursor;

const PAGE_LIMIT: usize = 8;

#[derive(Default)]
struct EarlierSearch {
    first_match: Option<String>,
    requested: Vec<HistoryCursor>,
}

impl EarlierSearch {
    fn next(&self, cursor: Option<&HistoryCursor>) -> bool {
        self.requested.len() < PAGE_LIMIT && cursor.is_some_and(|c| !self.requested.contains(c))
    }
}

const FIELD: &str = "chat-find-query";

#[derive(Default)]
pub(crate) struct Find {
    pub open: bool,
    query: TextEdit,
    pub(crate) current: Option<String>,
    earlier: Option<EarlierSearch>,
    more_pages: bool,
    return_focus: Option<String>,
}

impl Find {
    pub(crate) fn stop_search(&mut self) {
        self.earlier = None;
        self.more_pages = false;
    }

    pub(super) fn has_query(&self) -> bool {
        self.open && !self.query.text.trim().is_empty()
    }

    pub(crate) fn searching(&self) -> bool {
        self.earlier.is_some()
    }
}

fn search_page(s: &mut State) {
    if s.earlier.is_pending() { return; }
    let Some(scan) = &mut s.chat_find.earlier else { return; };
    if !scan.next(s.older.as_ref()) {
        let limited = scan.requested.len() == PAGE_LIMIT && s.older.is_some();
        s.chat_find.stop_search();
        s.chat_find.more_pages = limited;
        return;
    }
    if let Some(cursor) = s.older.clone() {
        scan.requested.push(cursor);
        s.load_earlier();
    }
}

pub(crate) fn open(s: &mut State, tx: &mut Tx) {
    if !s.chat_find.open {
        s.chat_find.return_focus = tx.focused().map(str::to_owned);
    }
    s.chat_find.open = true;
    tx.focus_when_shown(FIELD, true);
    tx.select_all_text(FIELD);
}

pub(crate) fn close(s: &mut State, tx: &mut Tx) {
    s.chat_find.open = false;
    s.chat_find.current = None;
    s.chat_find.stop_search();
    if let Some(key) = s.chat_find.return_focus.take() {
        tx.focus_when_shown(key, false);
    }
}

pub(super) fn trigger(c: &Colors) -> El {
    el().key("chat-find")
        .role("button")
        .label("Find in conversation")
        .help(if cfg!(target_os = "macos") {
            "Find in conversation (⌘F)"
        } else {
            "Find in conversation (Ctrl+F)"
        })
        .size(30., 28.)
        .center()
        .radius(7.)
        .hover_fill(c.hover)
        .focus_fill(c.hover)
        .focusable(true)
        .press_on_return()
        .cursor(Cursor::Pointer)
        .on_press_tx(open)
        .child(glyph(&icons::SEARCH, 15., c.secondary))
}

/// Collect only text the transcript actually presents, never hidden instructions or tool inputs.
pub(super) struct Matches {
    query: String,
    scratch: String,
    keys: Vec<String>,
}

impl Matches {
    pub fn new(s: &State) -> Self {
        Self {
            query: if s.chat_find.open {
                crate::search_text::fold(s.chat_find.query.text.trim())
            } else {
                String::new()
            },
            scratch: String::new(),
            keys: Vec::new(),
        }
    }

    pub fn record(&mut self, key: &str, prompt: Option<&str>, body: &str) {
        if self.query.is_empty() { return; }
        let mut matches = |text: &str| {
            crate::search_text::fold_into(text, &mut self.scratch);
            self.scratch.contains(&self.query)
        };
        if matches(body) || prompt.is_some_and(matches) {
            self.keys.push(key.to_owned());
        }
    }

    pub fn bar(self, s: &State, c: &Colors) -> El {
        let keys = std::rc::Rc::new(self.keys);
        let at = s.chat_find.current.as_ref().and_then(|key| keys.iter().position(|k| k == key));
        let searching = s.chat_find.searching();
        let loading = s.earlier.is_pending();
        let count = match at {
            _ if searching => "Searching…".into(),
            Some(i) => format!("{} / {}", i + 1, keys.len()),
            None if self.query.is_empty() => String::new(),
            None if keys.is_empty() && s.older.is_some() => "No match yet".into(),
            None if keys.is_empty() => "No matches".into(),
            None => format!("{} matches", keys.len()),
        };
        let mut bar = row()
            .w_full()
            .items_center()
            .px(12.)
            .py(6.)
            .gap(5.)
            .key("chat-find-bar")
            .border_sides([0., 0., 1., 0.], c.edge_soft);
        // After an explicit search of an earlier page, move to the closest
        // new result. Ordinary refreshes leave the current match alone.
        let earlier = s.chat_find.earlier.as_ref().and_then(|scan| scan.first_match.as_ref())
            .and_then(|first| keys.iter().position(|k| k == first))
            .and_then(|i| i.checked_sub(1)).map(|i| &keys[i]);
        let target = earlier.or_else(|| if at.is_none() { keys.last() } else { None });
        if let Some(key) = target.cloned() {
            bar = bar.child(el().size(0., 0.).key(format!("chat-find-first/{key}")).on_mount(move |s: &mut State, tx| {
                if s.chat_find.open && s.chat_find.current.as_ref() != Some(&key) {
                    select(s, tx, &key);
                }
            }));
        } else if let Some(scan) = &s.chat_find.earlier
            && !loading && scan.requested.last() != s.older.as_ref()
        {
            // The worker can finish before the poll that applies the page.
            // Wait for the cursor to advance before scheduling another read.
            // Decide from the same visible messages we use for jumping. A page
            // can contain nothing but folded work or duplicate messages.
            bar = bar.child(el().size(0., 0.).key(format!("chat-find-page/{}", scan.requested.len()))
                .on_mount(|s: &mut State, _| search_page(s)));
        }
        let next = keys.clone();
        let field = text_input(&s.chat_find.query, BODY)
            .key(FIELD)
            .label("Find in conversation")
            .placeholder("Find in conversation", c.muted)
            .grow(1.)
            .min_w(0.)
            .px(8.)
            .py(5.)
            .radius(7.)
            .fill(c.search)
            .color(c.text)
            .on_edit(|s: &mut State| &mut s.chat_find.query)
            .on_input_change(|s: &mut State, _| {
                s.chat_find.current = None;
                s.chat_find.stop_search();
            })
            .on_input_key(move |s: &mut State, ev, tx| {
                match ev.key {
                    Key::Escape => close(s, tx),
                    Key::Enter | Key::Down | Key::Up => {
                        advance(s, tx, &next, ev.mods.shift || ev.key == Key::Up)
                    }
                    _ => return false,
                }
                true
            });
        bar = bar.child(field).child(label(&count, META, c.secondary).role("status"));
        if !self.query.is_empty() && s.older.is_some() {
            let first = keys.first().cloned();
            bar = bar.child(el().key("chat-find-earlier")
                .h(26.).px(7.).center().radius(6.)
                .hover_fill(c.hover).focus_fill(c.hover).focusable(true)
                .role("button").label(if searching { "Stop searching earlier messages" } else { "Search earlier messages" })
                .help(if searching { "Stop after this page" } else if s.chat_find.more_pages {
                    "Searched eight pages. Continue searching earlier messages"
                } else { "Find the nearest earlier match in up to eight pages" })
                .press_on_return().cursor(Cursor::Pointer).disabled(loading && !searching)
                .on_press_tx(move |s: &mut State, tx| {
                    if s.chat_find.searching() {
                        s.chat_find.stop_search();
                    } else if !s.earlier.is_pending() {
                        s.chat_find.earlier = Some(EarlierSearch { first_match: first.clone(), ..Default::default() });
                        search_page(s);
                    }
                    tx.focus_when_shown(FIELD, false);
                })
                .child(label(if searching { "Stop" } else if loading { "Loading…" }
                    else if s.chat_find.more_pages { "Continue" } else { "Earlier" }, META, c.prose)));
        }
        for (key, icon, title) in [
            ("chat-find-prev", &icons::CHEVRON_UP, "Previous matching message"),
            ("chat-find-next", &icons::CHEVRON_DOWN, "Next matching message"),
            ("chat-find-close", &icons::CLEAR, "Close find"),
        ] {
            let keys = keys.clone();
            bar = bar.child(
                el().key(key)
                    .size(26., 26.)
                    .radius(6.)
                    .center()
                    .hover_fill(c.hover)
                    .focusable(true)
                    .focus_fill(c.hover)
                    .role("button")
                    .label(title)
                    .help(title)
                    .press_on_return()
                    .cursor(Cursor::Pointer)
                    .disabled(keys.is_empty() && key != "chat-find-close")
                    .on_press_tx(move |s: &mut State, tx| {
                        if key == "chat-find-close" {
                            close(s, tx);
                        } else {
                            advance(s, tx, &keys, key == "chat-find-prev");
                        }
                    })
                    .child(glyph(icon, 13., c.secondary)),
            );
        }
        bar
    }
}

fn select(s: &mut State, tx: &mut Tx, key: &str) {
    s.chat_find.stop_search();
    s.chat_find.current = Some(key.to_owned());
    tx.scroll_center_in_instant("transcript", key);
}

fn advance(s: &mut State, tx: &mut Tx, keys: &[String], reverse: bool) {
    if keys.is_empty() {
        return;
    }
    let i = keys.iter().position(|k| Some(k) == s.chat_find.current.as_ref()).unwrap_or(0);
    let next = if reverse { i + keys.len() - 1 } else { i + 1 };
    select(s, tx, &keys[next % keys.len()]);
}
