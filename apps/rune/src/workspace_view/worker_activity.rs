use crate::work_area_project::code::{geist, worker_diff};
use super::{Colors, LABEL, META, State, glyph, icons, label};
use crate::{hugeicons, transcript::{WorkerActivity, WorkerActivityKind, WorkerDetailState}};
use rune::{Cursor, El, TextStyle, col, el, row};

const COMMAND: TextStyle = TextStyle::new(12., 400.).lh(18.).mono();

use crate::{Page, host::HistoryCursor, transcript::Message};

pub(super) fn history_row(s: &State, before: Option<HistoryCursor>, width: f32, c: &Colors) -> Option<El> {
    let Page::Worker { thread, .. } = &s.page else { return None };
    let log = &s.worker_log;
    let current = log.before == before;
    let pending = current && log.pending();
    let error = current.then_some(log.error.as_deref()).flatten();
    if before.is_none() && !pending && error.is_none() { return None; }
    let key = match before {
        Some(HistoryCursor::Thread(position)) => format!("worker-activity-before/{position}"),
        _ => "worker-activity-tail".into(),
    };
    // Background refreshes with mounted rows should not flash a loading row.
    if before.is_none() && pending && log.initialized { return None; }
    let action = if error.is_some() { "Retry activity" } else { "Load earlier activity" };
    let mut body = col().key(key.clone()).w(width).items_start();
    if pending {
        return Some(body.child(label("Loading activity…", META, c.secondary).role("status")));
    }
    if let Some(error) = error {
        body = body.child(label(error, META, c.secondary).wrap().role("status"));
    }
    let thread = thread.clone();
    Some(body.child(row().key(format!("{key}/action")).px(9.)
        .min_h(if s.embedded { 44. } else { 30. }).items_center()
        .radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer)
        .role("button").label(action).focusable(true).press_on_return()
        .disabled(log.pending())
        .on_press(move |s: &mut State| s.worker_log.load(&s.host, &thread, before.clone(), s.wake.clone()))
        .child(label(action, META, c.secondary))))
}

pub(super) fn transcript(s: &State) -> (Vec<&Message>, Vec<(&Message, HistoryCursor)>) {
    let messages = s.older_messages.iter().chain(&s.messages);
    if !matches!(s.page, Page::Worker { .. }) || s.worker_log.segments.is_empty()
        || messages.clone().any(|message| message.worker_order().is_none())
    {
        return (messages.collect(), Vec::new());
    }
    let mut rows: Vec<_> = messages.chain(s.worker_log.segments.iter().flat_map(|segment| &segment.rows)).collect();
    rows.sort_by_key(|row| row.worker_order());
    // Message rows win over the deferred copy, including while they're streaming.
    rows.dedup_by_key(|row| row.worker_order());
    let gaps = s.worker_log.segments.iter().filter_map(|segment| {
        Some((segment.rows.first()?, segment.older.clone()?))
    }).collect();
    (rows, gaps)
}

pub(super) fn group(
    s: &State,
    entry: &str,
    steps: &[&WorkerActivity],
    width: f32,
    c: &Colors,
) -> El {
    let key = format!("{}{entry}", super::WORKER_ACTIVITY_DISCLOSURE_PREFIX);
    let live_key = format!("{key}-live");
    let open = s.expanded_messages.contains(&key)
        || steps.iter().any(|step| s.worker_log.detail(&step.id).is_some());
    // Only the close action needs owned ids. Collapsed groups render on every scroll.
    let ids: Vec<_> = if open { steps.iter().map(|step| step.id.clone()).collect() } else { Vec::new() };
    let active = steps.iter().rev().find(|step| step.active);
    let failed = steps.iter().filter(|step| step.status == "Failed").count();
    let stopped = steps.iter().filter(|step| step.status == "Stopped").count();
    let cancelled = steps.iter().filter(|step| step.status == "Cancelled").count();
    let declined = steps.iter().filter(|step| step.status == "Declined").count();
    let summary = if let [step] = steps {
        if let Some(preview) = &step.context.preview {
            if step.kind == WorkerActivityKind::Command {
                format!("{preview} · {}", step.status)
            } else {
                format!("{} · {preview} · {}", step.title, step.status)
            }
        } else {
            format!("{} · {}", step.title, step.status)
        }
    } else {
        let mut summary = activity_label(steps);
        if let Some(step) = active {
            if step.kind == WorkerActivityKind::Thought {
                let heading = step.context.preview.as_deref().and_then(reasoning_heading);
                summary.push_str(&heading.map_or_else(|| " · Thinking".to_owned(), |heading| format!(" · Thinking · {heading}")));
            } else {
                let active_label = step.context.preview.as_deref().unwrap_or(step.title.as_str());
                summary.push_str(&format!(" · {active_label} {}", step.status.to_lowercase()));
            }
        }
        for (count, status) in [(failed, "failed"), (stopped, "stopped"), (cancelled, "cancelled"), (declined, "declined")] {
            if count != 0 { summary.push_str(&format!(" · {count} {status}")); }
        }
        summary
    };
    let action = if open {
        "Hide work details"
    } else {
        "Show work details"
    };
    let decoration = if failed > 0 { &icons::STATUS_FAILED }
        else if steps.len() == 1 { step_icon(steps[0]) }
        else { &hugeicons::SOURCE_CODE };
    let header = disclosure(s, &key, open, &format!("{action}. {summary}"), c)
        .on_press(move |s: &mut State| {
            if open {
                s.expanded_messages.remove(&key);
                s.worker_log.close_details_in(&ids);
            } else {
                s.expanded_messages.insert(key.clone());
            }
        })
        .child(glyph(decoration, 16., if failed > 0 { c.error } else { c.secondary }))
        // In a narrow split, lead with what is happening now. The disclosure
        // and its accessible name still give the complete breakdown.
        .child(if let Some(step) = active {
            let compact;
            let line = if width < 440. && steps.len() > 1 {
                let current = if step.kind == WorkerActivityKind::Thought {
                    "Thinking".into()
                } else { format!("{} {}", step.title, step.status.to_lowercase()) };
                compact = if failed > 0 { format!("{current} · {failed} failed") }
                    else { format!("{current} · {} steps", steps.len()) };
                &compact
            } else { &summary };
            el().grow(1.).shrink().min_w(0.).help(summary.clone())
                .child(super::shimmer_text(s, &live_key, line, LABEL, c, c.secondary))
        } else {
            label(&summary, LABEL, c.secondary).grow(1.).shrink().min_w(0.).wrap().max_lines(2)
        })
        .child(chevron(open, c));
    let mut group = col().key(entry.to_owned()).w(width).mt(-6.).gap(2.).child(header);
    if open {
        group = group.child(col().pl(10.).gap(2.).children(steps.iter().map(|step| step_row(s, step, width, c))));
    }
    group
}

/// What a group of steps did, named by its main kind of work first: "Edited 2 files ·
/// 3 reads, 1 command", "Explored 4 files, 2 searches", "Ran 3 commands". Thoughts aren't
/// counted; the live line says when the worker is thinking.
pub(super) fn activity_label(steps: &[&WorkerActivity]) -> String {
    #[derive(Clone, Copy, PartialEq)]
    enum Work { Edit, Command, Read, Search, Web, Tool, Event }
    let work = |step: &WorkerActivity| match step.kind {
        WorkerActivityKind::Command => Some(Work::Command),
        WorkerActivityKind::Web => Some(Work::Web),
        WorkerActivityKind::Tool => Some(Work::Tool),
        WorkerActivityKind::File => {
            let title = step.title.to_ascii_lowercase();
            Some(if ["edit", "change", "write", "patch", "creat", "delet"].iter().any(|word| title.contains(word)) { Work::Edit }
                else if title.contains("search") { Work::Search } else { Work::Read })
        }
        WorkerActivityKind::Error | WorkerActivityKind::Event => Some(Work::Event),
        WorkerActivityKind::Thought => None,
    };
    let order = [Work::Edit, Work::Command, Work::Read, Work::Search, Work::Web, Work::Tool, Work::Event];
    let mut totals = [0usize; 7];
    for step in steps {
        if let Some(kind) = work(step) { totals[kind as usize] += 1; }
    }
    let counts: Vec<_> = order.into_iter().zip(totals).filter(|(_, count)| *count > 0).collect();
    let plural = |count: usize, one: &str, many: &str| format!("{count} {}", if count == 1 { one } else { many });
    let clause = |kind: Work, count: usize| match kind {
        Work::Edit => plural(count, "edit", "edits"),
        Work::Command => plural(count, "command", "commands"),
        Work::Read => plural(count, "read", "reads"),
        Work::Search => plural(count, "search", "searches"),
        Work::Web => plural(count, "web step", "web steps"),
        Work::Tool => plural(count, "tool call", "tool calls"),
        Work::Event => plural(count, "event", "events"),
    };
    let Some(&(main, count)) = counts.first() else {
        let thoughts = steps.len();
        return if thoughts == 1 { "Thought".into() } else { format!("Thought {thoughts} times") };
    };
    let mut rest: Vec<(Work, usize)> = counts[1..].to_vec();
    let head = match main {
        Work::Edit => format!("Edited {}", plural(count, "file", "files")),
        Work::Command => format!("Ran {}", plural(count, "command", "commands")),
        Work::Read | Work::Search => {
            // Reads and searches read as one exploration.
            let reads = if main == Work::Read { count } else { 0 };
            let searches = counts.iter().find(|(kind, _)| *kind == Work::Search).map_or(0, |(_, n)| *n);
            rest.retain(|(kind, _)| *kind != Work::Search);
            let mut parts = Vec::new();
            if reads > 0 { parts.push(plural(reads, "file", "files")); }
            if searches > 0 { parts.push(plural(searches, "search", "searches")); }
            format!("Explored {}", parts.join(", "))
        }
        Work::Web => format!("Browsed the web {}", if count == 1 { "once".into() } else { format!("{count} times") }),
        Work::Tool => format!("Used {}", plural(count, "tool", "tools")),
        Work::Event => plural(count, "event", "events"),
    };
    if rest.is_empty() { return head; }
    format!("{head} · {}", rest.into_iter().map(|(kind, count)| clause(kind, count)).collect::<Vec<_>>().join(", "))
}

/// The latest heading in a reasoning summary: a Markdown heading or a line that is all bold.
pub(super) fn reasoning_heading(text: &str) -> Option<String> {
    text.lines().rev().find_map(|line| {
        let line = line.trim();
        let heading = if let Some(rest) = line.strip_prefix('#') {
            rest.trim_start_matches('#').trim()
        } else if line.len() > 4 && line.starts_with("**") && line.ends_with("**") {
            line[2..line.len() - 2].trim()
        } else {
            return None;
        };
        (!heading.is_empty()).then(|| heading.chars().take(80).collect())
    })
}

fn disclosure(s: &State, key: &str, open: bool, name: &str, c: &Colors) -> El {
    row().key(key.to_owned()).w_full().min_h(if s.embedded { 44. } else { 30. })
        .px(8.).gap(8.).items_center().radius(7.).hover_fill(c.hover)
        .focus_ring(1., 1., c.focus).focus_ring_radius(7.)
        .role("button").label(name.to_owned()).expanded(open).cursor(Cursor::Pointer)
        .focusable(true).press_on_return()
}

fn chevron(open: bool, c: &Colors) -> El {
    glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12., c.secondary)
}

fn step_icon(step: &WorkerActivity) -> &'static rune::Icon {
    match step.kind {
        WorkerActivityKind::Command => &hugeicons::TERMINAL,
        WorkerActivityKind::Tool => &hugeicons::SETTINGS,
        WorkerActivityKind::Web => &hugeicons::GLOBE,
        WorkerActivityKind::File => &hugeicons::FILE,
        WorkerActivityKind::Thought => &hugeicons::BRAIN,
        WorkerActivityKind::Error => &icons::STATUS_FAILED,
        WorkerActivityKind::Event => &hugeicons::MESSAGE_SQUARE_TEXT,
    }
}

fn detail_heading(base: &str, truncated: bool, redacted: bool) -> String {
    let suffix = match (truncated, redacted) {
        (true, true) => " · Partial · Redacted",
        (true, false) => " · Partial",
        (false, true) => " · Redacted",
        (false, false) => "",
    };
    format!("{base}{suffix}")
}

fn highlighted_input(input: &str, c: &Colors) -> El {
    // Shape each line from the card's left inset. Keep soft wrapping within the line
    // and group the rows so a drag can still copy the command across newlines.
    let font = COMMAND.family(geist(c.dark));
    let mut rows = col().w_full().min_w(0.).selection_group(true);
    let mut breaks = 1u8;
    for line in input.lines() {
        if line.is_empty() {
            rows = rows.child(el().h(18.));
            breaks = breaks.saturating_add(1);
            continue;
        }
        rows = rows.child(label(line, font, c.text).w_full().min_w(0.)
            .wrap_anywhere().selectable(true).copy_breaks(breaks, 1));
        breaks = 1;
    }
    rows
}

fn step_row(s: &State, step: &WorkerActivity, width: f32, c: &Colors) -> El {
    let context = &step.context;
    let command = step.kind == WorkerActivityKind::Command;
    let preview = context.preview.as_deref().or_else(|| {
        (step.kind == WorkerActivityKind::Tool).then_some(context.detail.as_deref()).flatten()
    });
    let title = preview.unwrap_or(step.title.as_str());
    let summary = match step.exit_code {
        Some(code) if code != 0 && step.status == "Failed" => format!("Failed · Exit code {code}"),
        _ => step.status.to_owned(),
    };
    let narrow_failure = width < 360. && step.status == "Failed";
    let short_status = if narrow_failure { "Failed" } else { &summary };
    let color = match step.status {
        "Failed" => c.error,
        "Waiting" => c.waiting,
        _ => c.secondary,
    };
    let key = format!("worker-step/{}", step.id);
    let selected = s.worker_log.detail(&step.id);
    let open = selected.is_some();
    let id = step.id.clone();
    let mut heading = col().grow(1.).shrink().min_w(0.);
    if preview.is_some() && !command {
        let eyebrow = match (step.kind, context.detail.as_deref()) {
            (WorkerActivityKind::Tool, Some(detail)) if detail != title && detail != step.title => {
                if step.title == "Tool call" { detail.to_owned() } else { format!("{} · {detail}", step.title) }
            }
            (WorkerActivityKind::File, Some(detail)) if detail != title => {
                format!("{} · {detail}", step.title)
            }
            _ => step.title.clone(),
        };
        heading = heading.child(label(&eyebrow, META, c.secondary));
    }
    let header = disclosure(s, &key, open, &format!("{}: {title}. {summary}", step.title), c)
        .on_press(move |s: &mut State| s.worker_log.toggle_detail(&id))
        .child(glyph(step_icon(step), 15., color))
        .child(heading.child(label(title, if command && preview.is_some() { COMMAND } else { LABEL }, c.text)
            .wrap_anywhere().max_lines(if step.kind == WorkerActivityKind::Thought || narrow_failure { 2 } else { 1 })))
        .child(label(short_status, META, color).shrink().min_w(0.).wrap())
        .child(chevron(open, c));
    let mut entry = col().w_full().child(header);
    if let Some(selected) = selected {
        let mut metadata = vec![step.title.clone()];
        if let Some(detail) = &context.detail { metadata.push(detail.clone()); }
        if let Some(code) = step.exit_code { metadata.push(format!("Exit code {code}")); }
        let input_hidden = match &selected.content {
            Some(content) => context.input_hidden.unwrap_or(false) || content.input_redacted,
            None => context.input_hidden.unwrap_or_else(|| command && preview.is_none_or(|value| value.contains('…'))),
        };
        if input_hidden { metadata.push("Some command text hidden".into()); }
        let mut body = col().key(format!("worker-step-detail/{}", step.id)).w_full()
            .padding(9.).gap(5.).radius(7.).fill(c.card)
            .child(label(&metadata.join(" · "), META, c.secondary).wrap_anywhere());
        let has_detail_input = selected.content.as_ref()
            .and_then(|content| content.input.as_deref())
            .is_some_and(|value| !value.is_empty());
        if command && !has_detail_input && let Some(text) = preview {
            body = body.child(highlighted_input(text, c));
        }
        if let Some(content) = &selected.content {
            if let Some(input) = content.input.as_deref().filter(|value| !value.is_empty()) {
                let heading = detail_heading(
                    content.input_label.as_deref().unwrap_or(if command { "Command" } else { "Input" }),
                    content.input_truncated,
                    content.input_redacted,
                );
                let structured = step.kind == WorkerActivityKind::Tool && input.trim_start().starts_with(['{', '[']);
                let content = if command || structured {
                    highlighted_input(input, c)
                } else {
                    label(input, COMMAND, c.text).w_full().wrap_anywhere().selectable(true)
                };
                body = body.child(label(&heading, META, c.secondary)).child(content);
            }
            let mono_output = matches!(step.kind, WorkerActivityKind::Command | WorkerActivityKind::Tool | WorkerActivityKind::File);
            if let Some(text) = content.text.as_deref().filter(|value| !value.is_empty()) {
                let heading = detail_heading(
                    content.label.as_deref().unwrap_or("Details"),
                    content.truncated,
                    content.redacted,
                );
                let mut output = label(text, if mono_output { COMMAND } else { LABEL }, c.prose);
                if content.label.as_deref() == Some("Diff") && let Some(paths) = content.input.as_deref() {
                    output = worker_diff(output, paths, text, c.dark);
                }
                body = body.child(label(&heading, META, c.secondary))
                    .child(output
                        .w_full().wrap_anywhere().selectable(true));
            } else {
                let note = match content.state {
                    WorkerDetailState::Hidden => if command { "Output hidden" } else { "Tool payload hidden" },
                    WorkerDetailState::Expired => "Output removed by history cleanup",
                    WorkerDetailState::Empty => "No output",
                    WorkerDetailState::Waiting => "Waiting for output…",
                    _ if has_detail_input => "No output recorded",
                    _ => "No additional detail recorded",
                };
                body = body.child(label(note, META, c.secondary));
            }
        }
        if selected.failed {
            body = body.child(label("Couldn’t refresh activity details. Retrying…", META, c.secondary).wrap());
        } else if selected.content.is_none() {
            body = body.child(label("Loading details…", META, c.secondary).role("status"));
        }
        entry = entry.child(col().pl(22.).pr(8.).pb(5.).w_full().child(body));
    }
    entry
}

pub(super) fn receipt(s: &State, status: &str, width: f32, c: &Colors) -> El {
    row().key("worker-response-status").w(width).min_h(if s.embedded { 44. } else { 30. })
        .px(8.).gap(8.).items_center().role("status").label(status.to_owned())
        .child(glyph(&icons::STATUS_WORKING, 15., c.secondary))
        .child(super::shimmer_text(s, "worker-response-status-text", &format!("{status}…"), LABEL, c, c.secondary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Page,
        tests::{find, settle, state},
        transcript::ThreadItem,
        view,
    };
    use rune::{Env, Key, KeyEvent, Runtime};
    use serde_json::json;

    const GROUP: &str = "worker-details/entry/command-1";

    fn step(title: &str, kind: WorkerActivityKind) -> WorkerActivity {
        WorkerActivity { id: title.into(), title: title.into(), kind, status: "Completed", active: false,
            exit_code: None, context: Default::default() }
    }

    #[test]
    fn groups_are_named_by_what_the_worker_did() {
        use WorkerActivityKind::*;
        let label = |steps: &[WorkerActivity]| activity_label(&steps.iter().collect::<Vec<_>>());
        assert_eq!(label(&[step("File edit", File), step("File edit", File), step("File read", File),
            step("Command", Command)]), "Edited 2 files · 1 command, 1 read");
        assert_eq!(label(&[step("File read", File), step("File search", File), step("File read", File)]),
            "Explored 2 files, 1 search");
        assert_eq!(label(&[step("Command", Command), step("Thinking", Thought), step("Command", Command)]),
            "Ran 2 commands");
        assert_eq!(label(&[step("Thinking", Thought), step("Thinking", Thought)]), "Thought 2 times");
        assert_eq!(label(&[step("Web search", Web), step("Use browser", Tool)]), "Browsed the web once · 1 tool call");
    }

    #[test]
    fn thinking_shows_the_latest_reasoning_heading() {
        assert_eq!(reasoning_heading("**Reading the config**\nsome text\n## Checking tests\nmore").as_deref(),
            Some("Checking tests"));
        assert_eq!(reasoning_heading("**Planning the fix**\nDetails follow.").as_deref(), Some("Planning the fix"));
        assert_eq!(reasoning_heading("plain reasoning only"), None);
    }

    fn fixture(embedded: bool) -> State {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.page = Page::Worker {
            project: "project".into(),
            thread: "child".into(),
        };
        s.can_operate = true;
        s.sidebar = false;
        s.catalog.project_bots[0].workers[0].run.active_run_id = Some("run".into());
        s.history_loaded = true;
        s.messages = [
            json!({"type":"user_message", "itemId":"request", "text":"Check the layout."}),
            json!({"type":"assistant_message", "itemId":"ack", "text":"I’ll check the header and transcript at both widths."}),
            json!({"type":"command_execution", "itemId":"command-1", "title":"Command",
                "workerProgress":true, "status":"running", "text":"SECRET_BEARER_TOKEN",
                "runId":"run", "sourceThreadId":"child"}),
            json!({"type":"file_search", "itemId":"search-1", "title":"File search",
                "workerProgress":true, "status":"completed", "runId":"run", "sourceThreadId":"child"}),
            json!({"type":"reasoning", "itemId":"private", "title":"Thinking",
                "workerProgress":true, "text":"SECRET_PRIVATE_REASONING"}),
        ].into_iter().filter_map(|item| serde_json::from_value::<ThreadItem>(item).unwrap().present(false)).collect();
        s
    }

    fn completed_with_one_failed_step(s: &mut State) {
        s.messages[2] = serde_json::from_value::<ThreadItem>(json!({
                "type":"command_execution", "itemId":"command-1", "title":"Run checks", "workerProgress":true,
                "status":"failed", "text":"Exit code 1", "runId":"run", "sourceThreadId":"child"
            })).unwrap().present(false).unwrap();
            s.catalog.project_bots[0].workers[0].run.status = "completed".into();
        for i in 0..15 {
            s.messages.push(serde_json::from_value::<ThreadItem>(json!({
                "type":"command_execution", "itemId":format!("later-{i}"), "title":if i % 3 == 0 { "Git command" } else { "File search" },
                "workerProgress":true, "status":"completed", "text":"Exit code 0",
                "runId":"run", "sourceThreadId":"child"
            })).unwrap().present(false).unwrap());
        }
    }

    fn detailed_history(s: &mut State) {
        s.messages.truncate(2);
        let items = [
            json!({"type":"command_execution", "itemId":"command-1", "title":"Run script",
                "status":"completed", "text":"Exit code 0",
                "workerContext":{"preview":"node --test worker-progress.test.ts"}}),
            json!({"type":"command_execution", "itemId":"search-1", "title":"File search",
                "status":"completed", "text":"Exit code 1",
                "workerContext":{"preview":"rg -n … src","outcome":"no_matches"}}),
            json!({"type":"command_execution", "itemId":"command-2", "title":"Run checks",
                "status":"failed", "text":"Exit code 2",
                "workerContext":{"preview":"cargo test --locked …"}}),
            json!({"type":"command_execution", "itemId":"command-3", "title":"Git command",
                "status":"interrupted", "workerContext":{"preview":"git status --short"}}),
            json!({"type":"error", "itemId":"provider", "title":"Provider retry",
                "status":"completed", "workerContext":{"detail":"Attempt 2 of 5","outcome":"recovered"}}),
            json!({"type":"file_change", "itemId":"edit", "title":"File edit",
                "status":"completed", "workerContext":{"preview":"worker_progress.rs","detail":"+3 / −1 lines"}}),
        ];
        s.messages.extend(items.into_iter().filter_map(|mut item| {
            item["workerProgress"] = json!(true);
            item["sourceThreadId"] = json!("child");
            item["runId"] = json!("run");
            serde_json::from_value::<ThreadItem>(item).unwrap().present(false)
        }));
        s.catalog.project_bots[0].workers[0].run.status = "completed".into();
    }

    fn focus(rt: &mut Runtime<State>, key: &str) {
        for _ in 0..64 {
            if rt
                .elements()
                .iter()
                .any(|e| e.key.as_deref() == Some(key) && e.focused && e.focus_visible)
            {
                return;
            }
            rt.key(KeyEvent {
                key: Key::Tab,
                mods: Default::default(),
            });
            rt.frame(0.);
        }
        panic!("{key} is not keyboard reachable");
    }

    #[test]
    fn worker_actions_share_the_navigation_row_beside_a_work_area() {
        for width in [1140., 1230.] {
            let mut s = fixture(false);
            s.work_area = true;
            s.catalog.project_bots[0].name = "Project with a particularly long name".into();
            s.catalog.project_bots[0].project_id = Some("project".into());
            s.work_area_state.sync_catalog(&s.catalog);
            assert_eq!(s.work_area_state.available_projects().len(), 1);
            let worker = &mut s.catalog.project_bots[0].workers[0];
            worker.title = "Fix overlapping booking rows when a long reservation spans multiple time zones".into();
            worker.run.model = Some("6.3 Astra".into());
            worker.run.reasoning_label = Some("Medium".into());
            worker.run.timing = serde_json::from_value(json!({"startMs":0, "endMs":55000})).unwrap();
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            settle(&mut rt);
            let [px, _, pw, _] = find(&rt, "conversation-pane").unwrap();
            assert!(rt.state.work_area_state.bench.split() && (360.0..=440.).contains(&pw), "{pw}");
            let [_, title_y, _, _] = find(&rt, "conversation-title").unwrap();
            let mut right = px;
            for key in ["open-project", "open-team", "stop-turn", "worker-header-delete"] {
                let [x, y, w, h] = find(&rt, key).unwrap();
                assert!(x >= right && w > 0. && x + w < px + pw && y + h <= title_y,
                    "{key} at {x} × {y}, {w} × {h}, in pane {px} + {pw}");
                right = x + w;
            }
            crate::tests::capture_surface(&mut rt, &format!("worker-split-{width}"), width as u32, 760);
        }
    }

    #[test]
    fn worker_progress_and_header_actions_share_a_readable_keyboard_path() {
        for (width, embedded) in [(320., true), (360., true), (390., false), (850., false), (1270., false), (1420., false)] {
            let mut s = fixture(embedded);
            s.sidebar = width == 1270.;
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            settle(&mut rt);
            let [sx, sy, sw, sh] = find(&rt, "stop-turn").unwrap();
            let [dx, dy, dw, dh] = find(&rt, "worker-header-delete").unwrap();
            assert!((sy - dy).abs() < 1. && (sh - dh).abs() < 1.);
            assert!(sx + sw <= dx && dx + dw < width);
            let [tx, _, tw, _] = find(&rt, "conversation-title").unwrap();
            let [ax, _, aw, _] = find(&rt, "worker-header-actions").unwrap();
            let [px, _, pw, _] = find(&rt, "conversation-pane").unwrap();
            assert!(ax > px && ax + aw < px + pw, "{width}: actions must be inset");
            for (key, name, help) in [
                ("stop-turn", "Stop current run", "Stop the current run and keep this worker thread"),
                ("worker-header-delete", "Delete worker thread", "Review deletion of this worker thread"),
            ] {
                let element = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(key)).unwrap();
                assert_eq!((element.role, element.label.as_deref(), element.help.as_deref()), ("button", Some(name), Some(help)));
                assert!(element.focusable);
                if embedded {
                    assert!(element.rect[2] >= 44. && element.rect[3] >= 44.);
                }
            }
            if embedded {
                let [_, my, _, mh] = find(&rt, "conversation-meta").unwrap();
                assert!(
                    tw >= 110. && sy >= my + mh && (ax - tx).abs() <= 1.,
                    "{width}: compact actions should align under the title, title x {tx}, actions x {ax}"
                );
            } else {
                let [wx, wy, ww, wh] = find(&rt, "open-team").unwrap();
                assert!(wx + ww <= ax, "{width}: Workers should precede Stop and Delete");
                assert!((sy + sh / 2. - (wy + wh / 2.)).abs() <= 1., "{width}: header controls should align");
            }
            let [x, y, w, _] = find(&rt, GROUP).unwrap();
            assert!(x >= 0. && x + w <= width);
            assert!(y > find(&rt, "entry/ack").unwrap()[1]);
            assert!(find(&rt, "entry/private").is_none());
            assert!(find(&rt, "worker-response-status").is_none());
            let group = rt
                .elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some(GROUP))
                .unwrap();
            assert_eq!((group.role, group.expanded), ("button", Some(false)));
            assert!(group.label.unwrap().contains("Command running"));

            focus(&mut rt, GROUP);
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            settle(&mut rt);
            let opened = rt
                .elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some(GROUP))
                .unwrap();
            assert_eq!(opened.expanded, Some(true));
            let fields = rt.elements();
            assert!(
                fields
                    .iter()
                    .any(|e| e.text.as_deref() == Some("File search"))
            );
            assert!(!fields.iter().any(|e| {
                e.text
                    .as_deref()
                    .is_some_and(|text| text.contains("SECRET"))
            }));

            completed_with_one_failed_step(&mut rt.state);
            rt.invalidate();
            settle(&mut rt);
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.text.as_deref() == Some(if width <= 390. { "Failed" } else { "Failed · Exit code 1" }))
            );
            assert_eq!(
                rt.elements()
                    .iter()
                    .filter(|e| e.key.as_deref() == Some(GROUP))
                    .count(),
                1
            );
            assert!(find(&rt, "stop-turn").is_none());
            if !embedded {
                let [wx, _, ww, _] = find(&rt, "open-team").unwrap();
                let [dx, _, _, _] = find(&rt, "worker-header-delete").unwrap();
                assert!(wx + ww <= dx, "{width}: Workers should stay left of Delete after completion");
            }

            let group = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(GROUP)).unwrap();
            { let l = group.label.unwrap(); assert!(l.ends_with("Ran 16 commands · 1 search · 1 failed"), "{l}"); }
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("worker-header-status")
                && e.label.as_deref() == Some("Finished")));
            focus(&mut rt, "worker-header-delete");
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            settle(&mut rt);
            assert_eq!(rt.state.confirm_delete_worker.as_deref(), Some("child"));
            assert!(!rt.state.worker_action.is_pending(), "opening confirmation must not delete");
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.key.as_deref() == Some("worker-header-delete-cancel") && e.focused)
            );
            let confirm = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("worker-header-delete-confirm")).unwrap();
            assert_eq!(confirm.help.as_deref(), Some("Delete this worker thread. Active or pending work blocks deletion."));
            let [x, _, w, _] = find(&rt, "worker-header-delete-cancel").unwrap();
            assert!(x + w < width, "{width}: confirmation must stay inside the header");
            rt.key(KeyEvent {
                key: Key::Enter,
                mods: Default::default(),
            });
            settle(&mut rt);
            assert!(rt.state.confirm_delete_worker.is_none());
            assert!(!rt.state.worker_action.is_pending(), "keyboard cancel must not delete");
            assert!(
                rt.elements()
                    .iter()
                    .any(|e| e.key.as_deref() == Some("worker-header-delete") && e.focused)
            );
            rt.state.can_operate = false;
            rt.invalidate();
            settle(&mut rt);
            assert!(find(&rt, "worker-header-delete").is_none());

            rt.state.page = Page::Project("project".into());
            rt.invalidate();
            settle(&mut rt);
            assert!(find(&rt, GROUP).is_none());
            assert!(find(&rt, "worker-header-actions").is_none());
        }
    }

    #[test]
    fn worker_progress_acknowledges_observed_start_only() {
        let mut s = fixture(false);
        s.messages.truncate(1);
        s.catalog.project_bots[0].workers[0].run.status = "starting".into();
        let mut rt = Runtime::new(s, view, (1050., 720.), Env::new(true, 1.));
        settle(&mut rt);
        let status = rt
            .elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some("worker-response-status"))
            .unwrap();
        assert_eq!(
            (status.role, status.label.as_deref()),
            ("status", Some("Starting"))
        );
        rt.state.history_error = Some(crate::HistoryNotice::Reconnecting);
        rt.invalidate();
        settle(&mut rt);
        assert!(find(&rt, "worker-response-status").is_none());
        assert!(find(&rt, "history-reconnecting").is_some());
        rt.state.history_error = None;
        rt.state.catalog.project_bots[0].workers[0].run.status = "completed".into();
        rt.invalidate();
        settle(&mut rt);
        assert!(find(&rt, "worker-response-status").is_none());
    }

    #[test]
    fn worker_progress_waits_for_the_unread_opening() {
        let mut s = fixture(false);
        s.transcript_opening = Some(crate::TranscriptOpening {
            expires: std::time::Instant::now() + std::time::Duration::from_secs(5),
            ..crate::TranscriptOpening::new(None, true)
        });
        let mut rt = Runtime::new(s, view, (1050., 720.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(find(&rt, "worker-history-loading").is_some());
        assert!(find(&rt, GROUP).is_none());
        assert!(find(&rt, "entry/ack").is_none());
        assert!(find(&rt, "worker-response-status").is_none());

        rt.state.unread_visit = Some(crate::UnreadVisit::Placed {
            before: "ack".into(),
            live: false,
        });
        rt.state.transcript_opening = None;
        rt.invalidate();
        settle(&mut rt);
        let [_, divider, ..] = find(&rt, "unread-divider").unwrap();
        let [_, ack, ..] = find(&rt, "entry/ack").unwrap();
        let [_, work, ..] = find(&rt, GROUP).unwrap();
        assert!(divider < ack && ack < work);
        assert!(find(&rt, "worker-response-status").is_none());
    }

    #[test]
    fn worker_activity_expands_safe_step_details_at_both_widths() {
        for (width, embedded) in [(360., true), (1420., false)] {
            let mut s = fixture(embedded);
            detailed_history(&mut s);
            s.expanded_messages.insert(GROUP.into());
            let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
            settle(&mut rt);
            let group = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(GROUP)).unwrap();
            { let l = group.label.unwrap(); assert!(l.ends_with("Edited 1 file · 4 commands, 1 event · 1 failed · 1 stopped"), "{l}"); }
            for text in ["No matches", if embedded { "Failed" } else { "Failed · Exit code 2" }, "Stopped", "Recovered", "worker_progress.rs"] {
                assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some(text)), "{text}");
            }
            let key = "worker-step/search-1";
            let detail = "worker-step-detail/search-1";
            assert!(find(&rt, detail).is_none());
            focus(&mut rt, key);
            rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            settle(&mut rt);
            let [x, _, w, _] = find(&rt, detail).unwrap();
            assert!(x >= 0. && x + w <= width);
            assert!(rt.elements().iter().any(|e| e.text.as_deref()
                == Some("File search · Exit code 1 · Some command text hidden")));
            for page in [Page::Project("project".into()), Page::Main] {
                rt.state.page = page;
                rt.invalidate();
                settle(&mut rt);
                assert!(find(&rt, GROUP).is_none());
                assert!(find(&rt, key).is_none());
            }
        }
    }

    #[test]
    #[ignore]
    fn worker_progress_snapshots() {
        let Ok(dir) = std::env::var("TOT_WORKER_PROGRESS_SNAP_DIR") else {
            return;
        };
        for (name, size, embedded, open) in [
            ("worker-wide", "1420x800", false, "worker-step/provider"),
            ("worker-narrow", "360x740", true, "worker-step/search-1"),
            ("header-wide", "1270x760", false, ""),
            ("header-narrow", "390x740", false, ""),
            ("header-touch", "360x740", true, ""),
        ] {
            let mut s = fixture(embedded);
            if open.is_empty() {
                s.sidebar = name == "header-wide";
            } else {
                detailed_history(&mut s);
                s.expanded_messages.insert(GROUP.into());
                s.worker_log.toggle_detail(open.trim_start_matches("worker-step/"));
            }
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS,
                families: crate::APP_FAMILIES,
                ..rune::AppSpec::new(
                    "Worker progress fixture",
                    (1420., 800.),
                    || unreachable!(),
                    view,
                )
            };
            let out = format!("{dir}/{name}.png");
            rune::App::new(spec)
                .init(move || s)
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
