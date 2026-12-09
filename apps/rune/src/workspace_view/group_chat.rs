//! Group chats: one room where the user, Tot, personas and project bots talk. Lives in the
//! Personas pane: the roster lists rooms above personas, and a room opens in place of the roster.

use super::*;
use crate::host::GroupRoom;
use crate::hugeicons::PLUS;
use rune::{Latest, TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub(crate) const TOT: &str = "tot";

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Author {
    User,
    Bot { id: String, name: String },
    System,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    id: String,
    author: Author,
    text: String,
    created_at: String,
}

#[derive(Deserialize)]
struct Transcript {
    messages: Vec<Message>,
}

#[derive(Default)]
struct Creator {
    name: TextEdit,
    members: BTreeSet<String>,
}

enum Done {
    Read(String, Vec<Message>),
    Opened(String),
    Posted,
    Deleted,
}

#[derive(Default)]
pub(crate) struct Panel {
    pub(crate) room: Option<String>,
    messages: Vec<Message>,
    /// The catalog state the transcript was read at: its latest message and who was replying.
    seen: Option<String>,
    draft: TextEdit,
    creator: Option<Creator>,
    confirm_delete: bool,
    error: Option<String>,
    job: Latest<Result<Done, String>>,
}

impl Panel {
    pub(crate) fn is_open(&self) -> bool {
        self.room.is_some() || self.creator.is_some()
    }

    pub(crate) fn close(&mut self) {
        let draft = std::mem::take(&mut self.draft);
        *self = Self { draft, ..Self::default() };
    }
}

fn signature(room: &GroupRoom) -> String {
    format!("{}|{}", room.latest.as_ref().map_or("", |l| l.at.as_str()), room.working.join(","))
}

/// Applies finished requests and rereads the open room when the catalog says it changed.
pub(crate) fn poll(s: &mut State) -> bool {
    let mut changed = false;
    if let Some(result) = s.group_chat.job.take() {
        changed = true;
        match result {
            Ok(Done::Read(room, messages)) if s.group_chat.room.as_ref() == Some(&room) => {
                s.group_chat.messages = messages;
                s.group_chat.error = None;
            }
            Ok(Done::Read(..)) => {}
            Ok(Done::Opened(room)) => {
                s.group_chat.creator = None;
                s.group_chat.room = Some(room);
                s.group_chat.seen = None;
            }
            Ok(Done::Posted) => s.group_chat.seen = None,
            Ok(Done::Deleted) => s.group_chat.close(),
            Err(error) => s.group_chat.error = Some(error),
        }
    }
    if let Some(id) = s.group_chat.room.clone() && !s.group_chat.job.is_pending() {
        let current = s.catalog.groups.iter().find(|room| room.id == id).map(signature);
        if current.is_some() && current != s.group_chat.seen {
            s.group_chat.seen = current;
            read(s, id);
        }
    }
    changed
}

fn run(s: &mut State, body: Value, done: impl FnOnce(Value) -> Result<Done, String> + Send + 'static) {
    let client = s.surfaces.client.clone();
    if let Some(wake) = &s.wake { s.group_chat.job.set_waker(wake.clone()); }
    s.group_chat.error = None;
    s.group_chat.job.request((), move |_| client.groups::<Value>(body).and_then(done));
}

fn read(s: &mut State, id: String) {
    run(s, json!({"action": "read", "id": id}), move |value| {
        let transcript: Transcript = serde_json::from_value(value).map_err(|e| e.to_string())?;
        Ok(Done::Read(id, transcript.messages))
    });
}

fn open(s: &mut State, id: String) {
    s.group_chat.close();
    s.group_chat.room = Some(id);
}

fn send(s: &mut State) {
    let Some(id) = s.group_chat.room.clone() else { return };
    let text = s.group_chat.draft.text.trim().to_owned();
    if text.is_empty() || s.group_chat.job.is_pending() { return; }
    s.group_chat.draft = TextEdit::default();
    let message_id = uuid::Uuid::new_v4().to_string();
    // Show the post at once; the reread replaces it with the saved one.
    s.group_chat.messages.push(Message {
        id: message_id.clone(), author: Author::User, text: text.clone(),
        created_at: String::new(),
    });
    run(s, json!({"action": "post", "id": id, "text": text, "messageId": message_id}), |_| Ok(Done::Posted));
}

fn create(s: &mut State) {
    let Some(creator) = &s.group_chat.creator else { return };
    let mut members = vec![TOT.to_owned()];
    members.extend(creator.members.iter().cloned());
    let name = creator.name.text.trim().to_owned();
    run(s, json!({"action": "create", "name": name, "memberIds": members}), |value| {
        value.get("id").and_then(Value::as_str).map(|id| Done::Opened(id.to_owned()))
            .ok_or_else(|| "The group was not created.".into())
    });
}

fn member_mark(s: &State, id: &str, name: &str, size: f32, c: &Colors) -> El {
    if id == TOT { return mark(s, None, size, c); }
    let project = s.catalog.project_bots.iter().any(|p| p.id == id);
    recipient_mark(s, &composer_commands::Recipient { id: id.to_owned(), name: name.to_owned(), project }, size, c)
}

fn member_name(s: &State, id: &str) -> String {
    if id == TOT { return "Tot".into(); }
    s.catalog.personas.iter().find(|p| p.id == id).map(|p| p.name.clone())
        .or_else(|| s.catalog.project_bots.iter().find(|p| p.id == id).map(|p| p.name.clone()))
        .unwrap_or_else(|| "Removed member".into())
}

fn small_button(key: &str, name: &str, icon: Option<&'static rune::Icon>, c: &Colors) -> El {
    let mut button = row().key(key).h(28.).px(10.).gap(6.).items_center().radius(7.).continuous_corners()
        .fill(c.well).hover_fill(c.hover).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .role("button").label(name).no_window_drag();
    if let Some(icon) = icon { button = button.child(glyph(icon, 13., c.secondary)); }
    button.child(label(name, SECTION, c.secondary))
}

fn faces(s: &State, room: &GroupRoom, size: f32, c: &Colors) -> El {
    let shown = room.members.len().min(3);
    let width = size + (shown.saturating_sub(1)) as f32 * size * 0.6;
    let mut stack = row().w(width).h(size + 4.).items_center().gap(-size * 0.4);
    for member in room.members.iter().take(3) {
        stack = stack.child(el().radius(size / 2. + 2.).border(2., c.card).child(member_mark(s, &member.id, &member.name, size, c)));
    }
    stack.a11y_hidden()
}

/// The roster's group section: each room, and the button that starts one.
pub(super) fn roster(s: &State, c: &Colors, now: i64) -> El {
    let section = col().w_full().gap(6.)
        .child(row().w_full().min_h(28.).px(4.).gap(8.).items_center()
            .child(label("Group chats", SECTION, c.muted))
            .child(el().grow(1.))
            .child(small_button("group-new", "New group", Some(&PLUS), c).on_press_tx(|s: &mut State, tx: &mut Tx| {
                s.group_chat.close();
                s.group_chat.creator = Some(Creator::default());
                tx.focus_when_shown("group-create-name", true);
            })));
    if s.catalog.groups.is_empty() {
        return section.child(label("Put Tot, personas and project bots in one chat. @mention someone to ask them, or just talk to everyone.",
            META, c.muted).w_full().wrap().px(4.));
    }
    let mut rooms = s.catalog.groups.iter().collect::<Vec<_>>();
    rooms.sort_by(|a, b| (a.working.is_empty(), &b.updated_at).cmp(&(b.working.is_empty(), &a.updated_at)));
    let mut list = list_well(col(), c, 12.).w_full().padding(4.).gap(2.);
    for room in rooms {
        let id = room.id.clone();
        let line = if room.working.is_empty() {
            let text = room.latest.as_ref().map_or_else(
                || room.members.iter().map(|m| m.name.as_str()).collect::<Vec<_>>().join(", "),
                |latest| format!("{}: {}", latest.author, latest.text.lines().next().unwrap_or("")));
            row().w_full().min_w(0.).child(label(&text, META, c.muted).grow(1.).min_w(0.).max_lines(1))
        } else {
            let who = room.working.iter().map(|id| member_name(s, id)).collect::<Vec<_>>().join(", ");
            row().gap(5.).items_center().min_w(0.)
                .child(activity::working_glyph(&s.activity, 11., 12., "Working"))
                .child(label(&format!("{who} replying…"), META, c.working).min_w(0.).max_lines(1))
        };
        let mut heading = row().w_full().gap(8.).items_center()
            .child(label(&room.name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1));
        if let Some(latest) = &room.latest {
            heading = heading.child(label(&crate::work_area_project::models::relative_time(&latest.at, now), META, c.muted));
        }
        list = list.child(row().key(format!("group/{}", room.id)).w_full().min_h(56.).px(10.).py(8.).gap(12.)
            .items_center().radius(9.).hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return()
            .role("button").label(format!("Open group chat {}", room.name))
            .child(row().w(56.).items_center().child(faces(s, room, 24., c)))
            .child(col().grow(1.).shrink().min_w(0.).gap(2.).child(heading).child(line))
            .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                open(s, id.clone());
                tx.focus_when_shown("group-input", true);
            }));
    }
    section.child(list)
}

fn header(title: El, c: &Colors, docked: bool) -> El {
    row().w_full().min_h(52.).pr(12.).pl(if docked { SIDEBAR_DOCK_CLEARANCE } else { 12. }).gap(8.).items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(el().key("group-back").size(30., 30.).center().radius(7.).hover_fill(c.hover)
            .role("button").label("Back to personas").focusable(true).press_on_return().cursor(Cursor::Pointer)
            .child(glyph(&icons::CHEVRON_LEFT, 15., c.secondary))
            .on_press_tx(|s: &mut State, tx: &mut Tx| {
                s.group_chat.close();
                tx.focus_when_shown("group-new", tx.by_keys());
            }))
        .child(title)
}

fn creator_view(s: &State, creator: &Creator, c: &Colors, docked: bool) -> El {
    let busy = s.group_chat.job.is_pending();
    let mut choices = list_well(col(), c, 12.).w_full().padding(4.).gap(2.);
    choices = choices.child(row().w_full().min_h(44.).px(10.).gap(10.).items_center()
        .child(mark(s, None, 26., c))
        .child(label("Tot", LABEL, c.text).grow(1.))
        .child(label("Always here", META, c.muted)));
    let candidates = s.catalog.personas.iter().map(|p| (p.id.clone(), p.name.clone(), p.description.clone().unwrap_or_default()))
        .chain(s.catalog.project_bots.iter().map(|p| (p.id.clone(), p.name.clone(), "Project bot".to_owned())));
    for (id, name, about) in candidates {
        let on = creator.members.contains(&id);
        let toggle = id.clone();
        choices = choices.child(row().key(format!("group-member/{id}")).w_full().min_h(44.).px(10.).gap(10.).items_center()
            .radius(8.).hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return()
            .role("checkbox").checked(on).label(format!("Add {name}"))
            .child(member_mark(s, &id, &name, 26., c))
            .child(col().grow(1.).min_w(0.).gap(1.)
                .child(label(&name, LABEL, c.text).max_lines(1))
                .children((!about.trim().is_empty()).then(|| label(&about, META, c.muted).max_lines(1))))
            .child(el().size(18., 18.).radius(5.).center().border(1.5, if on { c.accent } else { c.edge })
                .fill(if on { c.accent } else { c.card })
                .children(on.then(|| glyph(&icons::CHECK, 11., c.card))))
            .on_press(move |s: &mut State| {
                if let Some(creator) = &mut s.group_chat.creator && !creator.members.remove(&toggle) {
                    creator.members.insert(toggle.clone());
                }
            }));
    }
    let ready = !creator.members.is_empty() && !busy;
    let mut create = row().key("group-create").h(34.).px(14.).items_center().radius(8.).continuous_corners()
        .fill(if ready { c.accent } else { c.well }).role("button").label("Create group").focusable(true)
        .press_on_return().disabled(!ready)
        .child(label("Create group", SECTION, if ready { c.card } else { c.muted }));
    if ready { create = create.cursor(Cursor::Pointer).on_press(create_pressed); }
    let body = col().w_full().max_w(560.).gap(14.)
        .child(well(row(), c, 9.).w_full().px(12.).h(40.).items_center().child(
            text_input(&creator.name, NAV_ITEM).w_full().key("group-create-name").label("Group name")
                .color(c.text).placeholder("Name it, or leave blank to use the members' names", c.muted).max_len(60)
                .on_edit(|s: &mut State| &mut s.group_chat.creator.get_or_insert_default().name)
                .on_submit(|s: &mut State, _| create_pressed(s))))
        .child(label("Who's in it", SECTION, c.muted))
        .child(choices)
        .children(s.group_chat.error.as_ref().map(|e| label(e, META, c.error).wrap().role("alert")))
        .child(row().w_full().justify_end().child(create));
    col().key("group-creator").w_full().h_full().min_h(0.)
        .child(header(label("New group chat", LABEL, c.text).grow(1.), c, docked))
        .child(col().w_full().grow(1.).min_h(0.).px(16.).pt(14.).pb(24.).items_center()
            .scroll(ScrollSpec { stick_bottom: false }).child(body))
}

fn create_pressed(s: &mut State) {
    if s.group_chat.creator.as_ref().is_some_and(|c| !c.members.is_empty()) && !s.group_chat.job.is_pending() {
        create(s);
    }
}

fn bubble(s: &State, message: &Message, room: &GroupRoom, width: f32, c: &Colors) -> El {
    match &message.author {
        Author::System => row().w_full().justify_center().py(2.)
            .child(label(&message.text, META, c.muted).wrap().max_w(width)),
        Author::User => row().w_full().justify_end().child(
            col().max_w(width * 0.8).px(14.).py(9.).corners([16., 16., 6., 16.]).continuous_corners().fill(c.raised)
                .child(label(&message.text, BUBBLE_BODY, c.text).wrap_anywhere().selectable(true))),
        Author::Bot { id, name } => {
            let name = room.members.iter().find(|m| &m.id == id).map_or(name.as_str(), |m| m.name.as_str());
            row().w_full().gap(10.).items_start()
                .child(member_mark(s, id, name, 26., c))
                .child(col().grow(1.).shrink().min_w(0.).gap(3.)
                    .child(label(name, LABEL, c.text))
                    .child(label(&message.text, BUBBLE_BODY, c.prose).w_full().wrap_anywhere().selectable(true)))
        }
    }
}

fn room_view(s: &State, room: &GroupRoom, c: &Colors, docked: bool) -> El {
    let panel = &s.group_chat;
    let names = room.members.iter().map(|m| m.name.as_str()).collect::<Vec<_>>().join(", ");
    let mut title = row().grow(1.).min_w(0.).gap(10.).items_center()
        .child(faces(s, room, 22., c))
        .child(col().grow(1.).min_w(0.).gap(1.)
            .child(label(&room.name, LABEL, c.text).max_lines(1))
            .child(label(&names, META, c.muted).max_lines(1)));
    if !room.working.is_empty() {
        let id = room.id.clone();
        title = title.child(small_button("group-stop", "Stop", None, c).on_press(move |s: &mut State| {
            run(s, json!({"action": "stop", "id": id}), |_| Ok(Done::Posted));
        }));
    }
    let id = room.id.clone();
    title = title.child(small_button("group-delete", if panel.confirm_delete { "Delete group" } else { "Delete" }, None, c)
        .on_press(move |s: &mut State| {
            if s.group_chat.confirm_delete {
                run(s, json!({"action": "delete", "id": id}), |_| Ok(Done::Deleted));
            } else {
                s.group_chat.confirm_delete = true;
            }
        }));
    let width = 640.;
    let mut transcript = col().w_full().max_w(width).gap(16.);
    if panel.messages.is_empty() && !panel.job.is_pending() {
        transcript = transcript.child(col().w_full().items_center().gap(8.).pt(40.)
            .child(faces(s, room, 34., c))
            .child(label("Say hi to the group", LABEL, c.text))
            .child(label("Everyone here answers a message with no @mention. @mention someone to ask just them. Bots can @mention each other too.",
                META, c.muted).max_w(380.).wrap()));
    }
    for message in &panel.messages {
        transcript = transcript.child(bubble(s, message, room, width, c).key(format!("group-message/{}", message.id)));
    }
    if !room.working.is_empty() {
        let who = room.working.iter().map(|id| member_name(s, id)).collect::<Vec<_>>();
        let text = if who.len() == 1 { format!("{} is replying…", who[0]) } else { format!("{} are replying…", who.join(", ")) };
        transcript = transcript.child(row().key("group-working").gap(8.).items_center().role("status").label(text.clone())
            .child(activity::working_glyph(&s.activity, 14., 15., "Working").a11y_hidden())
            .child(shimmer_text(s, "group-working-text", &text, META, c, c.secondary).a11y_hidden()));
    }
    if let Some(error) = &panel.error {
        transcript = transcript.child(label(error, META, c.error).wrap().role("alert"));
    }
    let chips = room.members.iter().map(|member| {
        let insert = format!("@{} ", member.name);
        row().key(format!("group-mention/{}", member.id)).h(26.).px(8.).gap(5.).items_center().radius(13.)
            .fill(c.well).hover_fill(c.hover).cursor(Cursor::Pointer).role("button")
            .label(format!("Mention {}", member.name)).focusable(true).press_on_return()
            .child(member_mark(s, &member.id, &member.name, 16., c))
            .child(label(&format!("@{}", member.name), META, c.secondary))
            .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                s.group_chat.draft.insert(&insert);
                tx.focus_when_shown("group-input", true);
            })
    });
    let can_send = !panel.draft.text.trim().is_empty();
    let composer = col().w_full().max_w(width).gap(8.)
        .child(row().w_full().gap(6.).wrap().children(chips))
        .child(well(row(), c, 14.).w_full().min_h(48.).pl(14.).pr(6.).py(6.).gap(8.).items_end()
            .child(rune::auto_grow(text_input(&panel.draft, BUBBLE_BODY).grow(1.).wrap_anywhere()
                .key("group-input").label(format!("Message {}", room.name)).color(c.text)
                .placeholder("Message the group, or @mention someone", c.muted).max_len(20_000)
                .on_edit(|s: &mut State| &mut s.group_chat.draft)
                .on_submit(|s: &mut State, _| send(s)), 1, 8))
            .child(el().key("group-send").size(34., 34.).center().radius(17.)
                .fill(if can_send { c.accent } else { c.well_hover }).role("button").label("Send")
                .disabled(!can_send).focusable(true).press_on_return().cursor(Cursor::Pointer)
                .child(glyph(&icons::ARROW_UP, 15., if can_send { c.card } else { c.muted }))
                .on_press(send)));
    col().key("group-room").w_full().h_full().min_h(0.)
        .child(header(title, c, docked))
        .child(col().key("group-transcript").w_full().grow(1.).shrink().min_h(0.).px(16.).pt(16.).pb(12.)
            .items_center().scroll(ScrollSpec { stick_bottom: true }).child(transcript))
        .child(col().w_full().px(16.).pb(14.).items_center().child(composer))
}

/// The open room or the creator, in place of the persona roster.
pub(super) fn view(s: &State, c: &Colors, docked: bool) -> Option<El> {
    if let Some(creator) = &s.group_chat.creator { return Some(creator_view(s, creator, c, docked)); }
    let id = s.group_chat.room.as_ref()?;
    let room = s.catalog.groups.iter().find(|room| &room.id == id)?;
    Some(room_view(s, room, c, docked))
}

/// Opens `room` with `messages` (the server's JSON), for gallery captures and tests.
#[cfg(test)]
pub(crate) fn show_for_test(s: &mut State, room: &str, messages: Value) {
    s.group_chat.close();
    s.group_chat.room = Some(room.to_owned());
    s.group_chat.messages = serde_json::from_value(messages).unwrap();
    s.group_chat.seen = s.catalog.groups.iter().find(|r| r.id == room).map(signature);
}

#[cfg(test)]
mod tests {
    use super::super::super::{on_key, view};
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Key, KeyEvent, Runtime};
    use serde_json::json;

    fn room_state() -> super::State {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog_loaded = true;
        s.show_personas = true;
        let bot = s.catalog.project_bots[0].clone();
        s.catalog.groups = serde_json::from_value(json!([{
            "id": "g1", "name": "Launch crew", "updatedAt": "2026-12-09T10:00:00Z", "working": [],
            "members": [{"id": "tot", "name": "Tot"}, {"id": bot.id, "name": bot.name}],
            "latest": {"text": "Ready", "at": "2026-12-09T10:00:00Z", "author": bot.name},
        }])).unwrap();
        s
    }

    #[test]
    fn a_room_opens_from_the_roster_takes_mentions_and_escape_returns_to_it() {
        for width in [1100., 390.] {
            let mut rt = Runtime::new(room_state(), view, (width, 760.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            assert!(find(&rt, "group/g1").is_some(), "{width}: the roster lists the room");
            press(&mut rt, "group/g1");
            settle(&mut rt);
            assert!(find(&rt, "group-room").is_some() && find(&rt, "persona-directory").is_none());
            let bot = rt.state.catalog.project_bots[0].clone();
            press(&mut rt, &format!("group-mention/{}", bot.id));
            settle(&mut rt);
            assert_eq!(rt.state.group_chat.draft.text, format!("@{} ", bot.name));
            // A narrow layout's open sidebar takes the first Escape.
            rt.state.sidebar = false;
            // The focused message box takes the first Escape, as the main composer does.
            for _ in 0..2 {
                rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
                settle(&mut rt);
            }
            assert!(find(&rt, "group-room").is_none() && find(&rt, "group/g1").is_some(), "{width}: Escape returns to the roster (open {:?}, personas {})", rt.state.group_chat.room, rt.state.show_personas);
            assert_eq!(rt.state.group_chat.draft.text, format!("@{} ", bot.name), "the draft survives");
            assert!(rt.state.show_personas);
        }
    }

    #[test]
    fn the_creator_needs_a_member_before_it_can_create() {
        let mut rt = Runtime::new(room_state(), view, (1100., 760.), Env::new(true, 1.));
        settle(&mut rt);
        press(&mut rt, "group-new");
        settle(&mut rt);
        press(&mut rt, "group-create");
        settle(&mut rt);
        assert!(rt.state.group_chat.error.is_none() && !rt.state.group_chat.job.is_pending(), "an empty group is not created");
        let bot = rt.state.catalog.project_bots[0].id.clone();
        press(&mut rt, &format!("group-member/{bot}"));
        settle(&mut rt);
        assert!(rt.state.group_chat.creator.as_ref().unwrap().members.contains(&bot));
        press(&mut rt, "group-create");
        settle(&mut rt);
        let start = std::time::Instant::now();
        let result = loop {
            if let Some(result) = rt.state.group_chat.job.take() { break result; }
            assert!(start.elapsed().as_secs() < 10, "the create request never finished");
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        assert!(result.is_err(), "a group with a member is sent to the host (unreachable here)");
    }
}
