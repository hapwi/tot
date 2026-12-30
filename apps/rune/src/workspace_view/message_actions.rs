//! Actions belong to a stable host message, including when history is paged or refreshed.
use super::{Colors, META, label};
use crate::State;
use rune::{Cursor, El, row};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Reply {
    pub id: String,
    pub excerpt: String,
    pub recipient: Option<String>,
}

pub(super) fn action(key: &str, name: &str, c: &Colors) -> El {
    row().key(key).min_h(28.).px(9.).items_center().radius(7.)
        .role("button").label(name).focusable(true).cursor(Cursor::Pointer)
        .hover_fill(c.hover).focus_fill(c.hover).child(label(name,META,c.secondary))
}

pub(super) fn attach(item: El, s: &State, key: &str, message: &crate::transcript::Message, body: &str, recipient: Option<&str>, c: &Colors) -> El {
    let entry_key = key.to_owned();
    let mut item = item.on_secondary_press(move |s: &mut State, _, tx| {
        s.message_actions = Some((s.page.clone(), entry_key.clone()));
        tx.focus_when_shown("message-action-copy", false);
    });
    if !s.message_actions.as_ref().is_some_and(|(p,k)| p == &s.page && k == key) { return item; }
    let copy = body.to_owned();
    let mut buttons = row().w_full().flex_wrap().items_center().gap(2.).radius(8.).fill(c.raised)
        .child(action("message-action-copy","Copy message",c)
            .on_press_tx(move |s: &mut State, tx| {
                tx.copy(copy.clone());
                s.message_actions = None;
            }));
    if let Some(id) = message.completed_reply_id().filter(|v| !v.is_empty()) && !s.page.is_worker() && s.can_chat {
        let reply = Reply { id: id.to_owned(), excerpt:body.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(180).collect(), recipient: recipient.map(str::to_owned) };
        buttons = buttons.child(action("message-action-reply","Reply",c).on_press_tx(move |s: &mut State,tx| {
            s.reply_drafts.insert(s.page.clone(),reply.clone());
            s.message_actions = None;
            tx.focus_when_shown("message",true);
        }));
    }
    if s.can_chat {
        buttons = super::recovery::actions(buttons, s, message, c);
    }
    buttons = buttons.child(action("message-action-close","Done",c).on_press(|s: &mut State| s.message_actions=None));
    item = item.child(buttons);
    item
}

pub(super) fn quote(s: &State, reply: &Reply, c: &Colors) -> El {
    let excerpt = if reply.excerpt.is_empty() { "Attachment" } else { &reply.excerpt };
    row().w_full().min_h(28.).px(8.).gap(8.).items_center().border_sides([0.,0.,0.,2.],c.accent)
        .child(label(excerpt, super::thread_font(s, META), c.secondary).max_lines(1).shrink().min_w(0.).grow(1.))
}

pub(super) fn preview(s: &State, c: &Colors) -> Option<El> {
    let reply = s.reply_drafts.get(&s.page)?;
    let target = reply.recipient.as_deref().map(|id| {
        let name = super::composer_commands::Recipient::lookup(&s.catalog, id).map_or_else(|| id.to_owned(), |to| to.name);
        format!("Reply to {name}")
    });
    let card = quote(s, reply, c).key("composer-reply").child(action("cancel-reply","Cancel reply",c)
        .on_press(|s: &mut State| { s.reply_drafts.remove(&s.page); }));
    Some(if let Some(target) = target {
        rune::col().w_full().gap(3.).child(label(&target, META, c.secondary)).child(card)
    } else { card })
}
