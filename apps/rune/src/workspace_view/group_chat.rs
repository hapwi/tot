//! Group chats: rooms where the user, Tot, personas and project bots talk, laid out like a team
//! chat app. Chats has its own sidebar destination: the room list sits beside the open room, and
//! a details panel holds the members, renaming and deleting.

use super::*;
use crate::host::GroupRoom;
use crate::transcript::Attachment;
use crate::attachments::{Drafts, DraftStatus};
use crate::hugeicons::PLUS;
use rune::{Latest, TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub(crate) const TOT: &str = "tot";
/// Messages from one author this close together share a single name line.
const GROUP_SECONDS: i64 = 5 * 60;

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
    #[serde(default)]
    photos: Vec<Attachment>,
    text: String,
    created_at: String,
    reply_to_id: Option<String>,
    #[serde(default)]
    mentions_owner: bool,
    awaiting_reply_until_ms: Option<i64>,
}

impl Message {
    fn waiting(&self, now_secs: i64) -> bool {
        self.awaiting_reply_until_ms.is_some_and(|until| now_secs * 1000 < until)
    }
}

fn quote(message: &Message) -> Option<String> {
    let Author::Bot { name, .. } = &message.author else { return None };
    let line = message.text.lines().find(|line| !line.trim().is_empty()).unwrap_or("Photo");
    Some(format!("↳ {name} · {line}"))
}

#[derive(Deserialize)]
struct Transcript {
    messages: Vec<Message>,
}

#[derive(Default)]
struct Creator {
    name: TextEdit,
    goal: TextEdit,
    members: BTreeSet<String>,
    /// The project bot whose project the chat is about.
    project: Option<String>,
    picking: bool,
}

enum Done {
    Read(String, Vec<Message>),
    Opened(String),
    Saved,
    Posted(String, Message),
    GoalSaved(String),
    Deleted,
}

#[derive(Default)]
pub(crate) struct Panel {
    single_pane: std::cell::Cell<bool>,
    pub(crate) room: Option<String>,
    messages: Vec<Message>,
    /// The open room's messages have been read once, so later ones are new arrivals.
    loaded: bool,
    visiting: bool,
    unread_before: Option<String>,
    show_jump: bool,
    at_end: std::rc::Rc<std::cell::Cell<bool>>,
    /// The catalog state the transcript was read at: its latest message and who was replying.
    seen: Option<String>,
    draft: TextEdit,
    reply_targets: std::collections::HashMap<String, String>,
    drafts: std::collections::HashMap<String, TextEdit>,
    pub(super) photos: Drafts<String>,
    retry: Option<(String, Message)>,
    /// The highlighted row of the @mention list; arrow keys move it, Return or Tab takes it.
    mention_pick: usize,
    creator: Option<Creator>,
    /// The details panel: members, rename and delete.
    details: bool,
    adding: Option<BTreeSet<String>>,
    rename: Option<TextEdit>,
    goal: Option<TextEdit>,
    show_closed: bool,
    confirm_delete: bool,
    error: Option<String>,
    job: Latest<Result<Done, String>>,
}

impl Panel {
    pub(super) fn history_photos(&self) -> impl Iterator<Item = &Attachment> {
        self.messages.iter().rev().flat_map(|m| &m.photos)
    }

    /// Members' messages, for the stream pacer.
    pub(crate) fn reveal_parts(&self) -> impl Iterator<Item = crate::stream_reveal::Part<'_>> {
        let tail = self.messages.len().saturating_sub(8);
        self.messages[tail..].iter().filter(|m| matches!(m.author, Author::Bot { .. }))
            .map(|m| crate::stream_reveal::Part { key: &m.id, text: &m.text, live: false })
    }

    #[cfg(test)]
    pub(crate) fn toggle_picker_for_test(&mut self) {
        if let Some(creator) = &mut self.creator { creator.picking = !creator.picking; }
    }

    #[cfg(test)]
    pub(crate) fn toggle_details_for_test(&mut self) { self.details = !self.details; }

    /// Something above the room list is open: the creator, a room's details or (narrow) a room.
    pub(crate) fn back(&mut self) -> bool {
        if self.creator.take().is_some() { return true; }
        if self.confirm_delete { self.confirm_delete = false; return true; }
        if self.goal.take().is_some() { return true; }
        if self.adding.take().is_some() || self.rename.take().is_some() { return true; }
        if self.details { self.details = false; return true; }
        if self.single_pane.get() && self.room.is_some() { self.leave_room(); return true; }
        false
    }

    fn leave_room(&mut self) {
        if let Some(room) = self.room.take() {
            self.drafts.insert(room, std::mem::take(&mut self.draft));
        }
        self.details = false;
        self.goal = None;
        self.rename = None;
        self.adding = None;
        self.messages.clear();
        self.loaded = false;
        self.visiting = false;
        self.unread_before = None;
        self.show_jump = false;
        self.at_end = Default::default();
        self.seen = None;
        self.confirm_delete = false;
        self.error = None;
    }
}

fn signature(room: &GroupRoom) -> String {
    format!("{}|{}", room.latest.as_ref().map_or("", |l| l.at.as_str()), room.working.join(","))
}

pub(super) fn unread(s: &State, group: &GroupRoom) -> bool {
    !group.closed && group.latest_reply_id.as_deref().is_some_and(|id| s.reply_is_unread(&group.id, id))
}

fn update_unread(s: &mut State, tx: &mut Tx) -> bool {
    let panel = &s.group_chat;
    if !s.show_groups || !s.window_focused || !s.window_actions.visible ||
        s.surfaces.is_open() || (s.work_area && !s.work_area_state.bench.split()) ||
        (s.narrow.get() && (s.sidebar || s.show_team)) ||
        s.phone_host.as_ref().is_some_and(|host| !(host.visible)()) ||
        panel.creator.is_some() || (panel.single_pane.get() && panel.details) {
        s.group_chat.visiting = false;
        return s.group_chat.unread_before.take().is_some();
    }
    let Some(group) = room(s) else { return false };
    if !panel.loaded { return false; }
    let reply = panel.messages.iter().rev().find(|m| matches!(m.author, Author::Bot { .. }));
    // Wait for the same reply in the catalog and the transcript before landing.
    if group.latest_reply_id.as_ref() != reply.map(|m| &m.id) { return false; }
    let opening = !panel.visiting;
    let at_end = panel.at_end.get();
    if unread(s, group) && panel.unread_before.is_none() && (opening || !at_end) {
        let after = s.read_receipts.get(&group.id)
            .and_then(|id| panel.messages.iter().position(|m| &m.id == id))
            .map_or(0, |index| index + 1);
        if let Some(first) = panel.messages[after..].iter().find(|m| matches!(m.author, Author::Bot { .. })) {
            s.group_chat.unread_before = Some(first.id.clone());
            s.group_chat.visiting = true;
            if opening {
                tx.instant();
                tx.scroll_key_to("unread-divider", 16.);
                tx.wake_after(std::time::Duration::from_millis(16));
            }
            return true;
        }
    }
    if at_end && !opening && unread(s, group) && let Some(reply) = reply {
        return s.record_reply_read(group.id.clone(), reply.id.clone());
    }
    s.group_chat.visiting = true;
    false
}

/// Applies finished requests and rereads the open room when the catalog says it changed.
pub(crate) fn poll(s: &mut State, tx: &mut Tx) -> bool {
    let mut changed = s.group_chat.photos.poll(&s.host);
    if let Some(result) = s.group_chat.job.take() {
        changed = true;
        match result {
            Ok(Done::Read(room, messages)) if s.group_chat.room.as_ref() == Some(&room) => {
                // Members' new messages flow in; the first read of a room shows as it is.
                if s.group_chat.loaded {
                    for message in &messages {
                        if matches!(message.author, Author::Bot { .. })
                            && !s.group_chat.messages.iter().any(|old| old.id == message.id) {
                            s.stream_reveal.arrive_whole(&message.id);
                        }
                    }
                }
                s.group_chat.messages = messages;
                s.group_chat.loaded = true;
                s.group_chat.error = None;
            }
            Ok(Done::Read(..)) => {}
            Ok(Done::Opened(room)) => {
                s.group_chat.creator = None;
                open(s, room);
            }
            Ok(Done::Posted(room, post)) => {
                let panel = &mut s.group_chat;
                if panel.reply_targets.get(&room) == post.reply_to_id.as_ref() {
                    panel.reply_targets.remove(&room);
                }
                panel.photos.forget_sent(&room, &post.photos);
                panel.retry = None;
                if panel.room.as_ref() == Some(&room) {
                    if panel.draft.text.trim() == post.text {
                        panel.draft = TextEdit::default();
                        panel.draft.focused = true;
                    }
                    panel.messages.push(post);
                    panel.seen = None;
                } else if panel.drafts.get(&room).is_some_and(|d| d.text.trim() == post.text) {
                    panel.drafts.remove(&room);
                }
            }
            Ok(Done::Saved) => {
                s.group_chat.seen = None;
                s.group_chat.adding = None;
                s.group_chat.rename = None;
            }
            Ok(Done::GoalSaved(id)) => {
                if s.group_chat.room.as_ref() == Some(&id) { s.group_chat.goal = None; }
            }
            Ok(Done::Deleted) => {
                s.group_chat.leave_room();
                s.group_chat.details = false;
            }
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
    changed |= update_unread(s, tx);
    changed
}

fn run(s: &mut State, body: Value, done: impl FnOnce(Value) -> Result<Done, String> + Send + 'static) {
    let client = s.surfaces.client.clone();
    if let Some(wake) = &s.wake { s.group_chat.job.set_waker(wake.clone()); }
    s.group_chat.error = None;
    s.group_chat.job.request((), move |_| client.groups::<Value>(body).and_then(done));
}

fn read(s: &mut State, id: String) {
    // The unread boundary can precede the default page. Keep the divider mounted on refresh.
    let history = s.group_chat.unread_before.is_some() || room(s).is_some_and(|g| unread(s, g));
    run(s, json!({"action": "read", "id": id, "includeHistory": history}), move |value| {
        let transcript: Transcript = serde_json::from_value(value).map_err(|e| e.to_string())?;
        Ok(Done::Read(id, transcript.messages))
    });
}

fn open(s: &mut State, id: String) {
    let panel = &mut s.group_chat;
    if panel.room.as_ref() != Some(&id) {
        panel.leave_room();
        panel.draft = panel.drafts.remove(&id).unwrap_or_default();
        panel.room = Some(id);
    }
    panel.creator = None;
    panel.adding = None;
    panel.rename = None;
}

fn send(s: &mut State, tx: &mut Tx) {
    tx.focus_when_shown("group-input", false);
    let found = suggestions(s);
    if !found.is_empty() {
        let pick = s.group_chat.mention_pick.min(found.len() - 1);
        complete(s, &found[pick].1);
        return;
    }
    let Some(id) = room(s).filter(|room| !room.closed).map(|room| room.id.clone()) else { return };
    let text = s.group_chat.draft.text.trim().to_owned();
    if !s.can_chat || s.group_chat.job.is_pending() { return; }
    let panel = &mut s.group_chat;
    let reply = panel.reply_targets.get(&id).cloned();
    if !panel.photos.entries(&id).is_empty() {
        if !panel.photos.all_ready(&id) { return; }
        let photos: Vec<_> = panel.photos.entries(&id).iter().filter_map(|entry| match &entry.status {
            DraftStatus::Ready(file) => Some(file.clone()),
            _ => None,
        }).collect();
        let message_id = panel.retry.as_ref()
            .filter(|(room, m)| room == &id && m.photos == photos && m.text == text && m.reply_to_id == reply)
            .map(|(_, m)| m.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let body = json!({"action": "postPhotos", "id": id, "text": text, "messageId": message_id, "replyToId": reply,
            "photos": photos.iter().map(|p| &p.id).collect::<Vec<_>>()});
        let post = Message { id: message_id, author: Author::User, photos, text, reply_to_id: reply, mentions_owner: false, awaiting_reply_until_ms: None, created_at: String::new() };
        panel.retry = Some((id.clone(), post.clone()));
        run(s, body, move |_| Ok(Done::Posted(id, post)));
        return;
    }
    if text.is_empty() { return; }
    s.group_chat.draft = TextEdit::default();
    s.group_chat.draft.focused = true;
    let message_id = uuid::Uuid::new_v4().to_string();
    // Show the post at once; the reread replaces it with the saved one.
    s.group_chat.reply_targets.remove(&id);
    s.group_chat.messages.push(Message {
        id: message_id.clone(), author: Author::User, photos: vec![], text: text.clone(),
        reply_to_id: reply.clone(), mentions_owner: false, awaiting_reply_until_ms: None, created_at: String::new(),
    });
    run(s, json!({"action": "post", "id": id, "text": text, "messageId": message_id, "replyToId": reply}), |_| Ok(Done::Saved));
}

fn update(s: &mut State, change: Value) {
    let Some(id) = s.group_chat.room.clone() else { return };
    let mut body = json!({"action": "update", "id": id});
    if let (Some(body), Some(change)) = (body.as_object_mut(), change.as_object()) {
        body.extend(change.clone());
    }
    run(s, body, |_| Ok(Done::Saved));
}

/// A chat needs one persona or project bot; Tot alone is just Tot chat.
fn ready_to_create(creator: &Creator) -> bool {
    creator.members.iter().any(|id| id != TOT)
}

fn create(s: &mut State) {
    let Some(creator) = &s.group_chat.creator else { return };
    if !ready_to_create(creator) || s.group_chat.job.is_pending() { return; }
    let members = creator.members.iter().cloned().collect::<Vec<_>>();
    let name = creator.name.text.trim().to_owned();
    let project = creator.project.clone();
    let goal = creator.goal.text.trim().to_owned();
    run(s, json!({"action": "create", "name": name, "goal": goal, "memberIds": members, "projectBotId": project}), |value| {
        value.get("id").and_then(Value::as_str).map(|id| Done::Opened(id.to_owned()))
            .ok_or_else(|| "The chat was not created.".into())
    });
}

/// Opens Chats for a project: its most recent chat, or a new chat about it.
#[cfg(test)]
pub(crate) fn open_for_project(s: &mut State, bot: &str) {
    let latest = s.catalog.groups.iter().filter(|room| room.project.as_ref().is_some_and(|p| p.id == bot))
        .max_by(|a, b| a.updated_at.cmp(&b.updated_at)).map(|room| room.id.clone());
    s.open_groups();
    s.group_chat.details = false;
    match latest {
        Some(id) => open(s, id),
        None => {
            s.group_chat.leave_room();
            s.group_chat.creator = Some(Creator {
                members: BTreeSet::from([bot.to_owned()]), project: Some(bot.to_owned()), ..Creator::default()
            });
        }
    }
}

fn room(s: &State) -> Option<&GroupRoom> {
    let id = s.group_chat.room.as_ref()?;
    s.catalog.groups.iter().find(|room| &room.id == id)
}

/// Everyone who could be in a chat: Tot, personas, then project bots.
fn candidates(s: &State) -> Vec<(String, String, &'static str)> {
    std::iter::once((TOT.to_owned(), "Tot".to_owned(), "Your lead"))
        .chain(s.catalog.personas.iter().map(|p| (p.id.clone(), p.name.clone(), "Persona")))
        .chain(s.catalog.project_bots.iter().map(|p| (p.id.clone(), p.name.clone(), "Project bot")))
        .collect()
}

fn kind_of(s: &State, id: &str) -> &'static str {
    if id == TOT { return "Your lead"; }
    if s.catalog.project_bots.iter().any(|p| p.id == id) { "Project bot" } else { "Persona" }
}

/// The `@word` being typed at the end of the draft, if any.
fn mention_query(draft: &str) -> Option<(usize, &str)> {
    let at = draft.rfind('@')?;
    if at > 0 && !draft[..at].ends_with(|c: char| c.is_whitespace() || "([{\"'".contains(c)) { return None; }
    let query = &draft[at + 1..];
    if query.contains('\n') || query.chars().count() > 40 { return None; }
    Some((at, query))
}

/// Every finished `@Name` in `text` that names a member (longest name first) or everyone:
/// (byte range including the `@`, member id).
fn mention_ranges(text: &str, members: &[(String, String)]) -> Vec<(std::ops::Range<usize>, String)> {
    let mut names = members.iter().map(|(id, name)| (id.as_str(), name.as_str()))
        .chain([("everyone", "everyone"), ("everyone", "all")]).collect::<Vec<_>>();
    names.sort_by_key(|(_, name)| std::cmp::Reverse(name.len()));
    let lower = text.to_lowercase();
    let mut out = Vec::new();
    for (at, _) in text.match_indices('@') {
        if at > 0 && !text[..at].ends_with(|c: char| c.is_whitespace() || "([{\"'".contains(c)) { continue; }
        // Lowercasing can shift byte offsets for some scripts; only trust aligned text.
        if lower.len() != text.len() { break; }
        let rest = &lower[at + 1..];
        let hit = names.iter().find(|(_, name)| {
            let name = name.to_lowercase();
            rest.starts_with(&name) && !rest[name.len()..].starts_with(|c: char| c.is_alphanumeric() || c == '_' || c == '-')
        });
        if let Some((id, name)) = hit { out.push((at..at + 1 + name.len(), (*id).to_owned())); }
    }
    out
}

fn room_names(s: &State, room: &GroupRoom) -> Vec<(String, String)> {
    room.members.iter().map(|m| (m.id.clone(), m.name.clone()))
        .chain(std::iter::once((TOT.to_owned(), member_name(s, TOT)))).collect()
}

/// A mention's chip: accent text on a soft accent pill.
fn chip_span(range: std::ops::Range<usize>, c: &Colors) -> rune::Span {
    rune::Span::new(range.start, range.end).color(c.accent).weight(600.).bg(c.accent.alpha(0.14), 3.)
}

/// Rewrites `@Name` mentions as `tot-mention:` links so the message renders them as chips.
fn link_mentions(text: &str, names: &[(String, String)]) -> String {
    let mut out = String::with_capacity(text.len() + 32);
    let mut last = 0;
    for (range, id) in mention_ranges(text, names) {
        out.push_str(&text[last..range.start]);
        out.push_str(&format!("[{}](tot-mention:{})", &text[range.clone()], id));
        last = range.end;
    }
    out.push_str(&text[last..]);
    out
}

/// Members whose name continues the `@` being typed: (id, name).
fn suggestions(s: &State) -> Vec<(String, String)> {
    let Some(room) = room(s) else { return Vec::new() };
    let Some((_, query)) = mention_query(&s.group_chat.draft.text) else { return Vec::new() };
    let q = query.to_lowercase();
    let mut found = room.members.iter()
        .filter(|m| m.name.to_lowercase().starts_with(&q) && !m.name.eq_ignore_ascii_case(query.trim_end()))
        .map(|m| (m.id.clone(), m.name.clone()))
        .collect::<Vec<_>>();
    if "everyone".starts_with(&q) && q != "everyone" { found.push(("everyone".into(), "everyone".into())); }
    // A finished mention followed by a space is not a query any more.
    if query.ends_with(' ') && found.is_empty() { return Vec::new(); }
    found
}

fn complete(s: &mut State, name: &str) {
    let draft = s.group_chat.draft.text.clone();
    let Some((at, _)) = mention_query(&draft) else { return };
    s.group_chat.draft = TextEdit::new(format!("{}@{name} ", &draft[..at]));
    s.group_chat.mention_pick = 0;
}

/// Up and Down move through the open @mention list; Tab takes the highlighted name.
fn mention_key(s: &mut State, ev: &rune::KeyEvent, tx: &mut Tx) -> bool {
    if ev.mods.cmd || ev.mods.ctrl || ev.mods.alt || ev.mods.logo || ev.mods.shift { return false; }
    let found = suggestions(s);
    if found.is_empty() { return false; }
    let count = found.len();
    let current = s.group_chat.mention_pick.min(count - 1);
    match ev.key {
        rune::Key::Down | rune::Key::Up => {
            let next = if ev.key == rune::Key::Down { (current + 1) % count } else { (current + count - 1) % count };
            s.group_chat.mention_pick = next;
            tx.scroll_into_view_in("group-mentions", format!("group-suggest/{}", found[next].0));
            true
        }
        // Taking a name stays in the composer: Return here never reaches submit.
        rune::Key::Tab | rune::Key::Enter => {
            complete(s, &found[current].1);
            tx.focus("group-input", false);
            true
        }
        _ => false,
    }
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

fn icon_button(key: &str, name: &str, icon: &'static rune::Icon, c: &Colors) -> El {
    el().key(key).size(30., 30.).center().radius(7.).continuous_corners().hover_fill(c.hover)
        .role("button").label(name).help(name).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .no_window_drag().child(glyph(icon, 15., c.secondary).a11y_hidden())
}

fn quiet_button(key: &str, name: &str, tone: Color, c: &Colors) -> El {
    row().key(key).h(30.).px(10.).items_center().radius(7.).continuous_corners().hover_fill(c.hover)
        .role("button").label(name).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .child(label(name, SECTION, tone))
}

fn primary_button(key: &str, name: &str, ready: bool, c: &Colors) -> El {
    let button = row().key(key).h(32.).px(14.).items_center().radius(8.).continuous_corners()
        .fill(if ready { c.accent } else { c.well }).role("button").label(name).focusable(true)
        .press_on_return().disabled(!ready)
        .child(label(name, SECTION, if ready { c.card } else { c.muted }));
    if ready { button.cursor(Cursor::Pointer) } else { button }
}

fn faces(s: &State, room: &GroupRoom, size: f32, c: &Colors) -> El {
    let shown = room.members.len().min(3);
    let ring = 2.;
    let step = size * 0.62;
    let mut stack = el().w(size + 2. * ring + shown.saturating_sub(1) as f32 * step).h(size + 2. * ring);
    // Later faces sit under earlier ones, so the first (Tot) leads.
    for (i, member) in room.members.iter().take(3).enumerate().rev() {
        stack = stack.child(el().size(size + 2. * ring, size + 2. * ring).center().radius(size / 2. + ring)
            .fill(c.panel).absolute(i as f32 * step, 0.)
            .child(member_mark(s, &member.id, &member.name, size, c)));
    }
    stack.a11y_hidden()
}

/// One icon per chat: the project's for a project chat, otherwise the chat's own monogram.
fn room_mark(s: &State, room: &GroupRoom, size: f32, c: &Colors) -> El {
    match &room.project {
        Some(project) => member_mark(s, &project.id, &project.name, size, c),
        None => identity_mark(&room.name, None, None, size, c),
    }.a11y_hidden()
}

pub(super) fn header(c: &Colors) -> El {
    row().w_full().min_h(52.).pr(12.).pl(12.).gap(8.).items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
}

fn when(at: &str, now: i64) -> String {
    if at.is_empty() { return "now".into(); }
    crate::work_area_project::models::relative_time(at, now)
}

/// The room list: every chat, most active first, with who is replying.
fn room_list(s: &State, c: &Colors) -> El {
    let now = crate::work_area_project::models::now_secs();
    let header = row().w_full().min_h(52.).pr(10.).pl(16.)
        .gap(8.).items_center().border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(label("Chats", LABEL, c.text).grow(1.))
        .child(icon_button("group-new", "New chat", &PLUS, c).on_press_tx(|s: &mut State, tx: &mut Tx| {
            s.group_chat.creator = Some(Creator::default());
            tx.focus_when_shown("group-create-name", true);
        }));
    let mut rooms = s.catalog.groups.iter().collect::<Vec<_>>();
    rooms.sort_by(|a, b| (a.closed, a.working.is_empty(), &b.updated_at).cmp(&(b.closed, b.working.is_empty(), &a.updated_at)));
    let mut list = col().w_full().px(8.).py(8.).gap(2.);
    if rooms.is_empty() {
        list = list.child(label("No chats yet", META, c.muted).px(8.).pt(10.));
    }
    let closed_count = rooms.iter().filter(|room| room.closed).count();
    let mut closed_header = false;
    for room in rooms {
        if room.closed && !closed_header {
            closed_header = true;
            let open = s.group_chat.show_closed;
            list = list.child(quiet_button("group-closed", &format!("{} closed chats ({closed_count})", if open { "Hide" } else { "Show" }), c.secondary, c)
                .expanded(open).on_press(|s: &mut State| s.group_chat.show_closed = !s.group_chat.show_closed));
            if !open { break; }
        }
        let id = room.id.clone();
        let selected = s.group_chat.room.as_ref() == Some(&room.id) && s.group_chat.creator.is_none();
        let line = if room.working.is_empty() {
            let text = room.latest.as_ref().map_or_else(
                || room.members.iter().map(|m| m.name.as_str()).collect::<Vec<_>>().join(", "),
                |latest| format!("{}: {}", latest.author, latest.text.lines().next().unwrap_or("")));
            label(&text, META, c.muted).w_full().min_w(0.).max_lines(1)
        } else {
            let who = room.working.iter().map(|id| member_name(s, id)).collect::<Vec<_>>().join(", ");
            row().w_full().gap(5.).items_center().min_w(0.)
                .child(activity::working_glyph(&s.activity, 10., 11., "Working"))
                .child(label(&format!("{who} replying…"), META, c.working).min_w(0.).max_lines(1))
        };
        let mut heading = row().w_full().gap(6.).items_center()
            .child(label(&room.name, NAV, c.text).shrink().min_w(0.).max_lines(1))
            .child(el().grow(1.));
        if unread(s, room) {
            heading = heading.child(el().key(format!("group-unread/{}", room.id)).size(6., 6.).radius(3.)
                .fill(c.accent.alpha(0.85)).role("image").label("Unread replies"));
        }
        if let Some(latest) = &room.latest {
            heading = heading.child(label(&when(&latest.at, now), META, c.muted));
        }
        let row_el = row().key(format!("group/{}", room.id)).w_full().min_h(52.).px(8.).py(7.).gap(10.)
            .items_center().radius(9.).hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return()
            .role("button").label(format!("Open chat {}", room.name))
            .child(room_mark(s, room, 34., c))
            .child(col().grow(1.).shrink().min_w(0.).gap(2.).child(heading).child(line))
            .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                open(s, id.clone());
                tx.focus_when_shown("group-input", true);
            });
        list = list.child(if selected { selected_fill(row_el, c) } else { row_el });
    }
    col().key("group-list").w_full().h_full().min_h(0.)
        .child(header)
        .child(col().w_full().grow(1.).min_h(0.).scroll(ScrollSpec { stick_bottom: false }).child(list))
}

pub(crate) struct BackOrigin {
    details: bool,
    room: Option<String>,
}

pub(crate) fn back_origin(s: &State) -> Option<BackOrigin> {
    s.show_groups.then(|| BackOrigin {
        details: s.group_chat.details,
        room: s.group_chat.room.clone(),
    })
}

fn room_list_return_key(s: &State, id: &str) -> String {
    match s.catalog.groups.iter().find(|room| room.id == id) {
        Some(room) if !room.closed || s.group_chat.show_closed => format!("group/{id}"),
        Some(_) => "group-closed".into(),
        None => "group-new".into(),
    }
}

pub(crate) fn restore_back_focus(s: &State, origin: BackOrigin, tx: &mut Tx) {
    let key = if !s.show_groups {
        if s.embedded { "open-channels" }
        else if s.narrow.get() || s.rail_hidden { "sidebar-toggle" }
        else { "open-groups" }.into()
    } else if origin.details && !s.group_chat.details && origin.room == s.group_chat.room {
        "group-details".into()
    } else if let Some(id) = origin.room.filter(|_| s.group_chat.room.is_none()) {
        room_list_return_key(s, &id)
    } else {
        return;
    };
    tx.focus_when_shown(key, tx.by_keys());
}

fn back_button(c: &Colors, touch: bool) -> El {
    back_control("group-back", "Chats", "Back to chats", if touch { 44. } else { WORKER_BACK_H }, c)
        .on_press_tx(|s: &mut State, tx: &mut Tx| {
            let room = s.group_chat.room.clone();
            s.group_chat.back();
            let focus = room.filter(|_| s.group_chat.room.is_none())
                .map_or_else(|| "group-new".into(), |id| room_list_return_key(s, &id));
            tx.focus_when_shown(focus, tx.by_keys());
        })
}

fn creator_view(s: &State, creator: &Creator, c: &Colors, narrow: bool) -> El {
    let busy = s.group_chat.job.is_pending();
    let mut choices = list_well(col(), c, 12.).w_full().padding(4.).gap(2.);
    for (id, name, kind) in candidates(s) {
        let on = creator.members.contains(&id);
        let key = id.clone();
        choices = choices.child(member_toggle(s, &key, &name, kind, on, c,
            move |s: &mut State| {
                if let Some(creator) = &mut s.group_chat.creator && !creator.members.remove(&id) {
                    creator.members.insert(id.clone());
                }
            }));
    }
    let picker = project_picker(s, creator, c);
    let ready = ready_to_create(creator) && !busy;
    let mut create_button = primary_button("group-create", "Create", ready, c);
    if ready { create_button = create_button.on_press(create); }
    let body = col().w_full().max_w(560.).gap(12.)
        .child(well(row(), c, 9.).w_full().px(12.).h(40.).items_center().child(
            text_input(&creator.name, NAV_ITEM).w_full().key("group-create-name").label("Chat name")
                .color(c.text).placeholder("Chat name", c.muted).max_len(60)
                .on_edit(|s: &mut State| &mut s.group_chat.creator.get_or_insert_default().name)
                .on_submit(|s: &mut State, _| create(s))))
        .child(well(col(), c, 9.).w_full().px(12.).py(10.).child(rune::auto_grow(
            text_input(&creator.goal, NAV_ITEM).w_full().wrap_anywhere().key("group-create-goal")
                .label("Chat goal").color(c.text).placeholder("What should this group accomplish? (optional)", c.muted)
                .max_len(500).on_edit(|s: &mut State| &mut s.group_chat.creator.get_or_insert_default().goal), 1, 4)))
        .child(picker)
        .child(label("Members", SECTION, c.muted).pt(4.))
        .child(choices)
        .children(s.group_chat.error.as_ref().map(|e| label(e, META, c.error).wrap().role("alert")));
    let mut header = header(c);
    if narrow { header = header.child(back_button(c, s.embedded)); }
    col().key("group-creator").w_full().h_full().min_h(0.)
        .child(header.child(label("New chat", LABEL, c.text).grow(1.)).child(create_button))
        .child(col().w_full().grow(1.).min_h(0.).px(16.).pt(14.).pb(24.).items_center()
            .scroll(ScrollSpec { stick_bottom: false }).child(body))
}

/// The project a chat is about: one field that opens into the project list.
fn project_picker(s: &State, creator: &Creator, c: &Colors) -> El {
    let chosen = creator.project.as_ref().and_then(|id| s.catalog.project_bots.iter().find(|p| &p.id == id));
    let open = creator.picking;
    let field = well(row(), c, 9.).key("group-about-pick").w_full().h(40.).px(10.).gap(10.).items_center()
        .cursor(Cursor::Pointer).hover_fill(c.hover).role("button").focusable(true).press_on_return().expanded(open)
        .label(format!("Project: {}", chosen.map_or("none", |p| p.name.as_str())))
        .child(label("Project", NAV_ITEM, c.muted).w(64.).a11y_hidden())
        .child(match chosen {
            Some(p) => member_mark(s, &p.id, &p.name, 22., c),
            None => el().size(22., 22.).center().child(glyph(&crate::hugeicons::FOLDER, 15., c.muted)),
        }.a11y_hidden())
        .child(label(chosen.map_or("No project", |p| p.name.as_str()), NAV_ITEM, if chosen.is_some() { c.text } else { c.muted })
            .grow(1.).min_w(0.).max_lines(1).a11y_hidden())
        .child(glyph(if open { &crate::hugeicons::CHEVRON_UP } else { &crate::hugeicons::CHEVRON_DOWN }, 14., c.muted).a11y_hidden())
        .on_press(|s: &mut State| if let Some(creator) = &mut s.group_chat.creator { creator.picking = !creator.picking; });
    if !open { return field; }
    let mut ranked = s.catalog.project_bots.iter().collect::<Vec<_>>();
    ranked.sort_by_key(|a| std::cmp::Reverse(a.last_activity_at_ms));
    let option = |key: String, name: &str, mark: El, on: bool| row().key(key).w_full().h(36.).px(8.).gap(10.).items_center()
        .radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return()
        .role("option").checked(on).label(name.to_owned())
        .child(mark.a11y_hidden())
        .child(label(name, NAV_ITEM, if on { c.text } else { c.secondary }).grow(1.).min_w(0.).max_lines(1).a11y_hidden())
        .children(on.then(|| glyph(&icons::CHECK, 13., c.accent).a11y_hidden()));
    let mut list = col().w_full().gap(1.)
        .child(option("group-about/none".into(), "No project",
            el().size(22., 22.).center().child(glyph(&crate::hugeicons::FOLDER, 15., c.muted)), chosen.is_none())
            .on_press(|s: &mut State| if let Some(creator) = &mut s.group_chat.creator {
                creator.project = None;
                creator.picking = false;
            }));
    for p in ranked {
        let id = p.id.clone();
        list = list.child(option(format!("group-about/{}", p.id), &p.name, member_mark(s, &p.id, &p.name, 22., c),
            chosen.is_some_and(|c| c.id == p.id))
            .on_press(move |s: &mut State| if let Some(creator) = &mut s.group_chat.creator {
                creator.project = Some(id.clone());
                creator.members.insert(id.clone());
                creator.picking = false;
            }));
    }
    col().w_full().gap(6.).child(field)
        .child(list_well(col(), c, 10.).w_full().max_h(264.).padding(4.).role("listbox")
            .scroll(ScrollSpec { stick_bottom: false }).child(list))
}

fn member_toggle(
    s: &State, id: &str, name: &str, kind: &str, on: bool, c: &Colors,
    toggle: impl Fn(&mut State) + 'static,
) -> El {
    row().key(format!("group-member/{id}")).w_full().min_h(44.).px(10.).gap(10.).items_center()
        .radius(8.).hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return()
        .role("checkbox").checked(on).label(format!("{name}, {kind}"))
        .child(member_mark(s, id, name, 26., c))
        .child(col().grow(1.).min_w(0.).gap(1.)
            .child(label(name, LABEL, c.text).max_lines(1))
            .child(label(kind, META, c.muted).max_lines(1)))
        .child(el().size(18., 18.).radius(5.).center().border(1.5, if on { c.accent } else { c.secondary.alpha(0.55) })
            .fill(if on { c.accent } else { c.card.alpha(0.) })
            .children(on.then(|| glyph(&icons::CHECK, 11., c.card))))
        .on_press(toggle)
}

/// One message line in the room: avatar, name and time open a run of messages from one author.
fn message_view(s: &State, message: &Message, previous: Option<&Message>, room: &GroupRoom, now: i64, c: &Colors, width: f32) -> El {
    if let Author::System = message.author {
        return row().w_full().justify_center().py(4.)
            .child(label(&message.text, META, c.muted).wrap().max_w(520.));
    }
    let stamp = |m: &Message| crate::work_area_project::models::parse_timestamp(&m.created_at);
    let continued = previous.is_some_and(|p| p.author == message.author &&
        match (stamp(p), stamp(message)) { (Some(a), Some(b)) => b - a < GROUP_SECONDS, _ => message.created_at.is_empty() });
    let reply = message.reply_to_id.as_ref().and_then(|id| s.group_chat.messages.iter().find(|m| &m.id == id))
        .and_then(quote)
        .map(|preview| label(&preview, META, c.muted)
            .wrap_anywhere().max_lines(2).shrink().min_w(0.).help(preview));
    let Author::Bot { id, name } = &message.author else {
        let chips = mention_ranges(&message.text, &room_names(s, room)).into_iter()
            .map(|(range, _)| chip_span(range, c)).collect::<Vec<_>>();
        let content = label(&message.text, thread_font(s, BUBBLE_BODY), c.prose).spans(chips)
            .wrap_anywhere().selectable(true).max_w(544.);
        let bubble = message_bubble(col(), false, c).key(format!("group-bubble/{}", message.id))
            .max_w(572.).shrink().items_start().gap(6.).children(reply)
            .children((!message.photos.is_empty()).then(|| composer_files::sent_files(
                s, &format!("group/{}", message.id), &message.photos, (width - 120.).clamp(64., 544.), true, c)))
            .children((!message.text.is_empty()).then_some(content));
        return row().w_full().justify_end().pl(46.).pt(if continued { 0. } else { 6. })
            .help(when(&message.created_at, now)).child(bubble);
    };
    let body = message_body(s, message, c);
    let target = message.id.clone();
    let room_id = room.id.clone();
    let action = (s.can_chat && !room.closed).then(|| {
        quiet_button(&format!("group-reply/{target}"), if message.mentions_owner { "Reply to mention" } else { "Reply" },
            if message.mentions_owner || message.waiting(now) { c.accent } else { c.muted }, c)
            .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                s.group_chat.reply_targets.insert(room_id.clone(), target.clone());
                tx.focus_when_shown("group-input", true);
            })
    });
    if continued && !message.mentions_owner {
        return row().w_full().pl(46.).child(col().grow(1.).min_w(0.).children(reply).child(body).children(action));
    }
    let name = room.members.iter().find(|m| &m.id == id).map_or(name, |m| &m.name);
    let avatar = member_mark(s, id, name, 34., c);
    row().w_full().gap(12.).items_start().pt(6.)
        .child(el().size(34., 34.).child(avatar))
        .child(col().grow(1.).shrink().min_w(0.).gap(2.)
            .child(row().gap(8.).items_center()
                .child(label(name, LABEL, c.text))
                .child(label(&when(&message.created_at, now), META, c.muted)).children(action))
            .children(reply).child(body))
}

/// A member's words as Markdown, flowing in while the stream pacer reveals them.
fn message_body(s: &State, message: &Message, c: &Colors) -> El {
    let names = room(s).map(|room| room_names(s, room)).unwrap_or_default();
    let paced = s.stream_reveal.shown(&message.id);
    let text = paced_slice(&message.text, &message.text, paced);
    let accent = c.accent;
    let body = thread_font(s, BUBBLE_BODY);
    rune::memo::memo(format!("group-body/{}", message.id), (text, c.dark, paced.is_some(), names.len(), body.family), || {
        let linked = link_mentions(text, &names);
        let markdown = rune_kit::Markdown::new(linked).wrap_anywhere(true).autolink(true).selectable(true)
            .link_style(move |href| href.starts_with("tot-mention:").then(|| (
                rune::Span::new(0, 0).color(accent).weight(600.).bg(accent.alpha(0.14), 3.),
                rune::LinkPaint::new().bg(accent.alpha(0.22)),
            )))
            .on_link_tx(|s: &mut State, target, tx| {
                if target.starts_with("tot-mention:") { return; }
                if let crate::ChatLink::System(url) = s.route_chat_link(target) { let _ = tx.open_url(&url); }
            });
        let markdown = if paced.is_some() { markdown.streaming(true).reveal(WORD_FADE) } else { markdown };
        render_reply(markdown, text, &prose_style(c, body), c.dark).w_full()
    })
}

fn add_photos(s: &mut State, room: String, paths: &[std::path::PathBuf]) {
    if !s.can_chat { return; }
    let images: Vec<_> = paths.iter().filter(|p| crate::host::attachment_mime(
        p.to_str().unwrap_or_default()).starts_with("image/")).cloned().collect();
    let note = s.group_chat.photos.add(room.clone(), &images, &s.host, s.wake.as_ref());
    if s.group_chat.room.as_ref() == Some(&room) {
        s.group_chat.error = note.or_else(|| (images.len() != paths.len())
            .then(|| "Choose PNG, JPEG, GIF or WebP photos.".into()));
    }
}

fn attach_button(c: &Colors) -> El {
    composer_chrome::attach("group-attach", "Attach photos", c).press_on_return()
        .on_press_tx(|s: &mut State, tx| {
            let Some(room) = s.group_chat.room.clone() else { return };
            let options = rune::FileDialogOptions {
                title: "Attach photos".into(),
                filters: vec![("Photos".into(), ["png", "jpg", "jpeg", "gif", "webp"].map(String::from).to_vec())],
                ..Default::default()
            };
            tx.open_files(options, move |s: &mut State, result, _| match result {
                Ok(Some(paths)) => add_photos(s, room, &paths),
                Ok(None) => {}
                Err(error) => s.group_chat.error = Some(error.to_string()),
            });
        })
}

fn composer(s: &State, room: &GroupRoom, c: &Colors, width: f32, now: i64) -> El {
    let panel = &s.group_chat;
    let has_photos = !panel.photos.entries(&room.id).is_empty();
    let has_text = !panel.draft.text.trim().is_empty();
    let can_send = s.can_chat && !panel.job.is_pending()
        && if has_photos { panel.photos.all_ready(&room.id) } else { has_text };
    let found = suggestions(s);
    let mut stack = col().w_full().gap(6.);
    if let Some(id) = panel.reply_targets.get(&room.id) {
        let room_id = room.id.clone();
        let preview = panel.messages.iter().find(|m| &m.id == id)
            .and_then(quote).unwrap_or_else(|| "↳ Earlier message".into());
        stack = stack.child(row().w_full().items_center().gap(6.)
            .child(label(&preview, META, c.secondary).wrap_anywhere().max_lines(2).grow(1.).min_w(0.).help(preview))
            .child(icon_button("group-cancel-reply", "Cancel reply", &crate::hugeicons::CANCEL, c)
                .on_press(move |s: &mut State| { s.group_chat.reply_targets.remove(&room_id); })));
    }
    if !found.is_empty() {
        let mut list = list_well(col(), c, 10.).key("group-mentions").w_full().max_w(360.).padding(4.).gap(1.)
            .role("listbox").label("People to mention");
        let picked = panel.mention_pick.min(found.len() - 1);
        for (i, (id, name)) in found.iter().enumerate() {
            let pick = name.clone();
            let mut item = row().key(format!("group-suggest/{id}")).w_full().h(34.).px(8.).gap(8.).items_center()
                .radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer).role("option").label(format!("Mention {name}"))
                .focusable(true).press_on_return()
                .child(if id == "everyone" { glyph(&icons::PERSONAS, 16., c.secondary) } else { member_mark(s, id, name, 20., c) })
                .child(label(name, NAV_ITEM, c.text).max_lines(1).shrink().min_w(0.))
                // Two members can share a name (Tot and a project bot called Tot); the kind tells them apart.
                .child(label(if id == "everyone" { "All members" } else { kind_of(s, id) }, META, c.muted).max_lines(1))
                .child(el().grow(1.))
                .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                    complete(s, &pick);
                    tx.focus_when_shown("group-input", true);
                });
            if i == picked { item = item.fill(c.well_hover).checked(true).child(label("Enter", META, c.muted)); }
            list = list.child(item);
        }
        stack = stack.child(list);
    }
    // Share the conversation composer chrome. Drafts, mention picking and photos remain room-scoped.
    let send_button = (has_text || has_photos || s.embedded || cfg!(target_os = "ios")).then(|| {
        composer_chrome::send("group-send", "group-send-face", "Send message", can_send, false, c)
            .on_press_tx(send)
    });
    let mut waiting = panel.messages.iter().rev().take_while(|m| !matches!(m.author, Author::User))
        .filter(|m| m.waiting(now)).filter_map(|m| match &m.author {
            Author::Bot { name, .. } => Some(name), _ => None,
        });
    let prompt = match (panel.reply_targets.get(&room.id), waiting.next(), waiting.next()) {
        (None, Some(name), None) => format!("Reply to {name} or @mention someone"),
        (None, Some(_), Some(_)) => "Choose Reply or @mention someone".into(),
        _ => format!("Message {}", room.name),
    };
    let field = text_input(&panel.draft, thread_font(s, BODY)).w_full().wrap_anywhere()
        .key("group-input").label(prompt.clone()).color(c.text).placeholder(prompt, c.muted).max_len(20_000)
        .spans(mention_ranges(&panel.draft.text, &room_names(s, room)).into_iter()
            .map(|(range, _)| chip_span(range, c)).collect::<Vec<_>>())
        .on_edit(|s: &mut State| &mut s.group_chat.draft)
        .on_input_change(|s: &mut State, _| super::automatic_period(&mut s.group_chat.draft, &mut s.previous_space))
        .on_input_paste(|s: &mut State, content, _| {
            if s.can_chat && let Some(image) = content.image() && let Some(id) = s.group_chat.room.clone() {
                s.group_chat.error = s.group_chat.photos.add_png(id, "Pasted image.png", image.png(), &s.host, s.wake.as_ref());
                return content.text().is_empty();
            }
            false
        })
        .on_input_key(mention_key)
        .on_submit(send);
    let input = composer_chrome::input_row("group-composer-input-row", Some(attach_button(c)))
        .child(composer_chrome::editor("group-composer-text-viewport", field, false, s.narrow.get()))
        .children(send_button.as_ref().map(|_| el().size(44., 44.).a11y_hidden()))
        .children(send_button.map(|button| button.pin(None, None, Some(4.), Some(0.))));
    stack.on_drop_files(|s: &mut State, paths, tx| {
            if let Some(room) = s.group_chat.room.clone() { add_photos(s, room, paths); }
            tx.focus("group-input", false);
        })
        .child(composer_chrome::shell("group-composer", false, c).w_full()
            .on_background_press_tx(|_: &mut State, tx: &mut Tx| tx.focus("group-input", false))
            .children(composer_files::draft_strip(s, c, (width - 32.).clamp(1., CHAT_COLUMN_MAX)))
            .child(input))
}

fn room_view(s: &State, room: &GroupRoom, c: &Colors, narrow: bool, width: f32) -> El {
    let panel = &s.group_chat;
    let now = crate::work_area_project::models::now_secs();
    let people = format!("{} {}", room.members.len(), if room.members.len() == 1 { "member" } else { "members" });
    let mut header = header(c);
    if narrow { header = header.child(back_button(c, s.embedded)); }
    let details = row().key("group-details").h(28.).px(9.).gap(6.).items_center().radius(8.).no_window_drag()
        .continuous_corners().fill(c.raised).border_gradient(1., c.edge_top, c.edge)
        .hover_fill(c.hover).cursor(Cursor::Pointer).focusable(true).press_on_return().role("button")
        .expanded(panel.details).label(format!("{people}. Show chat details")).help("Members and chat details")
        .child(glyph(&crate::hugeicons::USER_MULTIPLE, 15., c.secondary).a11y_hidden())
        .child(label(&format!("Details · {}", room.members.len()), META, c.text).a11y_hidden())
        .on_press_tx(|s: &mut State, tx: &mut Tx| {
            s.group_chat.confirm_delete = false;
            s.group_chat.details = !s.group_chat.details;
            if s.group_chat.details { tx.focus_when_shown("group-details-close", tx.by_keys()); }
        });
    header = header
        .child(label(&room.name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1).help(room.name.clone()))
        .child(if panel.details { selected_fill(details, c) } else { details });

    // Keyed by room: opening another chat lands its messages at once instead of growing them in.
    let mut transcript = col().key(format!("group-rows/{}", room.id)).w_full().max_w(CHAT_COLUMN_MAX).gap(4.).px(4.)
        .growth(rune::GrowthSpec::default());
    if panel.messages.is_empty() && !panel.job.is_pending() {
        transcript = transcript.child(col().w_full().gap(8.).pt(24.).pb(12.)
            .child(faces(s, room, 34., c))
            .child(label(&format!("This is the start of {}", room.name), TITLE, c.text))
            .child(label("Ask a question, name a member or use @everyone to hear from the whole chat.",
                META, c.muted).max_w(460.).wrap()));
    }
    let mut previous: Option<&Message> = None;
    for message in &panel.messages {
        if panel.unread_before.as_ref() == Some(&message.id) {
            transcript = transcript.child(unread_divider(c).w_full());
            previous = None;
        }
        let view = message_view(s, message, previous, room, now, c, width).key(format!("group-message/{}", message.id));
        transcript = transcript.child(if matches!(message.author, Author::User) { sent_row(s, view) }
            else { view.arrives_whole().instant_changes() });
        previous = Some(message);
    }
    let typing = if room.working.is_empty() { None } else {
        let who = room.working.iter().map(|id| member_name(s, id)).collect::<Vec<_>>();
        let text = match who.as_slice() {
            [one] => format!("{one} is replying…"),
            [a, b] => format!("{a} and {b} are replying…"),
            _ => format!("{} people are replying…", who.len()),
        };
        Some(row().key("group-working").h(20.).gap(7.).items_center().role("status").label(text.clone())
            .child(activity::working_glyph(&s.activity, 12., 13., "Working").a11y_hidden())
            .child(shimmer_text(s, "group-working-text", &text, META, c, c.secondary).a11y_hidden()))
    };
    if let Some(error) = &panel.error {
        transcript = transcript.child(label(error, META, c.error).wrap().role("alert"));
    }
    let at_end = panel.at_end.clone();
    col().key("group-room").w_full().h_full().min_h(0.)
        .child(header)
        .child(col().w_full().grow(1.).min_h(0.)
            .child(col().key("group-transcript").w_full().grow(1.).shrink().min_h(0.).px(16.).pt(12.).pb(8.)
                .items_center().scroll(ScrollSpec { stick_bottom: true })
                .on_scroll_offset(move |pos| at_end.set(pos.offset[1] + 1. >= pos.max[1]))
                .on_at_bottom_if(|s: &mut State, at| {
                    let changed = s.group_chat.show_jump == at;
                    s.group_chat.show_jump = !at;
                    changed
                })
                .child(transcript))
            .children(panel.show_jump.then(|| {
                row().pin(Some(0.), None, Some(0.), Some(10.)).justify_center()
                    .child(jump_button("group-jump-latest", s.embedded, false, false, c)
                        .on_press_tx(|_: &mut State, tx| tx.scroll_to_bottom_instant("group-transcript")))
            })))
        .child(col().w_full().px(16.).pb(12.).gap(4.).items_center()
            .child(row().w_full().max_w(CHAT_COLUMN_MAX).h(20.).px(4.).children(typing))
            .child(if room.closed {
                row().w_full().max_w(CHAT_COLUMN_MAX).items_center().justify_center().gap(10.)
                    .child(label("Chat closed", LABEL, c.muted))
                    .child(quiet_button("group-reopen", "Reopen chat", c.accent, c)
                        .disabled(panel.job.is_pending()).on_press(|s: &mut State| update(s, json!({"closed": false}))))
            } else if s.can_chat {
                col().w_full().max_w(CHAT_COLUMN_MAX).child(composer(s, room, c, width, now))
            } else {
                label("Read-only connection", META, c.muted).py(14.)
            }))
}

fn save_goal(s: &mut State) {
    let Some(id) = s.group_chat.room.clone() else { return };
    let Some(goal) = s.group_chat.goal.as_ref().map(|edit| edit.text.trim().to_owned()) else { return };
    if !s.group_chat.job.is_pending() {
        run(s, json!({"action":"update", "id":id, "goal":goal}), move |_| Ok(Done::GoalSaved(id)));
    }
}

/// The details panel: members (add, remove), the chat's name and deleting it.
fn details_view(s: &State, room: &GroupRoom, c: &Colors) -> El {
    let panel = &s.group_chat;
    let busy = panel.job.is_pending();
    let mut body = col().w_full().gap(16.).px(16.).py(16.)
        .children(panel.error.as_ref().map(|error| label(error, META, c.error).wrap().role("alert")));
    // Name.
    body = body.child(match &panel.rename {
        Some(edit) => col().w_full().gap(6.)
            .child(well(row(), c, 8.).w_full().px(10.).h(36.).items_center().child(
                text_input(edit, NAV_ITEM).w_full().key("group-rename").label("Chat name").color(c.text).max_len(60)
                    .on_edit(|s: &mut State| s.group_chat.rename.get_or_insert_default())
                    .on_submit(|s: &mut State, _| {
                        let name = s.group_chat.rename.as_ref().map(|e| e.text.trim().to_owned()).unwrap_or_default();
                        if !name.is_empty() { update(s, json!({"name": name})); }
                    })))
            .child(row().w_full().justify_end().gap(4.)
                .child(icon_button("group-rename-cancel", "Cancel", &crate::hugeicons::CANCEL, c).on_press(|s: &mut State| s.group_chat.rename = None))
                .child(icon_button("group-rename-save", "Save", &crate::hugeicons::CHECK, c).on_press(|s: &mut State| {
                    let name = s.group_chat.rename.as_ref().map(|e| e.text.trim().to_owned()).unwrap_or_default();
                    if !name.is_empty() { update(s, json!({"name": name})); }
                }))),
        None => {
            let name = room.name.clone();
            row().w_full().gap(8.).items_center()
                .child(col().grow(1.).min_w(0.).gap(2.)
                    .child(label("Name", META, c.muted))
                    .child(label(&room.name, LABEL, c.text).max_lines(2).wrap()))
                .child(icon_button("group-rename-open", "Rename", &crate::hugeicons::PEN_LINE, c).on_press_tx(move |s: &mut State, tx: &mut Tx| {
                    s.group_chat.rename = Some(TextEdit::new(&name));
                    tx.focus_when_shown("group-rename", true);
                }))
        }
    });
    let goal = room.goal.clone();
    let mut section = col().w_full().gap(4.)
        .child(row().w_full().items_center().child(label("Goal", META, c.muted).grow(1.))
            .children(panel.goal.is_none().then(|| icon_button("group-edit-goal", "Edit goal", &crate::hugeicons::PEN_LINE, c)
                .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                    s.group_chat.goal = Some(TextEdit::new(&goal));
                    tx.focus_when_shown("group-goal", true);
                }))));
    if let Some(edit) = &panel.goal {
        section = section.child(well(col(), c, 8.).w_full().px(10.).py(8.).child(rune::auto_grow(
            text_input(edit, NAV_ITEM).key("group-goal").label("Chat goal").color(c.text)
                .placeholder("What should this group accomplish?", c.muted).w_full().wrap_anywhere().max_len(500)
                .on_edit(|s: &mut State| s.group_chat.goal.get_or_insert_default())
                .on_submit(|s: &mut State, _| save_goal(s)), 2, 6)))
            .child(row().w_full().justify_end().gap(4.)
                .child(quiet_button("group-goal-cancel", "Cancel", c.secondary, c).on_press(|s: &mut State| s.group_chat.goal = None))
                .child(quiet_button("group-goal-save", "Save", c.accent, c).disabled(busy).on_press(save_goal)));
    } else {
        section = section.child(if room.goal.is_empty() {
            label("Add a goal to guide everyone’s replies.", NAV_ITEM, c.muted).wrap()
        } else { label(&room.goal, NAV_ITEM, c.text).wrap_anywhere().selectable(true) });
    }
    body = body.child(section);
    if let Some(project) = &room.project {
        body = body.child(col().w_full().gap(2.)
            .child(label("Project", META, c.muted))
            .child(row().gap(8.).items_center()
                .child(member_mark(s, &project.id, &project.name, 20., c))
                .child(label(&project.name, NAV_ITEM, c.text).max_lines(1))));
    }
    // Members.
    let others = room.members.iter().filter(|m| m.id != TOT).count();
    let mut members = col().w_full().gap(2.)
        .child(row().w_full().min_h(30.).items_center()
            .child(label(&format!("Members · {}", room.members.len()), SECTION, c.muted).grow(1.))
            .children(panel.adding.is_none().then(|| icon_button("group-add-open", "Add people", &crate::hugeicons::USER_ADD, c)
                .on_press(|s: &mut State| s.group_chat.adding = Some(BTreeSet::new())))));
    for member in &room.members {
        let replying = room.working.contains(&member.id);
        let mut line = row().key(format!("group-person/{}", member.id)).w_full().min_h(44.).px(6.).gap(10.)
            .items_center().radius(8.)
            .child(member_mark(s, &member.id, &member.name, 28., c))
            .child(col().grow(1.).min_w(0.).gap(1.)
                .child(label(&member.name, NAV_ITEM, c.text).max_lines(1))
                .child(if replying { label("Replying…", META, c.working) } else { label(kind_of(s, &member.id), META, c.muted) }));
        // Anyone can leave while one persona or project bot stays.
        if member.id == TOT || others > 1 {
            let remove = member.id.clone();
            let keep = room.members.iter().filter(|m| m.id != remove).map(|m| m.id.clone()).collect::<Vec<_>>();
            line = line.child(icon_button(&format!("group-remove/{}", member.id), &format!("Remove {}", member.name), &crate::hugeicons::MINUS_CIRCLE, c)
                .disabled(busy).on_press(move |s: &mut State| update(s, json!({"memberIds": keep}))));
        }
        members = members.child(line);
    }
    body = body.child(members);
    if let Some(adding) = &panel.adding {
        let inside = room.members.iter().map(|m| m.id.as_str()).collect::<BTreeSet<_>>();
        let mut list = list_well(col(), c, 10.).w_full().padding(4.).gap(1.);
        let choices = candidates(s).into_iter().filter(|(id, ..)| !inside.contains(id.as_str())).collect::<Vec<_>>();
        if choices.is_empty() {
            list = list.child(label("Everyone is already here.", META, c.muted).px(8.).py(8.));
        }
        for (id, name, kind) in choices {
            let on = adding.contains(&id);
            let key = id.clone();
            list = list.child(member_toggle(s, &key, &name, kind, on, c, move |s: &mut State| {
                if let Some(adding) = &mut s.group_chat.adding && !adding.remove(&id) { adding.insert(id.clone()); }
            }));
        }
        let ready = !adding.is_empty() && !busy;
        let mut all = room.members.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
        all.extend(adding.iter().cloned());
        let mut add = primary_button("group-add", "Add", ready, c);
        if ready { add = add.on_press(move |s: &mut State| update(s, json!({"memberIds": all.clone()}))); }
        body = body.child(col().w_full().gap(8.).child(list).child(row().w_full().justify_end().gap(4.)
            .child(icon_button("group-add-cancel", "Cancel", &crate::hugeicons::CANCEL, c).on_press(|s: &mut State| s.group_chat.adding = None))
            .child(add)));
    }
    let closed = room.closed;
    body = body.child(el().w_full().h(1.).fill(c.edge))
        .child(col().w_full().gap(6.).items_start()
        .child(quiet_button("group-toggle-closed", if closed { "Reopen chat" } else { "Close chat" }, c.text, c)
            .disabled(busy).on_press(move |s: &mut State| {
                s.group_chat.confirm_delete = false;
                update(s, json!({"closed": !closed}));
            }))
        .child(label(if closed { "Reopen to send messages." } else { "Keep the history and stop new replies. Work already running can finish." }, META, c.muted).wrap())
        .child(quiet_button("group-delete", "Delete chat", c.error, c).disabled(busy)
            .on_press(|s: &mut State| s.group_chat.confirm_delete = true)));
    let id = room.id.clone();
    let confirm = panel.confirm_delete.then(|| row().w_full().h(44.).px(14.).gap(6.).items_center().fill(c.error.alpha(0.08)).role("alert")
            .child(label("Delete this chat?", NAV_ITEM, c.text).grow(1.).min_w(0.).max_lines(1))
            .child(quiet_button("group-delete-cancel", "Keep", c.secondary, c)
                .on_press(|s: &mut State| s.group_chat.confirm_delete = false))
            .child(quiet_button("group-delete-confirm", "Delete", c.error, c).disabled(busy)
                .on_press(move |s: &mut State| { run(s, json!({"action": "delete", "id": id.clone()}), |_| Ok(Done::Deleted)); })));
    col().key("group-details-panel").w_full().h_full().min_h(0.)
        .child(header(c)
            .child(back_control("group-details-close", "Chat", "Back to chat",
                if s.embedded { 44. } else { WORKER_BACK_H }, c)
                .on_press_tx(|s: &mut State, tx: &mut Tx| {
                    s.group_chat.details = false;
                    s.group_chat.confirm_delete = false;
                    tx.focus_when_shown("group-details", tx.by_keys());
                }))
            .child(label("Details", LABEL, c.text).grow(1.).min_w(0.).max_lines(1)))
        .children(confirm)
        .child(col().w_full().grow(1.).min_h(0.).scroll(ScrollSpec { stick_bottom: false }).child(body))
}

fn welcome(s: &State, c: &Colors) -> El {
    let action = directory_action("group-start", "Start a chat", c)
        .on_press_tx(|s: &mut State, tx: &mut Tx| {
            s.group_chat.creator = Some(Creator::default());
            tx.focus_when_shown("group-create-name", true);
        });
    col().key("group-welcome").w_full().h_full().min_h(0.)
        .child(header(c).child(label("Chats", LABEL, c.text).grow(1.)))
        .child(directory_welcome(mark(s, None, 36., c), c, "No chats yet",
            ["Bring Tot, projects and personas", "into one conversation."], action))
}

fn empty_main(c: &Colors) -> El {
    col().w_full().h_full().center().gap(10.)
        .child(empty_state(c, &icons::PERSONAS, "Pick a chat, or start one"))
        .child(primary_button("group-start-main", "New chat", true, c).on_press_tx(|s: &mut State, tx: &mut Tx| {
            s.group_chat.creator = Some(Creator::default());
            tx.focus_when_shown("group-create-name", true);
        }))
}

/// The whole Chats page.
pub(super) fn page(s: &State, c: &Colors, width: f32, motion: rune::Anim) -> El {
    const LIST: f32 = 280.;
    const DETAILS: f32 = 300.;
    let panel = &s.group_chat;
    let narrow = width < 760.;
    panel.single_pane.set(narrow);
    let details_open = panel.details && panel.creator.is_none() && room(s).is_some();
    // A room with its details open needs the width; the list steps aside below this.
    let list_shown = !narrow && !(details_open && width < 1180.);
    let main = if let Some(creator) = &panel.creator {
        Some(creator_view(s, creator, c, narrow))
    } else {
        room(s).map(|room| room_view(s, room, c, narrow, width - if list_shown { LIST } else { 0. } - if details_open && !narrow { DETAILS } else { 0. }))
    };
    // Rune normally fades outgoing panes throughout the slide. Keep text solid until offscreen.
    let slide = |pane: El, dx| pane.transition(rune::Transition::offset(dx, 0.).fade_last(0.01))
        .transition_motion(motion, motion);
    let details = details_open.then(|| room(s)).flatten().map(|room| details_view(s, room, c));
    let body = if main.is_none() && s.catalog.groups.is_empty() {
        welcome(s, c)
    } else if narrow {
        if let Some(details) = details {
            slide(details.fill(c.panel), width)
        } else {
            let content = main.unwrap_or_else(|| room_list(s, c));
            slide(col().key("group-primary").w_full().h_full().min_h(0.).child(content), -width)
        }
    } else {
        let mut layout = row().w_full().h_full().min_h(0.);
        if list_shown {
            layout = layout.child(slide(col().key("group-list-slot").w(LIST).h_full().min_h(0.), -LIST)
                .border_sides([0., 1., 0., 0.], c.edge_soft).child(room_list(s, c)));
        }
        // Keep the transcript mounted when the list steps aside for Details.
        layout = layout.child(col().key("group-main-slot").grow(1.).shrink().min_w(0.).h_full().min_h(0.)
            .clip_rounded(0.).frame_motion(motion).child(main.unwrap_or_else(|| empty_main(c))));
        if let Some(details) = details {
            layout = layout.child(slide(col().key("group-details-slot").w(DETAILS).h_full().min_h(0.), DETAILS)
                .fill(c.raised).border_sides([0., 0., 0., 1.], c.edge).child(details));
        }
        layout
    };
    panel_frame(col().key("group-chats").grow(1.).shrink().min_w(0.).h_full().min_h(0.).child(body), c)
}

/// Opens `room` with `messages` (the server's JSON), for gallery captures and tests.
#[cfg(test)]
pub(crate) fn show_for_test(s: &mut State, room: &str, messages: Value) {
    s.show_groups = true;
    open(s, room.to_owned());
    s.group_chat.messages = serde_json::from_value(messages).unwrap();
    s.group_chat.loaded = true;
    s.group_chat.seen = s.catalog.groups.iter().find(|r| r.id == room).map(signature);
}

#[cfg(test)]
mod tests {
    use super::super::super::{on_key, view};
    use super::{mention_query, suggestions};
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Key, KeyEvent, Runtime, TextEdit};
    use serde_json::json;

    fn room_state() -> super::State {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog_loaded = true;
        s.show_groups = true;
        let bot = s.catalog.project_bots[0].clone();
        s.catalog.groups = serde_json::from_value(json!([{
            "id": "g1", "name": "Launch crew", "updatedAt": "2026-12-09T10:00:00Z", "working": [],
            "members": [{"id": "tot", "name": "Tot"}, {"id": bot.id, "name": bot.name}],
            "latest": {"text": "Ready", "at": "2026-12-09T10:00:00Z", "author": bot.name},
        }])).unwrap();
        s
    }

    #[test]
    fn group_question_survives_another_members_update() {
        for (width, dark) in [(1100., true), (390., false)] {
            let bot = room_state().catalog.project_bots[0].clone();
            let now = crate::work_area_project::models::now_secs() * 1000;
            let mut messages = json!([
                {"id":"ask","author":{"kind":"user"},"text":"@everyone How is the launch going?","createdAt":""},
                {"id":"question","author":{"kind":"bot","id":"tot","name":"Tot"},"text":"Should I reuse the existing component?","awaitingReplyUntilMs":now + 1_800_000,"createdAt":""},
                {"id":"update","author":{"kind":"bot","id":bot.id,"name":bot.name},"text":"The API changes are ready.","createdAt":""}
            ]);
            let render = |messages: serde_json::Value| {
                let mut s = room_state();
                let latest = s.catalog.groups[0].latest.as_mut().unwrap();
                let last = messages.as_array().unwrap().last().unwrap();
                latest.at.clear();
                latest.text = last["text"].as_str().unwrap().into();
                latest.author = last["author"]["name"].as_str().unwrap_or("You").into();
                s.sidebar = false;
                super::show_for_test(&mut s, "g1", messages);
                let mut rt = Runtime::new(s, view, (width, 760.), Env::new(dark, 1.));
                for font in crate::APP_FONTS { rt.add_font(*font); }
                settle(&mut rt);
                rt
            };
            let mut rt = render(messages.clone());
            let hint = |rt: &Runtime<super::State>| rt.elements().iter().any(|e|
                !e.exiting && e.key.as_deref() == Some("group-input") && e.label.as_deref() == Some("Reply to Tot or @mention someone"));
            assert!(hint(&rt));
            crate::tests::capture_surface(&mut rt, &format!("group-question-{width}"), width as u32, 760);
            press(&mut rt, "group-reply/update");
            settle(&mut rt);
            assert!(!hint(&rt));
            assert_eq!(rt.state.group_chat.reply_targets["g1"], "update");
            press(&mut rt, "group-cancel-reply");
            settle(&mut rt);
            assert!(hint(&rt));
            let mut expired = messages.clone();
            expired[1]["awaitingReplyUntilMs"] = json!(now - 1);
            assert!(!hint(&render(expired)));
            let mut multiple = messages.clone();
            multiple[2]["text"] = json!("Ship today?");
            multiple[2]["awaitingReplyUntilMs"] = json!(now + 1_800_000);
            assert!(render(multiple).elements().iter().any(|e|
                !e.exiting && e.key.as_deref() == Some("group-input") && e.label.as_deref() == Some("Choose Reply or @mention someone")));
            messages.as_array_mut().unwrap().push(json!({
                "id":"answer","author":{"kind":"user"},"text":"Yes, use it.","replyToId":"question","createdAt":""
            }));
            let mut rt = render(messages);
            assert!(!hint(&rt));
            assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("↳ Tot · Should I reuse the existing component?")));
            crate::tests::capture_surface(&mut rt, &format!("group-answer-{width}"), width as u32, 760);
        }
    }

    #[test]
    fn room_mentions_can_be_answered_and_cancelled() {
        let mut s = room_state();
        super::show_for_test(&mut s, "g1", json!([{
            "id": "question", "author": {"kind": "bot", "id": "tot", "name": "Tot"},
            "text": "@Pete Which release?", "mentionsOwner": true, "createdAt": "2026-12-09T10:00:00Z"
        }]));
        let mut rt = Runtime::new(s, view, (1100., 760.), Env::new(true, 1.));
        settle(&mut rt);
        press(&mut rt, "group-reply/question");
        settle(&mut rt);
        assert_eq!(rt.state.group_chat.reply_targets["g1"], "question");
        press(&mut rt, "group-cancel-reply");
        assert!(rt.state.group_chat.reply_targets.is_empty());
    }

    #[test]
    fn chats_sidebar_stays_unread_until_the_reply_is_visible() {
        let mut s = room_state();
        s.catalog.groups[0].latest_reply_id = Some("reply".into());
        super::show_for_test(&mut s, "g1", json!([{
            "id": "reply", "author": {"kind": "bot", "id": "tot", "name": "Tot"},
            "text": "Ready", "createdAt": "2026-12-09T10:00:00Z"
        }]));
        s.show_groups = false;
        s.window_focused = true;
        s.window_actions.visible = true;

        let mut rt = Runtime::new(s, view, (1300., 760.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("sidebar-unread/groups")));
        rt.state.open_groups();
        rt.poll = Some(|s, _, tx| super::update_unread(s, tx));
        rt.invalidate();
        settle(&mut rt);
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("sidebar-unread/groups")));
        rt.state.catalog.groups[0].latest_reply_id = Some("new".into());
        settle(&mut rt);
        assert_eq!(rt.state.read_receipts["g1"], "reply");
    }

    #[test]
    fn group_opens_at_first_unread_and_waits_for_the_bottom() {
        let mut s = room_state();
        s.window_focused = true;
        s.window_actions.visible = true;
        s.catalog.groups[0].latest_reply_id = Some("reply-39".into());
        s.read_receipts.insert("g1".into(), "reply-10".into());
        super::show_for_test(&mut s, "g1", json!((0..40).map(|i| json!({
            "id": format!("reply-{i}"), "author": {"kind": "bot", "id": "tot", "name": "Tot"},
            "text": format!("Reply {i}"), "createdAt": "2026-12-09T10:00:00Z"
        })).collect::<Vec<_>>()));
        let mut rt = Runtime::new(s, view, (1300., 600.), Env::new(true, 1.));
        rt.poll = Some(|s, _, tx| super::update_unread(s, tx));
        settle(&mut rt);
        let [_, top, _, height] = find(&rt, "group-transcript").unwrap();
        let [_, line, _, h] = find(&rt, "unread-divider").unwrap();
        let [_, first, ..] = find(&rt, "group-message/reply-11").unwrap();
        assert!(line >= top && line + h <= top + height && line + h <= first);
        assert_eq!(rt.state.read_receipts["g1"], "reply-10");
        assert!(find(&rt, "group-unread/g1").is_some());
        press(&mut rt, "group-jump-latest");
        settle(&mut rt);
        assert!(find(&rt, "group-jump-latest").is_none());
        assert_eq!(rt.state.read_receipts["g1"], "reply-39");
        assert!(find(&rt, "group-unread/g1").is_none());
        assert!(find(&rt, "unread-divider").is_some());
    }

    #[test]
    fn group_composer_shares_the_conversation_surface_in_wide_and_narrow_windows() {
        for (width, dark) in [(1440., true), (390., false)] {
            let runtime = |mut s: super::State| {
                s.sidebar = false;
                let mut rt = Runtime::new(s, view, (width, 760.), Env::new(dark, 1.));
                for font in crate::APP_FONTS { rt.add_font(*font); }
                rt.set_system_reduced_motion(true);
                settle(&mut rt);
                rt
            };
            let mut s = room_state();
            s.show_groups = false;
            s.editor = TextEdit::new("Check the preview.");
            let mut conversation = runtime(s);
            let mut s = room_state();
            super::show_for_test(&mut s, "g1", json!([]));
            let mut group = runtime(s);
            if !cfg!(target_os = "ios") {
                assert!(find(&group, "group-send").is_none(), "idle desktop need not show Send");
            }
            group.update(|s, _| s.group_chat.draft = TextEdit::new("Check the preview."));
            settle(&mut group);

            let node = |rt: &Runtime<super::State>, key| rt.elements().into_iter()
                .find(|e| !e.exiting && e.key.as_deref() == Some(key))
                .unwrap_or_else(|| panic!("missing {key} at {width}"));
            let standard = node(&conversation, "composer");
            let room = node(&group, "group-composer");
            assert_eq!(room.radius, standard.radius);
            assert_eq!(room.fill, standard.fill);
            assert_eq!(room.border_color, standard.border_color);
            assert!((room.rect[3] - standard.rect[3]).abs() <= 1.);
            assert_eq!(node(&group, "group-input").text_style, node(&conversation, "message").text_style);
            for (main_key, group_key, leading) in [
                ("attach-files", "group-attach", true),
                ("send-button", "group-send", false),
                ("composer-send-face", "group-send-face", false),
            ] {
                let reference = node(&conversation, main_key);
                let actual = node(&group, group_key);
                let offsets = |[sx, sy, sw, sh]: [f32; 4], [x, y, w, h]: [f32; 4]| {
                    [if leading { x - sx } else { sx + sw - x - w }, sy + sh - y - h, w, h]
                };
                for (left, right) in offsets(standard.rect, reference.rect).into_iter().zip(offsets(room.rect, actual.rect)) {
                    assert!((left - right).abs() <= 1., "{width}: {group_key} differs from {main_key}");
                }
                assert_eq!(actual.radius, reference.radius);
                assert_eq!(actual.fill, reference.fill);
            }
            assert_eq!(node(&group, "group-send").rect[2..], [44., 44.]);
            assert_eq!(node(&group, "group-send-face").rect[2..], [30., 30.]);

            crate::tests::capture_surface(&mut group, &format!("group-composer-{width}"), width as u32, 760);
            crate::tests::capture_surface(&mut conversation, &format!("conversation-composer-{width}"), width as u32, 760);
            let lines = "a\n".repeat(18);
            group.update(|s, _| s.group_chat.draft = TextEdit::new(&lines));
            conversation.update(|s, _| s.editor = TextEdit::new(&lines));
            settle(&mut group);
            settle(&mut conversation);
            let group_height = node(&group, "group-composer-text-viewport").rect[3];
            let conversation_height = node(&conversation, "composer-text-viewport").rect[3];
            assert!((group_height - conversation_height).abs() <= 1. && group_height > 44.);
            assert_eq!(group.state.group_chat.draft.text, lines);

            group.update(|s, tx| {
                s.group_chat.draft = TextEdit::new("résumé 🧪");
                tx.focus_when_shown("group-input", true);
            });
            settle(&mut group);
            group.key(KeyEvent { key: Key::End, mods: Default::default() });
            group.key(KeyEvent { key: Key::Enter, mods: rune::Mods { shift: true, ..Default::default() } });
            group.frame(0.);
            assert_eq!(group.state.group_chat.draft.text, "résumé 🧪\n");
            assert!(group.state.group_chat.messages.is_empty());
            assert!(group.state.editor.text.is_empty());
            group.update(|s, _| s.can_chat = false);
            settle(&mut group);
            assert!(find(&group, "group-input").is_none() && find(&group, "group-send").is_none());
            assert!(group.elements().iter().any(|e| e.text.as_deref() == Some("Read-only connection")));
        }
    }

    #[test]
    fn routing_does_not_claim_a_member_is_replying() {
        let mut s = room_state();
        s.catalog.groups[0].routing = true;
        super::show_for_test(&mut s, "g1", json!([]));
        let mut rt = Runtime::new(s, view, (1100., 760.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(!rt.elements().iter().any(|e| e.key.as_deref() == Some("group-working")));
        rt.state.catalog.groups[0].working.push("tot".into());
        rt.invalidate();
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("group-working")
            && e.label.as_deref().is_some_and(|label| label.ends_with(" is replying…"))));
    }

    #[test]
    fn group_photo_posts_render_and_failed_upload_delivery_keeps_the_room_draft() {
        let mut s = room_state();
        let photo = json!({"id": "photo", "name": "test.png", "type": "image",
            "mimeType": "image/png", "sizeBytes": 123, "url": "/api/photo?id=photo"});
        super::show_for_test(&mut s, "g1", json!([{
            "id":"posted", "author":{"kind":"user"}, "text":"", "photos":[photo.clone()],
            "createdAt":"2026-12-09T10:00:00Z"
        }]));
        s.group_chat.photos.restore("g1".into(), vec![serde_json::from_value(photo).unwrap()]);
        let mut rt = Runtime::new(s, view, (1100., 760.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "group-attach").is_some());
        assert!(find(&rt, "group/posted/file/0").is_some());
        let [_, strip_y, _, strip_h] = find(&rt, "attachment-strip").unwrap();
        let [_, frame_y, _, _] = find(&rt, "group-composer").unwrap();
        let [_, input_y, _, _] = find(&rt, "group-composer-input-row").unwrap();
        assert!(strip_y >= frame_y && strip_y + strip_h <= input_y, "photos stay inside the composer");
        press(&mut rt, "group-send");
        settle(&mut rt);
        let (_, post) = rt.state.group_chat.retry.as_ref().unwrap();
        assert_eq!(post.photos[0].id, "photo");
        assert!(post.text.is_empty());
        assert!(rt.state.group_chat.photos.all_ready(&"g1".into()));
        assert!(rt.state.group_chat.photos.entries(&"other".into()).is_empty());
        assert!(rt.state.attachments.entries(&rt.state.page).is_empty());
    }

    #[test]
    fn group_send_keeps_the_next_draft_focused() {
        for click in [false, true] {
            let mut s = room_state();
            super::show_for_test(&mut s, "g1", json!([]));
            let mut rt = Runtime::new(s, view, (1100., 760.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            press(&mut rt, "group-input");
            rt.key(KeyEvent { key: Key::Text("First".into()), mods: Default::default() });
            settle(&mut rt);
            if click {
                press(&mut rt, "group-send");
            } else {
                rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            }
            settle(&mut rt);
            assert_eq!(rt.state.group_chat.messages.len(), 1);
            assert!(rt.state.group_chat.draft.focused, "click={click}");
            rt.key(KeyEvent { key: Key::Text("Next".into()), mods: Default::default() });
            rt.frame(0.);
            assert_eq!(rt.state.group_chat.draft.text, "Next");
        }
    }

    #[test]
    fn group_user_messages_hug_the_right_edge_and_wrap() {
        for width in [390., 1100.] {
            let mut s = room_state();
            super::show_for_test(&mut s, "g1", json!([
                {"id":"short","author":{"kind":"user"},"text":"Hi","createdAt":""},
                {"id":"long","author":{"kind":"user"},"text":"@Tot check this ".repeat(15),"createdAt":""}
            ]));
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            settle(&mut rt);
            let [x, _, w, _] = find(&rt, "group-rows/g1").unwrap();
            for id in ["short", "long"] {
                let [left, _, bw, _] = find(&rt, &format!("group-bubble/{id}")).unwrap();
                assert!(left > x + 40. && (x + w - left - bw - 4.).abs() < 2., "{width} {id} {x} {w} {left} {bw}");
                if id == "short" { assert!(bw < 90.); }
            }
            assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("You")));
        }
    }

    #[test]
    fn group_details_edit_goal_confirm_delete_and_reopen_closed_chats() {
        let mut s = room_state();
        s.catalog.groups[0].goal = "Check hosting".into();
        super::show_for_test(&mut s, "g1", json!([]));
        let mut rt = Runtime::new(s, view, (1100., 760.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("Check hosting")));
        press(&mut rt, "group-details");
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Check hosting")));
        press(&mut rt, "group-edit-goal");
        settle(&mut rt);
        assert_eq!(rt.state.group_chat.goal.as_ref().unwrap().text, "Check hosting");
        press(&mut rt, "group-goal-cancel");
        settle(&mut rt);
        assert!(find(&rt, "group-toggle-closed").is_some());
        press(&mut rt, "group-delete");
        settle(&mut rt);
        assert!(find(&rt, "group-delete-confirm").is_some());
        press(&mut rt, "group-delete-cancel");
        press(&mut rt, "group-details-close");
        rt.state.catalog.groups[0].closed = true;
        rt.invalidate();
        settle(&mut rt);
        assert!(find(&rt, "group-input").is_none());
        assert!(find(&rt, "group-reopen").is_some());
        assert!(find(&rt, "group/g1").is_none());
        press(&mut rt, "group-closed");
        settle(&mut rt);
        assert!(find(&rt, "group/g1").is_some());
    }

    #[test]
    fn back_from_group_details_restores_the_chat_and_its_draft() {
        for width in [1440., 1250., 700., 390.] {
            let mut s = room_state();
            s.catalog.groups[0].name = "Long conversation name ".repeat(3);
            s.catalog.groups[0].project = Some(serde_json::from_value(json!({"id":"project","name":"Field Notes"})).unwrap());
            super::show_for_test(&mut s, "g1", json!([]));
            s.group_chat.draft = TextEdit::new("Keep this draft.");
            let mut rt = Runtime::new(s, view, (width, 720.), Env::new(true, 1.));
            settle(&mut rt);
            assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("About Field Notes")));
            press(&mut rt, "group-details");
            settle(&mut rt);
            let [x, y, w, h] = find(&rt, "group-details-close").unwrap();
            assert!(x >= 0. && x + w <= width && y >= 0. && h >= 28.);
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("group-details-close")
                && e.label.as_deref() == Some("Back to chat") && e.focusable));
            press(&mut rt, "group-details-close");
            settle(&mut rt);
            assert!(find(&rt, "group-details-panel").is_none());
            assert!(find(&rt, "group-room").is_some());
            assert_eq!(rt.state.group_chat.draft.text, "Keep this draft.");
            assert_eq!(rt.presented_focus_key(), Some("group-details"));

            rt.on_key = Some(on_key);
            let escape = |rt: &mut Runtime<super::State>| {
                rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
                settle(rt);
            };
            press(&mut rt, "group-details");
            settle(&mut rt);
            escape(&mut rt);
            assert!(find(&rt, "group-details-panel").is_none());
            assert_eq!(rt.presented_focus_key(), Some("group-details"));
            if width < 760. {
                escape(&mut rt);
                assert_eq!(rt.presented_focus_key(), Some("group/g1"));
                press(&mut rt, "group/g1");
                settle(&mut rt);
                assert_eq!(rt.state.group_chat.draft.text, "Keep this draft.");
            }
        }
    }

    #[test]
    fn mention_queries_only_follow_a_word_boundary() {
        assert_eq!(mention_query("hey @To"), Some((4, "To")));
        assert_eq!(mention_query("@"), Some((0, "")));
        assert_eq!(mention_query("mail a@b"), None);
        assert_eq!(mention_query("no mention"), None);
    }

    #[test]
    fn a_chat_opens_from_its_list_completes_mentions_and_escape_steps_back() {
        for width in [1100., 700., 390.] {
            let mut rt = Runtime::new(room_state(), view, (width, 760.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            rt.state.sidebar = false;
            rt.invalidate();
            settle(&mut rt);
            assert!(find(&rt, "group/g1").is_some(), "{width}: the list shows the chat");
            press(&mut rt, "group/g1");
            settle(&mut rt);
            assert!(find(&rt, "group-room").is_some());
            assert_eq!(find(&rt, "group/g1").is_some(), width > 760., "{width}: the list stays beside a wide room");
            if width < 760. {
                press(&mut rt, "group-back");
                settle(&mut rt);
                assert!(find(&rt, "group/g1").is_some());
                press(&mut rt, "group/g1");
                settle(&mut rt);
            }
            let bot = rt.state.catalog.project_bots[0].clone();
            let prefix: String = bot.name.chars().take(2).collect();
            rt.state.group_chat.draft = TextEdit::new(&format!("hi @{prefix}"));
            rt.invalidate();
            settle(&mut rt);
            assert_eq!(suggestions(&rt.state).first().map(|s| s.1.clone()), Some(bot.name.clone()));
            assert!(find(&rt, "group-mentions").is_some(), "the mention list opens while typing @: {:?}", rt.elements().iter().filter_map(|e| e.key.clone()).filter(|k| k.starts_with("group")).collect::<Vec<_>>());
            press(&mut rt, &format!("group-suggest/{}", bot.id));
            settle(&mut rt);
            assert_eq!(rt.state.group_chat.draft.text, format!("hi @{} ", bot.name));
            assert!(find(&rt, "group-mentions").is_none());

            // With every member listed, Down moves the highlight and Return takes that one.
            rt.state.group_chat.draft = TextEdit::new("@");
            rt.invalidate();
            settle(&mut rt);
            let all = suggestions(&rt.state);
            assert!(all.len() > 1, "{all:?}");
            press(&mut rt, "group-input");
            settle(&mut rt);
            rt.key(KeyEvent { key: Key::Down, mods: Default::default() });
            settle(&mut rt);
            assert_eq!(rt.state.group_chat.mention_pick, 1);
            rt.key(KeyEvent { key: Key::Up, mods: Default::default() });
            rt.key(KeyEvent { key: Key::Up, mods: Default::default() });
            settle(&mut rt);
            assert_eq!(rt.state.group_chat.mention_pick, all.len() - 1, "Up wraps to the last");
            rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            settle(&mut rt);
            assert_eq!(rt.state.group_chat.draft.text, format!("@{} ", all[all.len() - 1].1));

            press(&mut rt, "group-details");
            settle(&mut rt);
            assert!(find(&rt, "group-details-panel").is_some());
            let escape = |rt: &mut Runtime<super::State>| {
                rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
                settle(rt);
            };
            while find(&rt, "group-details-panel").is_some() { escape(&mut rt); }
            assert!(rt.state.show_groups && rt.state.group_chat.room.is_some(), "Escape closes the details first");
            if width < 760. {
                escape(&mut rt);
                assert!(rt.state.show_groups && rt.state.group_chat.room.is_none(), "then steps back to the list");
            }
            escape(&mut rt);
            assert!(!rt.state.show_groups, "and finally leaves Chats");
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
        assert!(rt.state.group_chat.error.is_none() && !rt.state.group_chat.job.is_pending(), "an empty chat is not created");
        let bot = rt.state.catalog.project_bots[0].id.clone();
        press(&mut rt, &format!("group-member/{bot}"));
        settle(&mut rt);
        press(&mut rt, "group-create");
        let start = std::time::Instant::now();
        let result = loop {
            if let Some(result) = rt.state.group_chat.job.take() { break result; }
            assert!(start.elapsed().as_secs() < 10, "the create request never finished");
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        assert!(result.is_err(), "a chat with a member is sent to the host (unreachable here)");
    }
}

#[cfg(test)]
mod whimsy_tests {
    #[test]
    fn generic_thinking_steps_read_as_rotating_words() {
        let now = crate::work_area_project::models::now_secs();
        let fmt = |secs: i64| time::OffsetDateTime::from_unix_timestamp(secs).unwrap()
            .format(&time::format_description::well_known::Rfc3339).unwrap();
        let word = crate::workspace_view::whimsy_for_test(Some(&fmt(now)));
        assert!(word.ends_with('…') && word != "Thinking…");
        let later = crate::workspace_view::whimsy_for_test(Some(&fmt(now - 7)));
        assert_ne!(word, later, "the word moves on after a few seconds");
        assert!(!crate::workspace_view::whimsy_for_test(None).is_empty());
    }
}
