//! Code recovery follows a project run, never a chat message. Only a new, explicit
//! send starts work. Dismissing a pending request never redirects the user.
use super::{Colors, META, label, message_actions::action};
use crate::{Page, State, transcript::{Attachment, Message}};
use rune::{El, Latest, ScrollSpec, TextEdit, col, row};
use serde_json::{Value, json};

enum Outcome {
    Data(Value),
    Draft(String, Vec<Attachment>),
}

#[derive(Default)]
pub(crate) struct Recovery {
    pub open: bool,
    title: &'static str,
    request: Value,
    result: Value,
    selected: Value,
    details: bool,
    error: Option<String>,
    job: Latest<Result<Outcome, String>>,
}

fn begin(s: &mut State, title: &'static str) -> bool {
    s.message_actions = None;
    if !s.can_chat || s.recovery.job.is_pending() { return false }
    s.surfaces.close_composer_model_picker();
    s.stash.open = false;
    s.recovery.open = true;
    s.recovery.title = title;
    s.recovery.request = Value::Null;
    s.recovery.result = Value::Null;
    s.recovery.error = None;
    if let Some(wake) = &s.wake { s.recovery.job.set_waker(wake.clone()); }
    true
}

fn close(s: &mut State) {
    s.recovery.open = false;
    s.browser.popover(None);
}

fn available(s: &State, page: &Page) -> bool {
    s.can_chat && s.draft_text(page).is_empty() && s.attachments.entries(page).is_empty()
        && !s.reply_drafts.contains_key(page)
}

fn retry(s: &mut State, text: String, files: Vec<Attachment>) {
    if !begin(s, "Edit a copy") { return }
    if !available(s, &s.page) {
        s.recovery.error = Some("Save or clear the existing draft first.".into());
        return
    }
    if files.is_empty() {
        s.editor = TextEdit::new(&text);
        close(s);
        return
    }
    if !s.accepts_attachments() {
        s.recovery.error = Some("This conversation cannot restore attachments.".into());
        return
    }
    let host = s.host.clone();
    s.recovery.job.request((), move |_| {
        let mut uploaded = Vec::new();
        for file in files {
            let copy = host.attachment_bytes(&file)
                .and_then(|bytes| host.upload_attachment_bytes(&file.name, &file.mime_type, bytes));
            match copy {
                Ok(item) => uploaded.push(item),
                Err(error) => {
                    discard(&host, uploaded);
                    return Err(error)
                }
            }
        }
        Ok(Outcome::Draft(text, uploaded))
    });
}

fn discard(host: &crate::host::Host, files: Vec<Attachment>) {
    for file in files { let _ = host.discard_attachment(&file.id); }
}

fn submit(s: &mut State, body: Value) {
    if !s.can_chat || !s.recovery.open || s.recovery.job.is_pending() { return }
    s.recovery.error = None;
    s.recovery.details = false;
    s.recovery.request = body.clone();
    let client = s.work_area_state.client().clone();
    s.recovery.job.request(body, move |request| {
        client.post_value("/api/agent/checkpoints", &request).map(Outcome::Data)
    });
}

pub(super) fn trigger(s: &State, c: &Colors) -> Option<El> {
    if !s.can_operate || !s.can_chat { return None }
    let thread = match &s.page {
        Page::Project(id) => s.catalog.project_bots.iter().find(|b| &b.id==id)?.thread_id.as_ref()?,
        Page::Worker { thread, .. } | Page::ProjectThread { thread, .. } => thread,
        _ => return None,
    };
    let request = json!({"threadId":thread,"action":"list"});
    Some(row().key("run-checkpoints").role("button").label("Code history").help("Code history")
        .no_window_drag().focusable(true).press_on_return().cursor(rune::Cursor::Pointer)
        .w(30.).h(28.).center().radius(7.).hover_fill(c.hover).focus_fill(c.hover)
        .child(super::glyph(&crate::hugeicons::CALENDAR_CLOCK, 16., c.secondary))
        .on_press(move |s: &mut State| {
            if begin(s, "Code history") { submit(s, request.clone()); }
        }))
}

pub(super) fn actions(mut buttons: El, s: &State, message: &Message, c: &Colors) -> El {
    if message.is_own_message() && !s.page.is_worker() && !message.streaming
        && message.queue_status.is_none() && (!message.text.is_empty() || !message.photos.is_empty()) {
        let text = message.text.clone();
        let files = message.photos.clone();
        buttons = buttons.child(action("message-retry", "Edit & retry", c).on_press_tx(move |s: &mut State, tx| {
            retry(s, text.clone(), files.clone());
            tx.focus_when_shown("message", true);
        }));
    }
    buttons
}

pub(crate) fn poll(s: &mut State) -> bool {
    let Some(result) = s.recovery.job.take() else { return false };
    match result {
        Err(error) => s.recovery.error = Some(error),
        Ok(Outcome::Draft(text, files)) => {
            if s.recovery.open && available(s, &s.page) && s.accepts_attachments() {
                s.editor = TextEdit::new(&text);
                s.attachments.restore(s.page.clone(), files);
                close(s);
            } else {
                let host = s.host.clone();
                std::thread::spawn(move || discard(&host, files));
                s.recovery.error = Some("Your draft changed. It was kept intact.".into());
            }
        }
        Ok(Outcome::Data(data)) => s.recovery.result = data,
    }
    true
}

fn request_title(run: &Value) -> String {
    let text = run["preview"].as_str().unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() { return format!("Request {}", run["number"]); }
    if text.chars().count() > 120 { format!("{}…", text.chars().take(120).collect::<String>()) } else { text }
}

fn changes(count: u64) -> String {
    match count {
        0 => "No file changes".into(),
        1 => "1 file changed".into(),
        _ => format!("{count} files changed"),
    }
}

pub(super) fn panel(s: &State, c: &Colors, window: (f32, f32)) -> El {
    let b = &s.recovery;
    let header = row().w_full().items_center()
        .child(label(b.title, crate::desktop_surfaces::ui::SECTION_TITLE, c.text).grow(1.))
        .child(action("recovery-close", "Done", c).on_press(close));
    let mut body = col().w_full().gap(8.).min_h(0.).shrink().scroll(ScrollSpec { stick_bottom: false });
    let description = |text: &str| label(text, META, c.secondary).wrap_anywhere().w_full();
    if !b.job.is_pending() && (b.request["runId"].is_string() || b.request["beforeRunId"].is_string()) {
        let request = json!({"threadId":b.request["threadId"],"action":"list"});
        body = body.child(action("checkpoints-recent", "Back to recent requests", c)
            .on_press(move |s: &mut State| submit(s, request.clone())));
    }
    if b.job.is_pending() {
        body = body.child(description("Working…"));
    } else if let Some(error) = &b.error {
        body = body.child(label(error, META, c.waiting).wrap_anywhere().w_full());
        if !b.request.is_null() {
            let request = b.request.clone();
            body = body.child(action("recovery-retry", "Try again", c).on_press(move |s: &mut State| submit(s, request.clone())));
        }
    } else {
        match b.request["action"].as_str() {
            Some("list") => {
                let runs = b.result["runs"].as_array().map_or(&[][..], Vec::as_slice);
                body = body.child(description("Tot saves project files before and after each request. Choose a request to see what changed or make a separate copy."));
                if runs.is_empty() {
                    body = body.child(description(if b.request["beforeRunId"].is_string() { "No older versions." } else { "No saved versions yet." }));
                }
                let now = crate::work_area_project::models::now_secs();
                for run in runs {
                    let Some(id) = run["runId"].as_str() else { continue };
                    let title = request_title(run);
                    let at = crate::work_area_project::models::relative_time(run["capturedAt"].as_str().unwrap_or_default(), now);
                    let summary = format!("{} · {} · {}", changes(run["changedFiles"].as_u64().unwrap_or(0)), run["status"].as_str().unwrap_or_default(), at);
                    let request = json!({"threadId":b.request["threadId"],"action":"snapshots","runId":id});
                    let selected = run.clone();
                    body = body.child(col().key(format!("checkpoint-{id}")).w_full().gap(4.).px(10.).py(9.)
                        .radius(8.).fill(c.panel).hover_fill(c.hover).focus_fill(c.hover)
                        .role("button").label(format!("{title} {summary}")).focusable(true).press_on_return().cursor(rune::Cursor::Pointer)
                        .child(label(&title, META, c.text).wrap_anywhere().w_full())
                        .child(description(&summary))
                        .on_press(move |s: &mut State| {
                            s.recovery.selected = selected.clone();
                            submit(s, request.clone());
                        }));
                }
                if runs.len() == 30 {
                    let request = json!({"threadId":b.request["threadId"],"action":"list","beforeRunId":runs[29]["runId"]});
                    body = body.child(action("checkpoints-older", "Older requests", c)
                        .on_press(move |s: &mut State| submit(s, request.clone())));
                }
            }
            Some("snapshots") => {
                body = body.child(label(&request_title(&b.selected), META, c.text).wrap_anywhere().w_full())
                    .child(description("Make a copy in a separate folder on the host computer. Your current files stay untouched. Databases and online services aren’t included."));
                for (key, name) in [("before", "Copy code from before this request"), ("after", "Copy code from after this request")] {
                    let Some(commit) = b.result[key]["commit"].as_str() else { continue };
                    let mut request = b.request.clone();
                    request["action"] = json!("restore");
                    request["snapshot"] = json!(key);
                    request["expectedCommit"] = json!(commit);
                    body = body.child(action(&format!("restore-{key}"), name, c).fill(c.active).press_on_return()
                        .on_press(move |s: &mut State| submit(s, request.clone())));
                }
                body = body.child(action("history-details", if b.details { "Hide Git details" } else { "Show Git details" }, c)
                    .on_press(|s: &mut State| s.recovery.details = !s.recovery.details));
                if b.details {
                    body = body.child(description("Each copy uses a separate Git worktree and may include uncommitted changes."));
                    for key in ["before", "after"] {
                        if let Some(commit) = b.result[key]["commit"].as_str() {
                            body = body.child(description(&format!("{key} · {commit}")));
                        }
                    }
                }
                let snapshot = if b.result["after"].is_object() { &b.result["after"] } else { &b.result["before"] };
                if let Some(count) = snapshot["changedFiles"].as_u64() {
                    body = body.child(label(&changes(count), META, c.text));
                    if let Some(paths) = snapshot["paths"].as_array() {
                        for path in paths.iter().filter_map(Value::as_str) {
                            body = body.child(description(path));
                        }
                        if count > paths.len() as u64 {
                            body = body.child(description(&format!("And {} more", count - paths.len() as u64)));
                        }
                    }
                }
            }
            Some("restore") => {
                if let Some(path) = b.result["path"].as_str() {
                    let path = path.to_owned();
                    let status = if b.result["existing"] == true { "Copy already available" } else { "Copy created on the host computer" };
                    body = body.child(label(status, META, c.text)).child(description(&path))
                        .child(description(b.result["branch"].as_str().unwrap_or_default()))
                        .child(action("recovery-copy", "Copy folder path", c).on_press_tx(move |_: &mut State, tx| tx.copy(path.clone())));
                }
            }
            _ => {}
        }
    }
    let card = col().key("recovery-panel").w((window.0 - 16.).clamp(1., 440.)).gap(8.).px(14.).py(10.)
        .max_h((window.1 - 150.).clamp(100., 400.)).child(header).child(body);
    super::composer_model::floating(card, c, 12.)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn run_recovery_panel_fits_project_and_worker_mini_chat() {
        use crate::tests::{find, settle, state};
        for mini in [false, true] {
            let mut s = state("http://127.0.0.1:9", false);
            s.page = Page::Project("project".into());
            if mini {
                s.page = Page::Worker { project: "project".into(), thread: "child".into() };
                s.work_area = true;
                s.work_area_state.bench.expanded = true;
                s.work_area_state.mini_chat.open = true;
            }
            assert!(begin(&mut s, "Code history"));
            s.recovery.request = json!({"threadId":"child","action":"list"});
            s.recovery.result = json!({"runs":[{"runId":"saved","number":1,"status":"completed","changedFiles":2}]});
            let mut rt = rune::Runtime::new(s, super::super::view, (1040., 740.), rune::Env::new(true, 1.));
            settle(&mut rt);
            let panel = find(&rt, "recovery-panel").unwrap();
            assert!(panel[0] >= 0. && panel[1] >= 0. && panel[0]+panel[2] <= 1041. && panel[1]+panel[3] <= 741.);
            assert!(find(&rt, "checkpoint-saved").is_some());
            if mini {
                rt.state.work_area_state.mini_chat.minimized = true;
                rt.invalidate();
                settle(&mut rt);
                assert!(find(&rt, "recovery-panel").is_none());
            }
        }
    }

    #[test]
    fn run_recovery_edit_retry_preserves_drafts() {
        let mut s = crate::tests::state("http://127.0.0.1:9", false);
        retry(&mut s, "earlier".into(), vec![]);
        assert_eq!(s.editor.text, "earlier");
        retry(&mut s, "different".into(), vec![]);
        assert_eq!(s.editor.text, "earlier");
        assert!(s.recovery.error.is_some());
    }
}
