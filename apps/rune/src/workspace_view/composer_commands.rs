//! Explicit recipients in the main transcript, independent of private project conversations.

use super::{Colors, LABEL, META, glyph, label, recipient_mark};
use crate::{Page, State, host::Catalog, icons};
use rune::{Anim, Cursor, El, Key, KeyEvent, ScrollSpec, Transition, Tx, col, el, row};
use std::ops::Range;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Recipient {
    pub id: String,
    pub name: String,
    pub project: bool,
}

impl Recipient {
    pub fn lookup(catalog: &Catalog, id: &str) -> Option<Self> {
        if let Some(project) = catalog.project_bots.iter().find(|p| p.id == id) {
            return Some(Self { id: project.id.clone(), name: project.name.clone(), project: true });
        }
        let persona = catalog.personas.iter().find(|p| p.id == id)?;
        Some(Self { id: persona.id.clone(), name: persona.name.clone(), project: false })
    }
}

#[derive(Default)]
pub(crate) struct Commands {
    /// The main draft owns this chip. Opening a project does not inherit or clear it.
    pub selected: Option<Recipient>,
    cursor: usize,
    token: Option<Token>,
    dismissed: Option<Token>,
}

impl Commands {
    pub fn reset_picker(&mut self) {
        self.cursor = 0;
        self.token = None;
        self.dismissed = None;
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Token {
    span: Range<usize>,
    query: String,
}

enum Choice {
    Create,
    Address { to: Recipient, command: String },
}

impl Choice {
    fn key(&self) -> String {
        match self {
            Self::Create => "composer-command-create-persona".into(),
            Self::Address { to, .. } => format!("composer-command-{}", to.id),
        }
    }
}

fn command_slug(name: &str) -> String {
    name.split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .map(str::to_ascii_lowercase)
        .collect::<Vec<_>>()
        .join("-")
}

fn options(catalog: &Catalog, query: &str) -> Vec<Choice> {
    let mut choices = Vec::new();
    if "actas".starts_with(query) || "act-as".starts_with(query) || "create persona".contains(query) {
        choices.push(Choice::Create);
    }
    let matches = |name: &str, command: &str| command.starts_with(query) || name.to_lowercase().contains(query);
    for p in &catalog.project_bots {
        let command = command_slug(&p.name);
        if matches(&p.name, &command) || p.id.starts_with(query) {
            choices.push(Choice::Address {
                to: Recipient { id: p.id.clone(), name: p.name.clone(), project: true }, command,
            });
        }
    }
    for p in &catalog.personas {
        if matches(&p.name, &p.id) {
            choices.push(Choice::Address {
                to: Recipient { id: p.id.clone(), name: p.name.clone(), project: false }, command: p.id.clone(),
            });
        }
    }
    choices
}

fn picker_options(s: &State, query: &str) -> Vec<Choice> {
    let mut choices = options(&s.catalog, query);
    if s.embedded {
        choices.retain(|choice| !matches!(choice, Choice::Create));
    }
    choices
}

fn affordance(s: &State) -> bool {
    s.page == Page::Main && s.can_chat
}

fn active_token(s: &State) -> Option<Token> {
    if !affordance(s) || s.editor.range().0 != s.editor.range().1 {
        return None;
    }
    let end = s.editor.focus;
    let before = s.editor.text.get(..end)?;
    let start = before.rfind('/')?;
    if before[..start].chars().next_back().is_some_and(|c| !c.is_whitespace()) {
        return None;
    }
    let query = &before[start + 1..];
    if !query.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || s.editor.text.get(end..)?.chars().next().is_some_and(|c| !c.is_whitespace())
    {
        return None;
    }
    let token = Token { span: start..end, query: query.to_ascii_lowercase() };
    (s.composer_commands.dismissed.as_ref() != Some(&token)).then_some(token)
}

fn selected_index(s: &State, token: &Token, len: usize) -> usize {
    if s.composer_commands.token.as_ref() == Some(token) {
        s.composer_commands.cursor.min(len.saturating_sub(1))
    } else {
        0
    }
}

pub(crate) fn open_creator(s: &mut State) {
    s.prepare_settings();
    s.surfaces.open_persona_creator();
}

fn choose(s: &mut State, token: &Token, choice: Choice, tx: &mut Tx) {
    if active_token(s).as_ref() != Some(token) {
        return;
    }
    let mut text = s.editor.text.clone();
    let end = if token.span.start == 0 && text.as_bytes().get(token.span.end) == Some(&b' ') {
        token.span.end + 1
    } else {
        token.span.end
    };
    text.replace_range(token.span.start..end, "");
    s.editor.replace_text(text);
    s.editor.anchor = token.span.start;
    s.editor.focus = token.span.start;
    s.composer_commands.reset_picker();
    match choice {
        Choice::Create => open_creator(s),
        Choice::Address { to, .. } => {
            s.composer_commands.selected = Some(to);
            tx.focus_when_shown("message", false);
        }
    }
}

/// Return or Tab selects the highlighted row. Closing the picker doesn't erase the draft.
pub(crate) fn on_input_key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if matches!(ev.key, Key::Text(_) | Key::Backspace | Key::Delete) {
        s.composer_commands.dismissed = None;
    }
    if ev.mods.cmd || ev.mods.ctrl || ev.mods.alt || ev.mods.logo || ev.mods.shift {
        return false;
    }
    if !matches!(ev.key, Key::Escape | Key::Down | Key::Up | Key::Tab) { return false; }
    let Some(token) = active_token(s) else { return false; };
    match ev.key {
        Key::Escape => {
            s.composer_commands.dismissed = Some(token);
            true
        }
        Key::Down | Key::Up => {
            let choices = picker_options(s, &token.query);
            if !choices.is_empty() {
                let current = selected_index(s, &token, choices.len());
                let next = if ev.key == Key::Down {
                    (current + 1) % choices.len()
                } else {
                    (current + choices.len() - 1) % choices.len()
                };
                s.composer_commands.cursor = next;
                s.composer_commands.token = Some(token);
                tx.scroll_into_view_in("composer-commands-scroll", choices[next].key());
            }
            true
        }
        Key::Tab if !picker_options(s, &token.query).is_empty() => submit_picker(s, tx),
        _ => false,
    }
}

pub(crate) fn submit_picker(s: &mut State, tx: &mut Tx) -> bool {
    let Some(token) = active_token(s) else { return false; };
    let choices = picker_options(s, &token.query);
    let index = selected_index(s, &token, choices.len());
    if let Some(choice) = choices.into_iter().nth(index) {
        choose(s, &token, choice, tx);
    }
    true
}

pub(crate) fn is_picking(s: &State) -> bool {
    s.editor.focused && active_token(s).is_some()
}

/// Pasting or finishing a leading /command and its request doesn't require a picker click.
pub(crate) fn leading_address(text: &str, catalog: &Catalog) -> Option<(Recipient, String)> {
    let (command, body) = text.strip_prefix('/')?.split_once(char::is_whitespace)?;
    let command = command.to_ascii_lowercase();
    let mut matched = options(catalog, &command).into_iter().filter_map(|option| match option {
        Choice::Address { to, command: slug } if slug == command || to.id == command => Some(to),
        _ => None,
    });
    let to = matched.next()?;
    matched.next().is_none().then(|| (to, body.trim().to_owned()))
}

pub(crate) fn delivery_address(s: &State, text: &str) -> (Option<Recipient>, Option<String>) {
    if s.page != Page::Main {
        return (None, None);
    }
    if let Some((to, body)) = leading_address(text, &s.catalog) {
        return (Some(to), Some(body));
    }
    let to = s.composer_commands.selected.clone().or_else(|| {
        let id = s.reply_drafts.get(&s.page)?.recipient.as_deref()?;
        Some(Recipient::lookup(&s.catalog, id).unwrap_or_else(|| Recipient {
            id: id.to_owned(), name: id.to_owned(), project: id.starts_with("project-bot-"),
        }))
    });
    (to, None)
}

pub(crate) fn recipient(s: &State) -> Option<&Recipient> {
    (s.page == Page::Main).then_some(s.composer_commands.selected.as_ref()).flatten()
}

pub(crate) fn toolbar(s: &State, c: &Colors, width: f32, composer: El) -> El {
    let token = active_token(s).filter(|_| s.editor.focused);
    // One stable parent whether or not the menu is open: re-parenting the composer would mount
    // a second copy that fades in over the first.
    let mut stack = col().key("composer-toolbar").w(width).min_w(0.).gap(6.);
    if let Some(token) = token {
        let choices = picker_options(s, &token.query);
        let row_height = if s.embedded { 44 } else { 32 };
        let h = (choices.len().clamp(1, if s.embedded { 3 } else { 6 }) * (row_height + 2)) as f32;
        let current = selected_index(s, &token, choices.len());
        let mut list = col().w_full().gap(2.);
        if choices.is_empty() {
            list = list.child(label("No matching recipients", META, c.muted).px(9.).py(7.));
        }
        else {
            let choices = std::rc::Rc::new(choices);
            let keys = choices.clone();
            let colors = *c;
            list = list.growth(rune::GrowthSpec::default())
                .virtual_rows(choices.len(), row_height as f32, move |_: &State, i| keys[i].key().into(),
                    move |s: &State, i| {
                        let c = &colors;
                        let choice = &choices[i];
                        let (name, glyph, shortcut) = match choice {
                            Choice::Create => ("Create a persona", el().size(18., 18.).center().child(glyph(&icons::PERSONAS, 16., c.secondary)), "/actas".into()),
                            Choice::Address { to, command } => (to.name.as_str(), recipient_mark(s, to, 18., c), format!("/{command}")),
                        };
                        let key = choice.key();
                        let token = token.clone();
                        let mut item = row().key(&key).w_full().h(row_height as f32).px(8.).gap(8.).items_center().radius(6.)
                            .role("button").label(name).focusable(true).cursor(Cursor::Pointer)
                            .hover_fill(c.hover).focus_fill(c.hover)
                            .child(glyph)
                            .child(label(name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
                            .child(label(&shortcut, META, c.muted).max_lines(1))
                            .on_press_tx(move |s: &mut State, tx| {
                                let next = picker_options(s, &token.query).into_iter().find(|next| next.key() == key);
                                if let Some(next) = next { choose(s, &token, next, tx); }
                            });
                        if i == current { item = item.fill(c.active); }
                        item
                    });
        }
        stack = stack.child(
            col().key("composer-commands").w(width).anchored("composer", rune::Side::Top, rune::Align::Start, 8.).padding(4.).radius(10.).continuous_corners()
                .fill(c.card).border_gradient(1., c.edge_top, c.edge).shadow(3., 12., c.shadow)
                .role("region").label("Composer commands")
                // Dismiss in the same frame as the draft changes, with no outgoing overlay.
                .transition(Transition::none())
                .transition_motion(Anim::INSTANT, Anim::INSTANT)
                .on_mount(|s: &mut State, _| s.refresh_catalog())
                .child(col().key("composer-commands-scroll").w_full().h(h).scroll(ScrollSpec { stick_bottom: false }).child(list)),
        );
    }
    stack.child(composer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Mods, Runtime};
    use serde_json::json;

    fn runtime() -> Runtime<State> {
        let mut state = state("http://127.0.0.1:1", false);
        state.catalog = serde_json::from_value(json!({
            "projectBots": [{"id":"project-bot-1","name":"Tot","projectId":"tot"}],
            "personas": [{"id":"editor","name":"Editor","icon":"hi:notes"}]
        })).unwrap();
        let mut rt = Runtime::new(state, super::super::view, (1220., 850.), Env::new(true, 1.));
        rt.on_key = Some(crate::on_key);
        settle(&mut rt);
        rt
    }

    fn key(rt: &mut Runtime<State>, key: Key) {
        rt.key(KeyEvent { key, mods: Mods::default() });
        rt.frame(0.);
    }

    #[test]
    fn two_quick_spaces_after_a_word_type_a_period() {
        let mut rt = runtime();
        press(&mut rt, "message");
        for ch in ["h", "i", " ", " "] { key(&mut rt, Key::Text(ch.to_owned())); }
        assert_eq!(rt.state.editor.text, "hi. ");
        key(&mut rt, Key::Text(" ".to_owned()));
        key(&mut rt, Key::Text(" ".to_owned()));
        assert_eq!(rt.state.editor.text, "hi.   ", "spaces after a period stay spaces");
    }

    #[test]
    fn slash_pointer_keyboard_and_creation_keep_the_right_drafts() {
        let mut rt = runtime();
        press(&mut rt, "message");
        key(&mut rt, Key::Text("/".to_owned()));
        assert!(find(&rt, "composer-command-create-persona").is_some());
        for _ in 0..12 {
            let [_, y, _, h] = find(&rt, "composer-commands").unwrap();
            let composer_y = find(&rt, "composer").unwrap()[1];
            assert!(y + h <= composer_y, "menu at {y} + {h}, composer at {composer_y}");
            rt.frame(1. / 60.);
        }
        key(&mut rt, Key::Down);
        key(&mut rt, Key::Enter);
        assert_eq!(recipient(&rt.state).map(|r| r.id.as_str()), Some("project-bot-1"));
        assert!(rt.state.editor.text.is_empty());
        settle(&mut rt);
        let [x, y, w, h] = find(&rt, "composer").unwrap();
        let [left, top, width, height] = find(&rt, "composer-recipient").unwrap();
        assert!(left >= x && top >= y && left + width <= x + w && top + height <= y + h);
        key(&mut rt, Key::Text("main notes".into()));

        rt.state.open(Page::Project("project-bot-1".into()));
        rt.invalidate();
        settle(&mut rt);
        assert!(recipient(&rt.state).is_none());
        assert!(find(&rt, "composer-recipient").is_none());
        assert!(rt.state.editor.text.is_empty());
        rt.state.editor.replace_text("private notes");

        rt.state.open(Page::Main);
        rt.invalidate();
        settle(&mut rt);
        assert_eq!(rt.state.editor.text, "main notes");
        assert_eq!(recipient(&rt.state).map(|r| r.id.as_str()), Some("project-bot-1"));
        press(&mut rt, "message");
        key(&mut rt, Key::Text(" /edi".into()));
        press(&mut rt, "composer-command-editor");
        assert_eq!(rt.state.editor.text.trim(), "main notes");
        assert_eq!(recipient(&rt.state).map(|r| r.id.as_str()), Some("editor"));
        assert_eq!(rt.state.draft_text(&Page::Project("project-bot-1".into())), "private notes");

        key(&mut rt, Key::Text("/actas".into()));
        assert!(find(&rt, "composer-command-create-persona").is_some());
        key(&mut rt, Key::Escape);
        assert!(find(&rt, "composer-commands").is_none());
        assert!(rt.state.editor.text.contains("/actas"));
        rt.state.editor.replace_text("main notes /act-as");
        rt.invalidate();
        settle(&mut rt);
        key(&mut rt, Key::Tab);
        settle(&mut rt);
        assert_eq!(rt.state.surfaces.active(), Some(crate::desktop_surfaces::DesktopSurface::Settings));
        assert!(find(&rt, "persona-editor-title").is_some());
        assert_eq!(rt.state.editor.text.trim(), "main notes");
    }

    #[test]
    fn main_replies_keep_distinct_names_icons_and_historical_recipient() {
        let mut rt = runtime();
        rt.state.surfaces.host_prefs.nickname = "Nova".into();
        rt.state.messages = serde_json::from_value(json!([
            {"id":"user-msg","role":"user","text":"Review it.\n\n<tot-act-as>{\"invoke\":\"old-persona\",\"name\":\"Retired reviewer\"}</tot-act-as>"},
            {"id":"ordinary","role":"assistant","text":"Tot reply"},
            {"id":"bot-reply","role":"assistant","text":"[[act-as:project-bot-1]]\n\nProject reply"},
            {"id":"persona-reply","role":"assistant","text":"[[act-as:editor]]\n\nPersona reply"}
        ])).unwrap();
        rt.invalidate();
        settle(&mut rt);
        let [x, y, w, h] = find(&rt, "main-chat-orb").unwrap();
        let [left, top, width, _] = find(&rt, "main-chat-profile").unwrap();
        assert_eq!((w, h), (48., 48.));
        assert_eq!(y + h - top, 5.);
        assert!((left + width / 2. - x - w / 2.).abs() <= 1.);
        crate::tests::capture_surface(&mut rt, "main-chat-identity", 1220, 850);
        assert!(find(&rt, "entry/ordinary/sender").is_none());
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("main-chat-name")
            && e.text.as_deref() == Some("Nova")));
        for key in ["main-chat-identity", "entry/bot-reply/avatar", "entry/persona-reply/avatar", "entry/user-msg/recipient"] {
            assert!(find(&rt, key).is_some(), "missing {key}");
        }
        let labels: Vec<_> = rt.elements().into_iter().filter_map(|e| e.label.or(e.text)).collect();
        assert!(labels.iter().any(|value| value == "Message from Tot · Project"));
        assert!(labels.iter().any(|value| value == "Message from Editor · Persona"));
        assert!(labels.iter().any(|value| value == "To Retired reviewer"));
        press(&mut rt, "main-chat-profile");
        settle(&mut rt);
        assert!(find(&rt, "settings-nickname").is_some());
        assert!(!labels.iter().any(|value| value.contains("[[act-as:") || value.contains("<tot-act-as>")));
    }

    #[test]
    fn typed_commands_require_a_unique_explicit_prefix() {
        let rt = runtime();
        let catalog = &rt.state.catalog;
        let (to, body) = leading_address("/editor Review this", catalog).unwrap();
        assert_eq!((to.id.as_str(), body.as_str()), ("editor", "Review this"));
        assert!(leading_address("Please read /editor docs", catalog).is_none());
        assert!(leading_address("/edi Review this", catalog).is_none());
        assert_eq!(leading_address("/tot check status", catalog).unwrap().0.id, "project-bot-1");
    }
}
