use super::*;
use crate::transcript::Message;
use std::rc::Rc;

/// Keep the same scroll container and keys for messages, gaps and controls.
/// Special cards are ready elements. For normal history only the rows the
/// layout asks for create markdown, actions and handlers.
pub(super) struct Rows {
    root: El,
    window: Option<Vec<Slot>>,
}

struct Slot {
    key: String,
    row: Row,
}

enum Row {
    Ready(Box<El>),
    History {
        index: usize,
        group: Group,
        participants: Rc<Vec<(String, String)>>,
    },
}

#[derive(Clone, Copy)]
pub(super) struct Group {
    pub same_speaker_group: bool,
    pub earlier_request: bool,
    pub continues_project_reply: bool,
    pub follows_merge: bool,
    pub first_request: bool,
    pub from_main: bool,
    pub show_files: bool,
}

impl Group {
    fn continuation(self) -> bool {
        self.follows_merge || self.continues_project_reply
    }
}

impl Rows {
    pub fn new(root: El, windowed: bool) -> Self {
        Self { root, window: windowed.then(Vec::new) }
    }

    pub fn child(mut self, child: El) -> Self {
        if let Some(rows) = &mut self.window {
            let key = child.key_ref().map(str::to_owned).unwrap_or_else(|| format!("transcript-inline/{}", rows.len()));
            rows.push(Slot { key, row: Row::Ready(Box::new(child)) });
        } else {
            self.root = self.root.child(child);
        }
        self
    }

    pub fn children(mut self, children: impl IntoIterator<Item = El>) -> Self {
        for child in children { self = self.child(child); }
        self
    }

    pub fn windowed(&self) -> bool { self.window.is_some() }

    pub fn defer(&mut self, key: String, index: usize, group: Group, participants: &Rc<Vec<(String, String)>>) {
        self.window.as_mut().expect("windowed transcript").push(Slot {
            key,
            row: Row::History { index, group, participants: participants.clone() },
        });
    }

    /// `draft_rows` are the drafts this view already shows as their own cards.
    pub fn finish(self, style: Style, draft_rows: Vec<String>) -> El {
        let Some(rows) = self.window else { return self.root };
        let rows = Rc::new(rows);
        let keys = rows.clone();
        self.root.virtual_rows(rows.len(), 104.,
            move |_: &State, i| keys[i].key.clone().into(),
            move |s: &State, i| match &rows[i].row {
                Row::Ready(item) => (**item).clone(),
                Row::History { index, group, participants } => {
                    // Scroll-only remounts use the current state. Don't show a
                    // different message if a page was prepended in the meantime.
                    let message = if *index < s.older_messages.len() {
                        s.older_messages.get(*index)
                    } else {
                        s.messages.get(*index - s.older_messages.len())
                    };
                    let Some(message) = message else { return el() };
                    let key = &rows[i].key;
                    let entry = key.strip_prefix("continuation/").unwrap_or(key);
                    if entry_key(message, *index) != entry { return el() }
                    let project = style.project_id.as_ref().and_then(|id|
                        s.catalog.project_bots.iter().find(|p| &p.id == id));
                    let Some((speaker, body)) = message.presentation(&s.catalog, &style.assistant, project) else { return el() };
                    let streaming = message.streaming
                        || message.id.as_deref().is_some_and(|id| s.stream_reveal.shown(id).is_some());
                    // Only visible rows look up pull request status. A row without a
                    // link keeps the same memo when that status changes.
                    let live_prs = if message.role == "assistant" && !streaming
                        && pull_request_links::contains_pull_host(body) {
                        pull_request_links::LiveRefs::for_chat(s, &draft_rows)
                    } else { Default::default() };
                    style.render(s, message, (project, speaker, body), *group, result_cards::ReplyKeys {
                        entry, palette: &style.palette, participants, verified_merges: &[], live_prs,
                    })
                }
            }).virtual_overscan(0.5, 0.5)
    }
}

pub(super) struct Style {
    pub c: Colors,
    pub prose: rune_kit::MarkdownStyle,
    pub thread_body: TextStyle,
    pub palette: String,
    pub assistant: String,
    pub project_id: Option<String>,
    pub column: f32,
    pub bubble_width: f32,
    pub in_worker: bool,
}

impl Style {
    pub fn render(&self, s: &State, message: &Message, (project, speaker, body): (Option<&Channel>, &str, &str),
        group: Group, links: result_cards::ReplyKeys<'_>) -> El {
        let Group { same_speaker_group, earlier_request, continues_project_reply, follows_merge, first_request, from_main, show_files } = group;
        let result_cards::ReplyKeys { entry, palette, verified_merges, live_prs, participants } = links;
        let entry = entry.to_owned();
        let (c, column, bubble_width, in_worker) = (self.c, self.column, self.bubble_width, self.in_worker);
        let (prose, thread_body, assistant) = (&self.prose, self.thread_body, self.assistant.as_str());
        let main_assistant = s.page == Page::Main && message.role == "assistant";
        let project_chat = matches!(s.page, Page::Project(_) | Page::ProjectThread { .. });
        let report = message.project_request.as_deref().filter(|_| project_chat && message.role == "assistant");
        let handoff = message.is_handoff();
        let mine = message.is_own_message();
        let project_prompt = project_chat && handoff;
        let trailing = mine || handoff && (project_chat || in_worker || matches!(s.page, Page::Persona { .. }));
        let sender_id = message.assistant_sender();
        let continuation = group.continuation().then(|| format!("continuation/{entry}"));
        let found = s.chat_find.current.as_deref() == Some(continuation.as_deref().unwrap_or(&entry));
        let paced = message.id.as_deref().and_then(|id| s.stream_reveal.shown(id));
        let streaming = message.streaming || paced.is_some();
        let paced_body = paced_slice(&message.text, body, paced);
        let delivery_unconfirmed = message.delivery.as_ref()
            .is_some_and(|receipt| receipt.phase == crate::host::SendPhase::Unconfirmed);
        let build_entry = || {
            #[cfg(test)]
            crate::performance::BUILT_ROWS.update(|n| n + 1);
            let mut item = col()
                .key(entry.clone())
                .w(column)
                .gap(6.)
                .items_start();
            if found { item = item.radius(7.).fill(c.action.alpha(0.13)); }
            if follows_merge {
                item = item.mt(-9.).pl(11.).border_sides([0., 0., 0., 1.], c.edge_top);
            } else if continues_project_reply {
                item = item.mt(-8.);
            }
            if trailing {
                item = item.items_end();
            }
            if first_request && report.is_some() {
                item = item.child(tot_activity(s, format!("received/{entry}"), "Message from", &c));
            }
            if project_prompt {
                item = item.child(col().key(format!("received/{entry}")).w_full().items_center()
                    .child(handoff_sender(s, message, speaker, project, &entry, column, &c)));
            } else if handoff {
                let width = if trailing { bubble_width } else { column };
                item = item.child(handoff_sender(s, message, speaker, project, &entry, width, &c));
            }
            if trailing {
                if mine && s.page == Page::Main && let Some((id, historical_name)) = message.addressed_recipient() {
                    let to = composer_commands::Recipient::lookup(&s.catalog, &id).unwrap_or_else(|| composer_commands::Recipient {
                        project: id.starts_with("project-bot-"), name: historical_name.unwrap_or_else(|| id.clone()), id,
                    });
                    item = item.child(addressed_label(s, &to, format!("{entry}/recipient"), &c));
                }
                if !from_main && !body.is_empty() {
                    let ident = message_row_id(message).unwrap_or(body);
                    let bubble = user_text_bubble(s, body, BubbleKeys { ident, entry: &entry }, handoff && in_worker, bubble_width, &c,
                        message.question_answers.as_deref().filter(|answers| !answers.is_empty()));
                    item = item.child(bubble);
                }
                if show_files {
                    item = item.child(composer_files::sent_files(s, &entry, &message.photos, bubble_width, true, &c));
                }
                if let Some(status) = message.queue_status {
                    item = item.child(if matches!(s.page, Page::Project(_) | Page::ProjectThread { .. }) {
                        let icon = match status {
                            crate::transcript::QueueStatus::Queued => &icons::STATUS_WAITING,
                            crate::transcript::QueueStatus::Held => &icons::STATUS_PAUSED,
                        };
                        outgoing_status(&entry, status.label(), icon, &c)
                    } else {
                        label(status.label(), META, c.muted).role("status")
                    });
                } else if delivery_unconfirmed {
                    item = item.child(label("Delivery unconfirmed", META, c.muted).role("status")
                        .help("Message saved. Tot did not resend it."));
                }
            } else {
                let result = worker_result_message(message, body);
                let inset = handoff && result.is_none();
                let shown = result.as_ref().map_or(paced_body, |result| result.details.as_str());
                let content = result_cards::markdown(shown, prose, &c, s, result_cards::ReplyKeys {
                    entry: &entry, palette, verified_merges, live_prs, participants,
                }, message, streaming);
                if main_assistant && !same_speaker_group && let Some(id) = sender_id {
                    let to = composer_commands::Recipient::lookup(&s.catalog, id).unwrap_or_else(|| composer_commands::Recipient {
                        id: id.to_owned(), name: speaker.to_owned(), project: id.starts_with("project-bot-"),
                    });
                    let role = if to.project { "Project" } else { "Persona" };
                    let mut heading = row().key(format!("{entry}/sender")).min_h(22.).items_center().gap(7.)
                        .role("group").label(format!("Message from {} · {role}", to.name))
                        .child(label("Message from", META, c.muted))
                        .child(recipient_mark(s, &to, 17., &c).key(format!("{entry}/avatar")))
                        .child(label(speaker, SECTION, c.secondary).shrink().min_w(0.).max_lines(1));
                    if let Some(page) = bot_page(s, id) {
                        heading = heading.role("button").focusable(true).press_on_return()
                            .cursor(Cursor::Pointer).on_press(move |s: &mut State| s.open(page.clone()));
                    }
                    item = item.child(heading);
                } else if !handoff {
                    if speaker != assistant && !same_speaker_group {
                        item = item.child(role_pill(speaker, &c));
                    }
                    if earlier_request {
                        item = item.child(label("Earlier request", META, c.secondary)
                            .key(format!("{entry}/earlier-request")).max_lines(1));
                    }
                }
                if let Some(result) = result {
                    let ident = message_row_id(message).unwrap_or(body).to_owned();
                    let open = s.expanded_messages.contains(&ident);
                    let (icon, tint, outcome) = if result.failed {
                        (&icons::STATUS_FAILED, c.error, "Failed")
                    } else {
                        (&icons::STATUS_DONE, c.working, "Done")
                    };
                    let subject = if result.subject.is_empty() { "Worker result" } else { result.subject };
                    let heading = row().key(format!("{entry}/worker-result-heading")).w_full().gap(8.).items_center()
                        .child(glyph(icon, 14., tint).a11y_hidden())
                        .child(label(subject, LABEL, c.text).grow(1.).min_w(0.).wrap().max_lines(2))
                        .child(label(outcome, META, tint));
                    let anchor = format!("{entry}/worker-result");
                    let toggle = row().key(format!("{entry}/worker-result-toggle")).min_h(26.).px(6.).ml(-6.).gap(5.)
                        .items_center().radius(7.).role("button").label(if open { "Hide report" } else { "Show report" })
                        .expanded(open).focusable(true).cursor(rune::Cursor::Pointer).hover_fill(c.hover)
                        .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12., c.muted))
                        .child(label(if open { "Hide report" } else { "Show report" }, META, c.secondary))
                        .on_press_tx({
                            let anchor = anchor.clone();
                            move |s: &mut State, tx| {
                                tx.keep_on_screen(anchor.clone());
                                if !s.expanded_messages.remove(&ident) { s.expanded_messages.insert(ident.clone()); }
                            }
                        });
                    let mut card = col().key(anchor).w_full().max_w(560.).min_w(0.).gap(6.).px(14.).py(12.)
                        .role("group").label(format!("{subject} · {outcome}"))
                        .child(heading);
                    card = if open {
                        card.child(content.w_full())
                    } else {
                        card.children((!result.summary.is_empty()).then(||
                            label(&result.summary, thread_body, c.secondary).w_full().wrap().max_lines(2)))
                    };
                    item = item.child(well(card.child(toggle), &c, 14.));
                } else if inset && (!body.is_empty() || show_files) {
                    let mut bubble = col().key(format!("{entry}/agent-inset")).w(bubble_width).gap(8.);
                    if !body.is_empty() {
                        bubble = bubble.child(content.w_full());
                    }
                    if show_files {
                        bubble = bubble.child(composer_files::sent_files(s, &entry, &message.photos, bubble_width - 28., false, &c));
                    }
                    item = item.child(message_bubble(bubble, true, &c).corners([16., 16., 16., 6.]));
                } else if !body.is_empty() {
                    item = item.child(content.w_full());
                }
                if !inset && show_files {
                    item = item.child(composer_files::sent_files(s, &entry, &message.photos, column, false, &c));
                }
            }
            if report.is_some() {
                item = item.child(tot_activity(s, format!("messaged/{entry}"), "Messaged", &c));
            }
            message_actions::attach(item, s, &entry, message, body, (s.page == Page::Main).then_some(sender_id).flatten(), &c)
        };
        // A draft edit need not rebuild durable rows. Media and attributed rows can change
        // independently of text, so leave their previews, badges and names live.
        let stable = message.photos.is_empty() && sender_id.is_none() && !handoff && report.is_none()
            && !(mine && s.page == Page::Main && message.addressed_recipient().is_some())
            && !body.contains("![") && !body.contains("tot-result");
        let item = if stable {
            let expanded = s.expanded_messages.contains(message_row_id(message).unwrap_or(body));
            let menu = s.message_actions.as_ref().is_some_and(|(page, key)| page == &s.page && key == &entry);
            rune::memo::memo(
                &entry,
                (
                    (&s.page, participants, body, speaker, assistant, &message.role, same_speaker_group, earlier_request, (paced, streaming)),
                    (palette, c.dark, column.to_bits(), bubble_width.to_bits(), s.embedded, thread_body.family),
                    (found, expanded, menu, s.can_chat, message.queue_status, delivery_unconfirmed, follows_merge, continues_project_reply, verified_merges, live_prs.version()),
                ),
                build_entry,
            )
        } else {
            build_entry()
        };
        // Growth stacks space each direct child uniformly. Keep the tighter
        // margin for a continuation inside the measured row.
        let item = if let Some(continuation) = continuation {
            col().key(continuation).w(column).child(item)
        } else { item };
        let item = item.arrives_whole();
        if mine || message.role == "assistant" { item.instant_changes() } else { item }
    }
}
