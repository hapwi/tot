use crate::State;
use rune::{Latest, TextEdit, Waker};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub rooms: Vec<Room>,
    pub room: Option<Room>,
    pub members: Vec<Person>,
    pub candidates: Vec<Person>,
    pub messages: Vec<Message>,
    pub deliveries: Vec<Delivery>,
    pub next_before: Option<i64>,
    pub can_create: bool,
    pub can_edit: bool,
    pub actor_id: String,
}

#[derive(Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Room {
    pub id: String,
    pub title: String,
    pub member_count: Option<u32>,
}

#[derive(Clone, PartialEq, Deserialize)]
pub(crate) struct Person {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub scope: Option<String>,
    pub handle: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub seq: i64,
    pub id: String,
    pub author_id: String,
    pub text: String,
    pub mentions: Vec<String>,
    pub replies_to: Option<String>,
    pub created_at: String,
}

#[derive(Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Delivery {
    pub message_id: String,
    pub member_id: String,
    pub state: String,
    pub detail: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    group_id: String,
}

pub(crate) struct ReadError {
    pub message: String,
    pub revoked: bool,
}

pub(crate) struct WriteError {
    pub message: String,
    pub uncertain: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum View {
    #[default]
    List,
    Room,
    Members,
    Create,
    Add,
}

#[derive(Default)]
pub(crate) struct Groups {
    pub open: bool,
    pub view: View,
    pub room_id: Option<String>,
    pub snapshot: Option<Snapshot>,
    pub title: TextEdit,
    pub selected: HashSet<String>,
    pub drafts: HashMap<String, TextEdit>,
    pub older: Vec<Message>,
    pub older_deliveries: Vec<Delivery>,
    pub older_cursor: Option<Option<i64>>,
    pub read_error: Option<String>,
    pub write_error: Option<String>,
    pub sending: bool,
    pub pending: Option<Value>,
    read: Latest<Result<Snapshot, ReadError>>,
    write: Latest<Result<Receipt, WriteError>>,
    reading: Option<Option<i64>>,
    next_read: f64,
}

impl Groups {
    pub fn set_waker(&self, wake: Waker) {
        self.read.set_waker(wake.clone());
        self.write.set_waker(wake);
    }

    pub fn back(&mut self) {
        match self.view {
            View::List => self.open = false,
            View::Room | View::Create => self.select(None),
            View::Members | View::Add => self.view = View::Room,
        }
    }

    fn select(&mut self, room: Option<String>) {
        if let Some(id) = &room {
            self.drafts.entry(id.clone()).or_default();
        }
        self.room_id = room;
        self.view = if self.room_id.is_some() {
            View::Room
        } else {
            View::List
        };
        self.read.cancel();
        self.reading = None;
        self.snapshot = None;
        self.older.clear();
        self.older_deliveries.clear();
        self.older_cursor = None;
        self.next_read = 0.;
        self.read_error = None;
    }

    pub fn before(&self) -> Option<i64> {
        self.older_cursor
            .unwrap_or_else(|| self.snapshot.as_ref()?.next_before)
    }

    pub fn wake_delay(&self, now: f64) -> Option<std::time::Duration> {
        (self.open && self.reading.is_none())
            .then(|| std::time::Duration::from_secs_f64((self.next_read - now).max(0.)))
    }
}

pub(crate) fn enter(s: &mut State) {
    s.leave_for_surface();
    s.surfaces.close();
    s.groups.open = true;
    s.groups.next_read = 0.;
    read(s, None);
}

pub(crate) fn open(s: &mut State, room: String) {
    s.groups.select(Some(room));
    read(s, None);
}

pub(crate) fn read(s: &mut State, before: Option<i64>) {
    if s.groups.reading.is_some() {
        return;
    }
    s.groups.reading = Some(before);
    let host = s.host.clone();
    s.groups
        .read
        .request((s.groups.room_id.clone(), before), move |(room, cursor)| {
            host.group_snapshot(room.as_deref(), cursor)
        });
}

pub(crate) fn choose(s: &mut State, view: View) {
    s.groups.view = view;
    s.groups.selected.clear();
    s.groups.title = TextEdit::new("");
}

pub(crate) fn invite(s: &mut State, name: &str) {
    if let Some(id) = &s.groups.room_id {
        let draft = s.groups.drafts.entry(id.clone()).or_default();
        if !draft.text.is_empty() && !draft.text.ends_with(char::is_whitespace) {
            draft.insert(" ");
        }
        draft.insert(&format!("@{name} "));
        s.groups.view = View::Room;
    }
}

pub(crate) fn save_members(s: &mut State) {
    let mut selected: Vec<_> = s.groups.selected.iter().collect();
    selected.sort();
    let input = if s.groups.view == View::Create {
        if s.groups.title.text.trim().is_empty() {
            return;
        }
        json!({ "action": "create", "requestId": uuid::Uuid::new_v4().to_string(),
            "title": s.groups.title.text, "participantIds": selected })
    } else {
        if selected.is_empty() {
            return;
        }
        json!({ "action": "add", "groupId": s.groups.room_id, "participantIds": selected })
    };
    write(s, Some(input));
}

pub(crate) fn post(s: &mut State) {
    if !s.can_chat || s.groups.pending.is_some() {
        return;
    }
    let Some(id) = &s.groups.room_id else {
        return;
    };
    let text = s.groups.drafts.get(id).map_or("", |edit| edit.text.trim());
    if text.is_empty() {
        return;
    }
    write(
        s,
        Some(
            json!({ "action": "post", "requestId": uuid::Uuid::new_v4().to_string(),
        "groupId": id, "text": text }),
        ),
    );
}

pub(crate) fn write(s: &mut State, input: Option<Value>) {
    if s.groups.sending || (s.groups.pending.is_some() && input.is_some()) {
        return;
    }
    if let Some(input) = input {
        s.groups.pending = Some(input);
    }
    let Some(input) = s.groups.pending.clone() else {
        return;
    };
    s.groups.sending = true;
    s.groups.write_error = None;
    let host = s.host.clone();
    s.groups
        .write
        .request(input, move |input| host.group_write(input));
}

pub(crate) fn poll(s: &mut State, now: f64) -> bool {
    let groups = &mut s.groups;
    let mut changed = false;
    if let Some(result) = groups.read.take() {
        let before = groups.reading.take().flatten();
        match result {
            Ok(mut snapshot) if before.is_some() => {
                groups.older.append(&mut snapshot.messages);
                groups.older.sort_by_key(|m| m.seq);
                groups.older_deliveries.append(&mut snapshot.deliveries);
                groups.older_cursor = Some(snapshot.next_before);
                groups.read_error = None;
                changed = true;
            }
            Ok(snapshot) => {
                if let Some(prior) = &groups.snapshot
                    && groups.older_cursor.is_some()
                    && let Some(first) = snapshot.messages.first()
                {
                    // Keep a previously loaded contiguous tail as the live page advances.
                    if prior
                        .messages
                        .last()
                        .is_some_and(|last| last.seq >= first.seq)
                    {
                        groups
                            .older
                            .extend(prior.messages.iter().filter(|m| m.seq < first.seq).cloned());
                        groups.older_deliveries.extend(
                            prior
                                .deliveries
                                .iter()
                                .filter(|d| groups.older.iter().any(|m| m.id == d.message_id))
                                .cloned(),
                        );
                    } else {
                        groups.older.clear();
                        groups.older_deliveries.clear();
                        groups.older_cursor = None;
                    }
                }
                changed =
                    groups.snapshot.as_ref() != Some(&snapshot) || groups.read_error.is_some();
                groups.snapshot = Some(snapshot);
                groups.read_error = None;
            }
            Err(error) => {
                if error.revoked {
                    groups.snapshot = None;
                    groups.older.clear();
                    groups.older_deliveries.clear();
                    groups.older_cursor = None;
                }
                changed = groups.read_error.as_ref() != Some(&error.message) || changed;
                groups.read_error = Some(error.message);
            }
        }
        groups.next_read = now + 2.5;
    }
    if let Some(result) = groups.write.take() {
        groups.sending = false;
        changed = true;
        match result {
            Ok(receipt) => {
                let input = groups.pending.take().unwrap_or(Value::Null);
                if input["action"] == "post" {
                    if let Some(draft) = groups.drafts.get_mut(&receipt.group_id)
                        && Some(draft.text.trim()) == input["text"].as_str()
                    {
                        *draft = TextEdit::new("");
                    }
                } else if groups.open
                    && ((input["action"] == "create" && groups.view == View::Create)
                        || (groups.view == View::Add
                            && groups.room_id.as_deref() == Some(&receipt.group_id)))
                {
                    groups.select(Some(receipt.group_id));
                }
                groups.next_read = 0.;
            }
            Err(error) => {
                if !error.uncertain {
                    groups.pending = None;
                }
                groups.write_error = Some(error.message);
            }
        }
    }
    if groups.open && now >= groups.next_read {
        read(s, None);
    }
    changed
}
