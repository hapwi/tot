use super::{Colors, El, LABEL, META, Page, SECTION, State, col, el, glyph, icons, label, mark, row, well};
use crate::{
    desktop_surfaces::ui::neutral_focus,
    host::{AttentionCategory, DismissAttention, RetryAttention, UnfinishedTarget, UnfinishedWork},
    in_flight,
};
use rune::Cursor;

fn action(s: &State, c: &Colors, key: String, text: &str, name: String, emphasized: bool,
    press: impl Fn(&mut State, &mut rune::Tx) + 'static,
) -> El {
    let button = neutral_focus(row().key(key).h(if s.embedded { 44. } else { 30. })
        .px(9.).items_center().justify_center().radius(7.).continuous_corners(), c)
        .hover_fill(c.hover).press_fill(c.active)
        .role("button").label(name).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .on_press_tx(press)
        .child(label(text, SECTION, if emphasized { c.text } else { c.secondary }).a11y_hidden());
    if emphasized { button.fill(c.card).border(1., c.edge_soft) } else { button }
}

fn item(s: &State, work: &UnfinishedWork, c: &Colors) -> El {
    let status_color = if work.category == Some(AttentionCategory::Review) || work.status == "In review" {
        c.secondary
    } else { c.paused };
    let mut details = col().grow(1.).min_w(0.).gap(3.)
        .child(label(&work.title, LABEL, c.text).w_full().max_lines(2));
    if !matches!(work.status.as_str(), "Blocked" | "On hold" | "In review") {
        details = details.child(label(&work.status, META, status_color).w_full().max_lines(2));
    }
    let details = details.child(label(&work.reason, META, c.secondary).w_full().wrap());
    let mut content = row().key(format!("unfinished/{}", work.id)).w_full().min_h(36.)
        .px(8.).py(4.).items_center().gap(6.).child(details);
    let project = work.project_id.as_ref().and_then(|id|
        s.catalog.project_bots.iter().find(|p| p.project_id.as_ref() == Some(id)));
    let status = project.map_or_else(|| work.status.clone(), |p| format!("{} · {}", p.name, work.status));
    let description = format!("{}. {}. {}", work.title, status, work.reason);
    let navigable = match &work.target {
        Some(UnfinishedTarget::PullRequest { url }) if reqwest::Url::parse(url).is_ok_and(|url|
            url.scheme() == "https" && url.username().is_empty() && url.password().is_none()) => {
            let url = url.clone();
            content = content.help("Open pull request")
                .on_press_tx(move |_: &mut State, tx: &mut rune::Tx| { let _ = tx.open_url(&url); });
            true
        }
        Some(UnfinishedTarget::Worker { thread_id }) if let Some(project) = project => {
            let page = Page::Worker { project: project.id.clone(), thread: thread_id.clone() };
            content = content.help("Open worker thread").on_press(move |s: &mut State| s.open(page.clone()));
            true
        }
        _ => false,
    };
    if navigable {
        content = neutral_focus(content, c).role("button").label(description).focusable(true).press_on_return()
            .cursor(Cursor::Pointer).radius(7.).continuous_corners().hover_fill(c.well_hover)
            .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted).a11y_hidden());
    }

    let result = col().key(format!("attention-item/{}", work.id)).w_full().gap(6.).padding(4.);
    let Some(controls) = &work.controls else {
        return result.child(content).child(label("Update the Tot host to manage this item from In flight.",
            META, c.secondary).w_full().px(8.).wrap());
    };
    if s.attention.acting.as_ref().is_some_and(|(id, environment)|
        id == &work.id && s.catalog.environment_id.as_ref() == Some(environment)) {
        return result.child(content).child(label("Checking with Tot…", META, c.secondary).px(8.).role("status"));
    }

    let confirming = s.attention.confirm.as_ref().is_some_and(|(id, revision)|
        id == &work.id && revision == &controls.revision);
    let show_confirmation = confirming && s.can_operate && matches!(controls.dismiss, DismissAttention::Available);
    let mut actions = Vec::new();
    let mut notes = Vec::new();
    let confirmation_copy = format!("attention-confirm-copy/{}", work.id);
    match &controls.dismiss {
        DismissAttention::Available if show_confirmation => {
            actions.push(action(s, c, format!("attention-cancel/{}", work.id), "Cancel",
                format!("Cancel dismissal of {}", work.title), false, {
                    let return_to = format!("attention-dismiss/{}", work.id);
                    move |s, tx| {
                        s.attention.confirm = None;
                        tx.focus_when_shown(&return_to, tx.by_keys());
                    }
                }).described_by(confirmation_copy.clone()));
            actions.push(action(s, c, format!("attention-confirm/{}", work.id), "Dismiss",
                format!("Confirm dismissal of {}", work.title), true, {
                    let (id, revision) = (work.id.clone(), controls.revision.clone());
                    move |s, _| in_flight::manage(s, "dismiss", &id, &revision)
                }).described_by(confirmation_copy.clone()));
        }
        DismissAttention::Available if s.can_operate => {
            actions.push(action(s, c, format!("attention-dismiss/{}", work.id), "Dismiss",
                format!("Dismiss {} from In flight", work.title), false, {
                    let selection = (work.id.clone(), controls.revision.clone());
                    let cancel = format!("attention-cancel/{}", work.id);
                    move |s, tx| {
                        s.attention.confirm = Some(selection.clone());
                        tx.focus_when_shown(&cancel, tx.by_keys());
                    }
                }));
        }
        DismissAttention::Available => notes.push("Full control is required to dismiss this item."),
        DismissAttention::Unavailable { reason } => notes.push(reason.as_str()),
    }
    match (&controls.retry, confirming) {
        (RetryAttention::ProjectChat { .. }, false) if s.can_chat => {
            actions.push(action(s, c, format!("attention-retry/{}", work.id), "Draft retry",
                format!("Draft retry in project chat for {}", work.title), true, {
                    let (id, revision) = (work.id.clone(), controls.revision.clone());
                    move |s, _| in_flight::manage(s, "prepare-retry", &id, &revision)
                }));
        }
        (RetryAttention::ProjectChat { .. }, false) => notes.push("Project chat access is required to prepare a retry."),
        (RetryAttention::Unavailable { reason }, false) if !notes.contains(&reason.as_str()) => notes.push(reason),
        _ => {}
    }
    let mut copy = col().w_full().child(content);
    if !notes.is_empty() {
        copy = copy.child(label(&notes.join(" "), META, c.secondary).w_full().px(8.).pb(4.).wrap());
    }
    if let Some((id, error)) = &s.attention.action_error && id == &work.id {
        copy = copy.child(label(error, META, c.waiting).w_full().px(8.).wrap().role("status"));
    }
    if actions.is_empty() {
        return result.child(copy);
    }
    let actions = row().items_center().gap(4.).children(actions);
    let action_layout = |copy: El, actions: El| if s.narrow.get() {
        col().w_full().gap(4.).child(copy).child(actions.self_end())
    } else {
        row().w_full().flex_wrap().justify_end().items_center().gap(6.)
            .child(copy.grow(1.).min_w(220.)).child(actions)
    };
    if show_confirmation {
        let prompt = col().w_full().gap(2.)
            .child(label("Dismiss from In flight?", SECTION, c.text).w_full().wrap())
            .child(label("Work and chat history stay unchanged.", META, c.secondary)
                .key(confirmation_copy).w_full().wrap());
        return result.child(copy).child(action_layout(prompt, actions).padding(8.)
            .radius(8.).continuous_corners().fill(c.card.mix(c.well, 0.35)));
    }
    result.child(action_layout(copy, actions.px(4.)))
}

pub(super) fn section(s: &State, items: &[UnfinishedWork], c: &Colors) -> El {
    let mut section = col().key("unfinished-work").w_full().max_w(720.).gap(16.);
    let plan = s.attention.plan(&s.catalog);
    for (category, name) in [
        (AttentionCategory::Blocked, "Blocked"),
        (AttentionCategory::Held, "On hold"),
        (AttentionCategory::Review, "In review"),
    ] {
        let mut groups = Vec::<(Option<&str>, Vec<&UnfinishedWork>)>::new();
        for work in items.iter().filter(|work| work.category.unwrap_or(match work.status.as_str() {
            "In review" => AttentionCategory::Review,
            "On hold" | "Asks before starting" => AttentionCategory::Held,
            _ => AttentionCategory::Blocked,
        }) == category) {
            if let Some(step) = work.id.strip_prefix("ordered:")
                && plan.is_some_and(|p| p.items.iter().any(|i| i.id == step)) { continue; }
            let id = work.project_id.as_deref();
            if let Some((_, children)) = groups.iter_mut().find(|(project, _)| *project == id) {
                children.push(work);
            } else {
                groups.push((id, vec![work]));
            }
        }
        if groups.is_empty() { continue; }
        let mut block = col().key(format!("attention-section/{name}")).w_full().gap(6.)
            .child(label(name, LABEL, c.text).px(12.).role("heading"));
        for (id, rows) in groups {
            let project = id.and_then(|id| s.catalog.project_bots.iter().find(|p| p.project_id.as_deref() == Some(id)));
            let project_name = project.map_or("No single project", |p| p.name.as_str());
            let mut header = row().w_full().min_h(36.).px(8.).gap(8.).items_center()
                .radius(8.).continuous_corners();
            if let Some(project) = project {
                let page = Page::Project(project.id.clone());
                header = neutral_focus(header, c).child(mark(s, Some(project), 20., c))
                    .role("button").label(format!("Open {} project chat", project.name))
                    .focusable(true).press_on_return().cursor(Cursor::Pointer).hover_fill(c.hover)
                    .on_press(move |s: &mut State| s.open(page.clone()));
            } else {
                header = header.child(glyph(&icons::IN_FLIGHT, 16., c.secondary).a11y_hidden());
            }
            header = header.child(label(project_name, SECTION, c.secondary).min_w(0.).shrink().max_lines(1))
                .child(label(&rows.len().to_string(), META, c.muted));
            if project.is_some() {
                header = header.child(el().grow(1.))
                    .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted).a11y_hidden());
            }
            let mut group = well(col().key(format!("attention/{name}/{}", id.unwrap_or("workspace"))), c, 12.)
                .w_full().padding(4.).child(header);
            for work in rows {
                group = group.child(row().w_full().px(8.).child(el().h(1.).grow(1.).fill(c.edge_soft)));
                group = group.child(item(s, work, c));
            }
            block = block.child(group);
        }
        section = section.child(block);
    }
    section
}

fn step_label(state: &str) -> &'static str {
    match state {
        "done" => "Verified",
        "cancelled" => "Cancelled",
        "paused" => "On hold",
        "approval" => "Needs your go-ahead",
        "review" => "Review result",
        "blocked" => "Blocked",
        "waiting" => "Waiting",
        "running" => "Working",
        "ready" => "Ready",
        "shipment" => "Awaiting shipment",
        "stopped" => "Stopped",
        "incomplete" => "Handoff incomplete",
        _ => "On hold",
    }
}

fn plan_action(key: &str) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match key {
        "plan-pause" => ("plan-pause", "Pause", "Hold this step before it starts. Other independent work can continue."),
        "plan-resume" => ("plan-resume", "Resume", "Restore this step’s previous approval and dependency requirements."),
        "plan-continue" => ("plan-continue", "Continue", "Let Tot start this step when its prerequisites are verified."),
        "plan-retry" => ("plan-retry", "Retry step", "Retry this step with the previous attempt as context. Check any partial work before continuing."),
        "plan-cancel" => ("plan-cancel", "Cancel step", "Cancel this queued step. Explicit dependents will keep waiting."),
        "plan-accept" => ("plan-accept", "Accept result", "Confirm you reviewed the worker result against the criteria. Dependent work can start."),
        _ => return None,
    })
}

pub(super) fn plan(s: &State, plan: &crate::host::WorkPlan, c: &Colors) -> El {
    let done = plan.items.iter().filter(|i| i.state == "done").count();
    let title = format!("Work plan · {done} of {} verified", plan.items.len());
    let expanded = s.attention.plan_expanded;
    let heading = row().key("work-plan-toggle").w_full().items_center().min_h(34.).gap(6.)
        .child(glyph(if expanded { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 14., c.secondary))
        .child(label(&title, SECTION, c.text)).role("button").label(&title).expanded(expanded)
        .cursor(Cursor::Pointer).focusable(true).press_on_return()
        .on_press(|s: &mut State| {
            s.attention.plan_expanded = !s.attention.plan_expanded;
            s.attention.step = None;
            s.attention.step_action = None;
        });
    let mut section = col().key("work-plan").w_full().max_w(720.).gap(6.).child(heading);
    if !expanded { return section }
    if plan.can_archive && s.can_operate && s.can_chat && s.attention.acting.is_none() {
        let revision = plan.revision.clone();
        if s.attention.step_action.as_ref().is_some_and(|(a, _, r)| *a == "plan-archive" && r == &revision) {
            let message = format!("Archive all {} steps? Tot will stop following this plan. Worker history and existing holds will stay in place.", plan.items.len());
            section = section.child(label(&message, META, c.secondary).w_full().wrap())
                .child(row().gap(6.).items_center()
                    .child(action(s, c, "plan/archive-confirm".into(), "Archive plan", "Confirm archive plan".into(), true,
                        move |s, _| in_flight::manage(s, "plan-archive", "plan", &revision)))
                    .child(action(s, c, "plan/archive-back".into(), "Back", "Keep plan".into(), false,
                        |s, _| s.attention.step_action = None)));
        } else {
            section = section.child(row().w_full().justify_end().child(action(s, c, "plan/archive".into(),
                "Archive plan", "Archive plan".into(), false, move |s, _| {
                    s.attention.step = None;
                    s.attention.step_action = Some(("plan-archive", "plan".into(), revision.clone()));
                })));
        }
    }
    for item in &plan.items {
        let status = step_label(&item.state);
        let highlight = matches!(item.state.as_str(), "approval" | "blocked" | "incomplete");
        let mut heading = row().w_full().items_center().gap(6.).min_h(28.)
            .child(label(&item.title, LABEL, c.text).min_w(0.).grow(1.).wrap())
            .child(label(status, META, if highlight { c.waiting } else { c.secondary }));
        let detail = s.attention.step.as_ref().filter(|d| s.can_operate && s.can_chat
            && d.id == item.id && d.revision == plan.revision);
        if s.can_operate && s.can_chat && s.attention.acting.is_none() {
            let id = item.id.clone();
            let revision = plan.revision.clone();
            let open = detail.is_some();
            heading = heading.child(action(s, c, format!("plan/inspect/{id}"), if open { "Close" } else { "Details" },
                format!("Step details for {}", item.title), false, move |s, _| {
                    if open {
                        s.attention.step = None;
                        s.attention.step_action = None;
                    } else { in_flight::manage(s, "plan-inspect", &id, &revision); }
                }));
        } else if s.attention.acting.as_ref().is_some_and(|(id, _)| id == &item.id) {
            heading = heading.child(label("Checking…", META, c.secondary));
        }
        let mut card = col().key(format!("step/{}", item.id)).w_full().padding(10.).gap(6.)
            .fill(c.well).radius(10.).continuous_corners().child(heading);
        let mut info = Vec::new();
        if item.attempt > 1 { info.push(format!("Attempt {}", item.attempt)); }
        let waiting = item.state != "cancelled" && !item.waiting_for.is_empty();
        let links = if waiting { &item.waiting_for } else { &item.dependencies };
        if item.state != "cancelled" && !links.is_empty() {
            let names = links.iter().map(|id| plan.items.iter().find(|i| i.id == *id)
                .map_or(id.as_str(), |i| i.title.as_str())).collect::<Vec<_>>().join(", ");
            let cancelled = waiting && plan.items.iter().any(|step|
                step.state == "cancelled" && links.contains(&step.id));
            if cancelled {
                info.push(format!("A prerequisite was cancelled. Ask Tot to revise the plan before continuing. Prerequisites include {names}."));
            } else {
                info.push(format!("{} {names}", if waiting { "Waiting for" } else { "After" }));
            }
        }
        if !info.is_empty() { card = card.child(label(&info.join(" · "), META, c.secondary).w_full().wrap()); }
        for worker in &item.workers {
            if let Some(bot) = s.catalog.project_bots.iter().find(|b| b.project_id.as_ref() == Some(&worker.project_id)) {
                let page = Page::Worker { project: bot.id.clone(), thread: worker.thread_id.clone() };
                let state = worker.verdict.as_deref().unwrap_or(&worker.status);
                let title = format!("{} · {state}", bot.name);
                card = card.child(action(s, c, format!("plan/worker/{}/{}", item.id, worker.thread_id), &title,
                    format!("Open {} worker", bot.name), false, move |s, _| s.open(page.clone())));
            }
            if let Some(reason) = worker.reason.as_deref() {
                card = card.child(label(reason, META, c.secondary).w_full().wrap_anywhere());
            }
        }
        if let Some(detail) = detail {
            if !detail.projects.is_empty() {
                card = card.child(label(&detail.projects.join(", "), SECTION, c.text).w_full().wrap());
            }
            card = card.child(label(&detail.request, META, c.text).w_full().wrap_anywhere())
                .child(label("Finish criteria", SECTION, c.secondary))
                .child(label(&detail.criteria, META, c.text).w_full().wrap_anywhere());
            let mut buttons = row().w_full().items_center().flex_wrap().gap(5.);
            if let Some((key, id, revision)) = &s.attention.step_action
                && id == &item.id && revision == &plan.revision
                && let Some((command, name, warning)) = plan_action(key) {
                card = card.child(label(warning, META, c.waiting).w_full().wrap());
                let (id, revision) = (id.clone(), revision.clone());
                buttons = buttons.child(action(s, c, format!("plan/confirm/{id}"), name, format!("Confirm {name}"), true,
                    move |s, _| in_flight::manage(s, command, &id, &revision)))
                    .child(action(s, c, "plan/back".into(), "Back", "Back".into(), false,
                        |s, _| s.attention.step_action = None));
            } else {
                for key in &item.actions {
                    let Some((command, name, _)) = plan_action(key) else { continue };
                    let (id, revision) = (item.id.clone(), plan.revision.clone());
                    buttons = buttons.child(action(s, c, format!("plan/{command}/{id}"), name, format!("{name} {}", item.title),
                        false, move |s, _| s.attention.step_action = Some((command, id.clone(), revision.clone()))));
                }
            }
            if !item.actions.is_empty() { card = card.child(buttons); }
        }
        section = section.child(card);
    }
    section
}
