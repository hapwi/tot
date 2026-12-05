use super::{BODY, Colors, LABEL, META, State, TITLE, label, open_channels, panel_frame};
use crate::{
    desktop_surfaces::ui::{banner, input_field, primary_button, secondary_button, well_box},
    groups::{self, Message, Person, Snapshot, View},
};
use rune::{El, Key, ScrollSpec, TextStyle, col, el, row, text_input};

const ROOM_TITLE: TextStyle = TextStyle::new(17., 600.).lh(23.);

fn section(title: &str, detail: &str, c: &Colors) -> El {
    col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(2.)
        .child(label(title, ROOM_TITLE, c.text).w_full().max_lines(1))
        .child(label(detail, META, c.muted).w_full().wrap())
}

fn kind(person: &Person) -> &str {
    match person.kind.as_str() {
        "tot" => "Main Tot",
        "project" => "Project bot",
        "persona" => "Persona",
        _ => "Person",
    }
}

fn mark(person: &Person, c: &Colors) -> El {
    let letter = person
        .name
        .chars()
        .next()
        .map(|ch| ch.to_uppercase().to_string())
        .unwrap_or_else(|| "?".into());
    let tone = if person.kind == "person" {
        c.secondary
    } else {
        c.accent
    };
    el().size(30., 30.)
        .radius(9.)
        .fill(tone.alpha(0.12))
        .center()
        .child(label(&letter, LABEL, tone))
}

fn step_back(s: &State, c: &Colors) -> El {
    let text = match s.groups.view {
        View::Room | View::Create => "All groups",
        View::Members | View::Add => "Back to chat",
        View::List => "Back to chat",
    };
    secondary_button(
        "group-back".into(),
        text,
        false,
        false,
        c,
        |s: &mut State| s.groups.back(),
    )
}

fn roster_person(p: &Person, actor_id: &str, right: Option<El>, c: &Colors) -> El {
    let detail = match (p.handle.as_deref(), p.scope.as_deref(), p.kind.as_str()) {
        (Some(handle), Some(project), "persona") => format!("@{handle} · {project} persona"),
        (Some(handle), _, _) => format!("@{handle} · {}", kind(p)),
        (None, Some(project), "persona") => format!("Persona · {project}"),
        _ => kind(p).into(),
    };
    row()
        .w_full()
        .min_h(52.)
        .px(10.)
        .py(5.)
        .gap(10.)
        .items_center()
        .child(mark(p, c))
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .shrink()
                .gap(2.)
                .child(
                    label(
                        &if p.id == actor_id {
                            format!("{} (you)", p.name)
                        } else {
                            p.name.clone()
                        },
                        LABEL,
                        c.text,
                    )
                    .w_full()
                    .max_lines(1),
                )
                .child(label(&detail, META, c.muted).w_full().wrap()),
        )
        .children(right)
}

fn timeline_message(s: &State, snapshot: &Snapshot, msg: &Message, c: &Colors) -> El {
    let author = snapshot.members.iter().find(|p| p.id == msg.author_id);
    let is_directed = msg.mentions.contains(&snapshot.actor_id);
    let minute = msg
        .created_at
        .get(11..16)
        .map(|value| format!("{value} UTC"))
        .unwrap_or_default();
    let mut body = col().grow(1.).shrink().min_w(0.).gap(4.).child(
        row()
            .w_full()
            .gap(8.)
            .items_center()
            .child(
                label(
                    author.map_or("Unknown member", |p| p.name.as_str()),
                    TITLE,
                    c.text,
                )
                .max_lines(1)
                .min_w(0.)
                .shrink(),
            )
            .children(author.map(|p| {
                label(
                    if p.id == snapshot.actor_id {
                        "You"
                    } else {
                        kind(p)
                    },
                    META,
                    c.muted,
                )
                .max_lines(1)
                .min_w(0.)
                .shrink()
            }))
            .child(label(&minute, META, c.muted)),
    );
    if msg.replies_to.is_some() || is_directed {
        body = body.child(label(
            if is_directed {
                "Mentioned you"
            } else {
                "Reply"
            },
            META,
            if is_directed { c.accent } else { c.muted },
        ));
    }
    body = body.child(label(&msg.text, BODY, c.prose).w_full().wrap());
    for delivery in s
        .groups
        .older_deliveries
        .iter()
        .chain(&snapshot.deliveries)
        .filter(|d| d.message_id == msg.id && d.state != "completed")
    {
        let name = snapshot
            .members
            .iter()
            .find(|p| p.id == delivery.member_id)
            .map_or("Participant", |p| p.name.as_str());
        let status = delivery
            .detail
            .as_deref()
            .unwrap_or(match delivery.state.as_str() {
                "queued" => "Reply queued",
                "running" => "Replying…",
                _ => "Reply unavailable",
            });
        body = body.child(
            label(
                &format!("{name} · {status}"),
                META,
                if ["blocked", "failed"].contains(&delivery.state.as_str()) {
                    c.waiting
                } else {
                    c.muted
                },
            )
            .w_full()
            .wrap()
            .role("status"),
        );
    }
    if s.can_chat && msg.author_id == snapshot.actor_id {
        for target in snapshot.members.iter().filter(|p| {
            p.kind == "project"
                && msg.mentions.contains(&p.id)
                && s.catalog
                    .project_bots
                    .iter()
                    .any(|channel| channel.id == p.id)
        }) {
            let id = target.id.clone();
            let text = msg.text.clone();
            body = body.child(row().w_full().child(secondary_button(
                format!("group-handoff/{}/{}", msg.id, target.id),
                &format!("Draft in {}", target.name),
                false,
                false,
                c,
                move |s: &mut State| {
                    if !s.catalog.project_bots.iter().any(|bot| bot.id == id) {
                        return;
                    }
                    s.open(super::Page::Project(id.clone()));
                    if s.editor.text.trim() != text
                        && !s.editor.text.ends_with(&format!("\n\n{text}"))
                    {
                        let prefix = if s.editor.text.trim().is_empty() {
                            ""
                        } else {
                            "\n\n"
                        };
                        s.editor.set_caret(s.editor.text.len());
                        s.editor.insert(&format!("{prefix}{text}"));
                    }
                },
            )));
        }
    }
    let item = row()
        .key(format!("group-message/{}", msg.id))
        .w_full()
        .gap(10.)
        .items_start()
        .px(8.)
        .py(8.)
        .radius(8.)
        .child(author.map_or_else(|| el().size(30., 30.), |p| mark(p, c)))
        .child(body);
    if is_directed {
        item.fill(c.accent.alpha(0.07))
    } else {
        item
    }
}

fn listing(snapshot: &Snapshot, c: &Colors) -> El {
    let mut list = col()
        .w_full()
        .gap(5.)
        .child(label("Your conversations", TITLE, c.text).w_full());
    if snapshot.rooms.is_empty() {
        return list.child(well_box(
            col()
                .w_full()
                .padding(14.)
                .gap(3.)
                .child(label("No groups yet", TITLE, c.text))
                .child(
                    label(
                        "Start a group for people and bots to coordinate in one place.",
                        BODY,
                        c.muted,
                    )
                    .w_full()
                    .wrap(),
                ),
            c,
            10.,
        ));
    }
    list = list.child(
        col()
            .w_full()
            .gap(5.)
            .children(snapshot.rooms.iter().map(|room| {
                let id = room.id.clone();
                row()
                    .key(format!("group-room/{id}"))
                    .w_full()
                    .min_h(54.)
                    .px(12.)
                    .gap(12.)
                    .items_center()
                    .radius(9.)
                    .fill(c.card)
                    .hover_fill(c.well_hover)
                    .border(1., c.edge_soft)
                    .role("button")
                    .label(&room.title)
                    .focusable(true)
                    .on_press(move |s: &mut State| groups::open(s, id.clone()))
                    .child(label("#", ROOM_TITLE, c.accent))
                    .child(
                        col()
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .gap(2.)
                            .child(label(&room.title, TITLE, c.text).w_full().max_lines(1))
                            .child(label(
                                &format!("{} participants", room.member_count.unwrap_or(1)),
                                META,
                                c.muted,
                            )),
                    )
                    .child(label("›", ROOM_TITLE, c.muted))
            })),
    );
    list
}

fn form(s: &State, snapshot: &Snapshot, c: &Colors) -> El {
    let creating = s.groups.view == View::Create;
    let mut panel = col().w_full().gap(10.);
    if creating {
        panel = panel.child(input_field(
            "group-title",
            &s.groups.title,
            "Group name",
            "e.g. Launch planning",
            c,
            |s: &mut State| &mut s.groups.title,
        ));
    }
    panel = panel.child(label("Choose participants", TITLE, c.text))
        .child(label("People can read the full shared history when added. Bots answer from what’s shared in the group and get no new project or account access.", META, c.muted).w_full().wrap());
    if snapshot.candidates.is_empty() {
        panel = panel.child(label("No more participants are available.", BODY, c.muted).wrap());
    }
    panel.child(
        col()
            .w_full()
            .gap(2.)
            .children(snapshot.candidates.iter().map(|p| {
                let id = p.id.clone();
                let selected = s.groups.selected.contains(&id);
                let text = if selected { "Selected" } else { "Select" };
                roster_person(
                    p,
                    "",
                    Some(secondary_button(
                        format!("group-select/{id}"),
                        text,
                        selected,
                        s.groups.pending.is_some(),
                        c,
                        move |s: &mut State| {
                            if !s.groups.selected.remove(&id) {
                                s.groups.selected.insert(id.clone());
                            }
                        },
                    )),
                    c,
                )
            })),
    )
}

fn roster(s: &State, snapshot: &Snapshot, c: &Colors) -> El {
    col()
        .w_full()
        .gap(5.)
        .child(label("Participants", TITLE, c.text))
        .child(
            label(
                "Choose a mention to address someone in chat.",
                META,
                c.muted,
            )
            .w_full()
            .wrap(),
        )
        .children(snapshot.members.iter().map(|p| {
            let action = p
                .handle
                .clone()
                .filter(|_| s.can_chat && p.id != snapshot.actor_id)
                .map(|handle| {
                    secondary_button(
                        format!("group-mention/{}", p.id),
                        "Mention",
                        false,
                        false,
                        c,
                        move |s: &mut State| groups::invite(s, &handle),
                    )
                });
            roster_person(p, &snapshot.actor_id, action, c)
        }))
}

fn composer(s: &State, snapshot: &Snapshot, c: &Colors) -> El {
    let mut panel = col().w_full().gap(7.);
    if !s.can_chat {
        return panel.child(label("This device has read-only access.", META, c.muted));
    }
    let Some(room) = &snapshot.room else {
        return panel;
    };
    let Some(edit) = s.groups.drafts.get(&room.id) else {
        return panel;
    };
    let id = room.id.clone();
    panel = panel
        .child(well_box(
            col()
                .w_full()
                .gap(3.)
                .padding(8.)
                .child(rune::auto_grow(
                    text_input(edit, BODY)
                        .w_full()
                        .wrap_anywhere()
                        .key("group-message-draft")
                        .color(c.text)
                        .label("Message group")
                        .placeholder("Write to the group…", c.muted)
                        .on_edit(move |s: &mut State| {
                            s.groups.drafts.entry(id.clone()).or_default()
                        })
                        .on_input_key(|s: &mut State, ev, _| {
                            if ev.key == Key::Enter && !ev.mods.shift {
                                groups::post(s);
                                return true;
                            }
                            false
                        }),
                    1,
                    5,
                ))
                .child(
                    row()
                        .w_full()
                        .gap(8.)
                        .items_center()
                        .child(secondary_button(
                            "group-mention-picker".into(),
                            "@ Mention",
                            false,
                            false,
                            c,
                            |s: &mut State| s.groups.view = View::Members,
                        ))
                        .child(el().grow(1.))
                        .child(primary_button(
                            "group-send",
                            if s.groups.sending {
                                "Sending…"
                            } else {
                                "Send"
                            },
                            edit.text.trim().is_empty() || s.groups.pending.is_some(),
                            c,
                            groups::post,
                        )),
                ),
            c,
            10.,
        ))
        .child(
            label(
                "Only mentioned bots reply. Posts without a mention stay in chat.",
                META,
                c.muted,
            )
            .w_full()
            .wrap(),
        );
    panel
}

pub(super) fn pane(s: &State, c: &Colors, compact: bool, docked: bool) -> El {
    let groups = &s.groups;
    let snapshot = groups.snapshot.as_ref();
    let room = snapshot.and_then(|snapshot| snapshot.room.as_ref());
    let (title, subtitle) = match groups.view {
        View::List => (
            "Groups".to_owned(),
            "Shared workspaces for people and bots".to_owned(),
        ),
        View::Create => (
            "New group".into(),
            "Start with an empty shared history".into(),
        ),
        View::Add => (
            "Add participants".into(),
            room.map_or("", |r| r.title.as_str()).into(),
        ),
        View::Members => (
            "Members".into(),
            room.map_or("", |r| r.title.as_str()).into(),
        ),
        View::Room => (
            room.map_or_else(|| "Group".into(), |r| format!("# {}", r.title)),
            snapshot.map_or_else(
                || "Shared conversation".into(),
                |snap| format!("{} participants · Shared conversation", snap.members.len()),
            ),
        ),
    };
    let side = if compact { 12. } else { 24. };
    let mut header = col()
        .w_full()
        .items_center()
        .px(side)
        .pt(8.)
        .pb(10.)
        .gap(8.)
        .border_sides([0., 0., 1., 0.], c.edge_soft);
    let mut controls = row().w_full().max_w(760.).gap(8.).items_center();
    if s.embedded {
        controls = controls.child(open_channels(c));
    }
    if docked {
        controls = controls.pl((super::SIDEBAR_DOCK_CLEARANCE - side).max(0.));
    }
    if groups.view != View::List {
        controls = controls.child(step_back(s, c));
    }
    if groups.view == View::List && snapshot.is_some_and(|snap| snap.can_create) {
        controls = controls.child(el().grow(1.)).child(primary_button(
            "group-new",
            "New group",
            groups.pending.is_some(),
            c,
            |s: &mut State| groups::choose(s, View::Create),
        ));
    }
    if groups.view == View::Room {
        controls = controls.child(el().grow(1.)).child(secondary_button(
            "group-members".into(),
            "Members",
            false,
            room.is_none(),
            c,
            |s: &mut State| s.groups.view = View::Members,
        ));
    }
    if groups.view == View::Members && snapshot.is_some_and(|snap| snap.can_edit) {
        controls = controls.child(el().grow(1.)).child(primary_button(
            "group-add",
            "Add members",
            groups.pending.is_some(),
            c,
            |s: &mut State| groups::choose(s, View::Add),
        ));
    }
    if groups.view != View::List
        || s.embedded
        || docked
        || snapshot.is_some_and(|snap| snap.can_create)
    {
        header = header.child(controls);
    }
    header = header.child(
        row()
            .w_full()
            .max_w(760.)
            .child(section(&title, &subtitle, c)),
    );
    let timeline = groups.view == View::Room;
    let mut body = col().w_full().max_w(760.).gap(8.);
    if let Some(snapshot) = snapshot {
        body = body.child(match groups.view {
            View::List => listing(snapshot, c),
            View::Create | View::Add => form(s, snapshot, c),
            View::Members => roster(s, snapshot, c),
            View::Room => col().w_full().gap(3.)
                .children(groups.before().map(|cursor| secondary_button(
                    "group-older".into(), "Load older messages", false, false, c,
                    move |s: &mut State| groups::read(s, Some(cursor)))))
                .children((snapshot.messages.is_empty() && groups.older.is_empty()).then(||
                    well_box(col().w_full().gap(4.).padding(14.)
                        .child(label("This group is ready", TITLE, c.text))
                        .child(label("Post an update or mention a participant to start the conversation.",
                            BODY, c.muted).w_full().wrap()), c, 10.)))
                .children(groups.older.iter().chain(&snapshot.messages)
                    .map(|message| timeline_message(s, snapshot, message, c))),
        });
    } else if let Some(error) = &groups.read_error {
        body = body.child(banner(error, true, c));
    } else {
        body = body.child(label("Loading group…", BODY, c.muted).role("status"));
    }
    let mut footer = col().w_full().max_w(760.).gap(8.);
    if let Some(error) = &groups.read_error
        && snapshot.is_some()
    {
        footer = footer.child(banner(&format!("Showing saved messages. {error}"), true, c));
    }
    if let Some(error) = &groups.write_error {
        footer = footer.child(banner(error, true, c));
        if groups.pending.is_some() {
            footer = footer.child(secondary_button(
                "group-retry".into(),
                "Retry original update",
                false,
                groups.sending,
                c,
                |s: &mut State| groups::write(s, None),
            ));
        }
    }
    if timeline && let Some(snapshot) = snapshot {
        footer = footer.child(composer(s, snapshot, c));
    } else if matches!(groups.view, View::Create | View::Add) && snapshot.is_some() {
        let creating = groups.view == View::Create;
        let invalid = if creating {
            groups.title.text.trim().is_empty()
        } else {
            groups.selected.is_empty()
        };
        footer = footer.child(primary_button(
            "group-save",
            if creating {
                "Create group"
            } else {
                "Add selected"
            },
            invalid || groups.pending.is_some(),
            c,
            groups::save_members,
        ));
    }
    panel_frame(
        col()
            .key("groups-pane")
            .grow(1.)
            .shrink()
            .min_w(0.)
            .h_full()
            .min_h(0.)
            .child(header)
            .child(
                col()
                    .key(format!(
                        "group-scroll/{:?}/{}",
                        groups.view as u8,
                        groups.room_id.as_deref().unwrap_or("")
                    ))
                    .w_full()
                    .grow(1.)
                    .shrink()
                    .min_h(0.)
                    .items_center()
                    .px(side)
                    .py(12.)
                    .scroll(ScrollSpec {
                        stick_bottom: timeline && groups.older_cursor.is_none(),
                    })
                    .child(body),
            )
            .child(col().w_full().items_center().px(side).pb(12.).child(footer)),
        c,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{find, press, settle, state};
    use rune::{Env, Runtime};
    use serde_json::json;

    fn fixture_snapshot(room: bool) -> Snapshot {
        let two_projects =
            json!({ "id":"shared-rollout", "title":"Shared rollout", "memberCount":5 });
        let writing = json!({ "id":"writing-desk", "title":"Writing desk", "memberCount":3 });
        let members = json!([
            {"id":"person:host","name":"Alex","kind":"person","handle":"alex"},
            {"id":"person:lee","name":"Lee","kind":"person","handle":"lee"},
            {"id":"project","name":"Field Notes","kind":"project","handle":"field-notes"},
            {"id":"studio","name":"Studio","kind":"project","handle":"studio"},
            {"id":"tot:main","name":"Tot","kind":"tot","handle":"tot"}
        ]);
        serde_json::from_value(json!({
            "rooms":[two_projects,writing],
            "room":if room { two_projects } else { serde_json::Value::Null },
            "members":if room { members } else { json!([]) },
            "messages":if room { json!([
                {"seq":1,"id":"first","createdAt":"2026-12-05T19:02:00Z","authorId":"person:host",
                 "text":"We have one review window for both projects. @field-notes can you outline the dependency?",
                 "mentions":["project"]},
                {"seq":2,"id":"routed","createdAt":"2026-12-05T19:03:00Z","authorId":"project",
                 "text":"We need the shared glossary before we freeze the export. @studio can you confirm the design cutoff?",
                 "mentions":["studio"],"repliesTo":"first"},
                {"seq":3,"id":"second","createdAt":"2026-12-05T19:05:00Z","authorId":"person:lee",
                 "text":"I’ll keep the review notes here.", "mentions":[]}
            ]) } else { json!([]) },
            "deliveries":if room { json!([{"messageId":"routed","memberId":"studio","state":"running"}]) } else { json!([]) },
            "candidates":[
                {"id":"editor","name":"Editor","kind":"persona"},
                {"id":"planner","name":"Planner","kind":"persona"}
            ],
            "canEdit": true, "canCreate":true, "actorId":"person:host"
        })).unwrap()
    }

    fn fixture(room: bool, narrow: bool) -> State {
        let mut s = state("http://127.0.0.1:1", narrow);
        s.groups.open = true;
        if room {
            let id = "shared-rollout".to_owned();
            s.groups.view = View::Room;
            s.groups.drafts.entry(id.clone()).or_default();
            s.groups.room_id = Some(id);
        }
        s.groups.snapshot = Some(fixture_snapshot(room));
        s
    }

    #[test]
    fn shared_groups_navigates_mentions_and_stages_project_work_at_two_widths() {
        for width in [390., 1120.] {
            let mut rt = Runtime::new(
                fixture(false, width < 400.),
                crate::view,
                (width, 760.),
                Env::new(true, 1.),
            );
            settle(&mut rt);
            assert!(find(&rt, "group-room/shared-rollout").is_some());
            assert!(find(&rt, "group-room/writing-desk").is_some());
            press(&mut rt, "group-new");
            settle(&mut rt);
            assert!(find(&rt, "group-select/editor").is_some());
            press(&mut rt, "group-select/editor");
            assert!(rt.state.groups.selected.contains("editor"));
            press(&mut rt, "group-back");
            rt.state.groups.snapshot = Some(fixture_snapshot(false));
            rt.invalidate();
            settle(&mut rt);
            press(&mut rt, "group-room/shared-rollout");
            assert_eq!(rt.state.groups.room_id.as_deref(), Some("shared-rollout"));
            rt.state.groups.snapshot = Some(fixture_snapshot(true));
            rt.invalidate();
            settle(&mut rt);
            for key in [
                "group-message/first",
                "group-message/routed",
                "group-message-draft",
                "group-send",
            ] {
                let [x, _, w, _] =
                    find(&rt, key).unwrap_or_else(|| panic!("{width}: missing {key}"));
                assert!(
                    x >= 0. && x + w <= width + 1.,
                    "{width}: {key} outside pane"
                );
            }
            press(&mut rt, "group-members");
            settle(&mut rt);
            press(&mut rt, "group-add");
            settle(&mut rt);
            assert!(find(&rt, "group-select/planner").is_some());
            press(&mut rt, "group-back");
            settle(&mut rt);
            press(&mut rt, "group-mention-picker");
            settle(&mut rt);
            press(&mut rt, "group-mention/studio");
            settle(&mut rt);
            assert_eq!(rt.state.groups.drafts["shared-rollout"].text, "@studio ");
            assert!(find(&rt, "group-send").is_some());
            press(&mut rt, "group-handoff/first/project");
            assert_eq!(rt.state.page, super::super::Page::Project("project".into()));
            assert!(!rt.state.groups.open);
            assert!(
                rt.state
                    .editor
                    .text
                    .starts_with("We have one review window")
            );
            assert!(!rt.state.groups.sending, "staging never sends the request");
        }
    }

    #[test]
    fn shared_groups_native_snapshots() {
        let Ok(dir) = std::env::var("TOT_GROUP_SNAP_DIR") else {
            return;
        };
        for (name, dims, size) in [
            ("narrow", (390., 760.), "390x760"),
            ("wide", (1120., 760.), "1120x760"),
        ] {
            for (stage, room) in [("directory", false), ("conversation", true)] {
                let out = format!("{dir}/{name}-{stage}.png");
                let spec = rune::AppSpec {
                    fonts: crate::APP_FONTS,
                    families: crate::APP_FAMILIES,
                    ..rune::AppSpec::new("Shared group", dims, || unreachable!(), crate::view)
                };
                rune::App::new(spec)
                    .init(move || fixture(room, dims.0 < 400.))
                    .args(
                        [
                            "--snap", &out, "--size", size, "--theme", "dark", "--settle",
                        ]
                        .map(String::from),
                    )
                    .try_run()
                    .unwrap();
            }
        }
    }
}
