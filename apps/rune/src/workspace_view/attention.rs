use super::{Colors, El, LABEL, META, Page, State, col, glyph, icons, label, mark, row, selected_fill, well};
use crate::{
    host::{AttentionCategory, DismissAttention, RetryAttention, UnfinishedTarget, UnfinishedWork},
    in_flight,
};
use rune::Cursor;

fn action(key: String, text: &str, name: String, c: &Colors, press: impl Fn(&mut State, &mut rune::Tx) + 'static) -> El {
    row().key(key).h(36.).px(8.).items_center().radius(6.)
        .fill(c.active).border(1., c.edge).hover_fill(c.hover)
        .role("button").label(name).focusable(true).press_on_return().cursor(Cursor::Pointer)
        .on_press_tx(press).child(label(text, META, c.text).a11y_hidden())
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
    let mut content = row().key(format!("unfinished/{}", work.id)).w_full().items_center().gap(8.)
        .child(details);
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
        content = content.role("button").label(description).focusable(true).press_on_return()
            .cursor(Cursor::Pointer).radius(6.).hover_fill(c.well_hover)
            .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted).a11y_hidden());
    }

    let mut result = col().key(format!("attention-item/{}", work.id)).w_full().gap(6.).px(8.).py(8.)
        .child(content);
    let Some(controls) = &work.controls else {
        return result.child(label("Update the Tot host to manage this item from In flight.", META, c.secondary).w_full().wrap());
    };
    if s.attention.acting.as_ref().is_some_and(|(id, environment)|
        id == &work.id && s.catalog.environment_id.as_ref() == Some(environment)) {
        return result.child(label("Checking with Tot…", META, c.secondary).role("status"));
    }

    let confirming = s.attention.confirm.as_ref().is_some_and(|(id, revision)|
        id == &work.id && revision == &controls.revision);
    let mut actions = row().gap(6.);
    let mut notes = Vec::new();
    match (&controls.retry, confirming) {
        (RetryAttention::ProjectChat { .. }, false) if s.can_chat => {
            actions = actions.child(action(format!("attention-retry/{}", work.id), "Draft retry in chat",
                format!("Draft retry in project chat for {}", work.title), c, {
                    let (id, revision) = (work.id.clone(), controls.revision.clone());
                    move |s, _| in_flight::manage(s, "prepare-retry", &id, &revision)
                }));
        }
        (RetryAttention::ProjectChat { .. }, false) => notes.push("Project chat access is required to prepare a retry."),
        (RetryAttention::Unavailable { reason }, false) => notes.push(reason.as_str()),
        _ => {}
    }
    match &controls.dismiss {
        DismissAttention::Available if s.can_operate && confirming => {
            result = result.child(label("Remove this from attention? Work and chat history stay unchanged.", META, c.secondary).w_full().wrap());
            actions = actions.child(action(format!("attention-confirm/{}", work.id), "Dismiss item",
                format!("Confirm dismissal of {}", work.title), c, {
                    let (id, revision) = (work.id.clone(), controls.revision.clone());
                    move |s, _| in_flight::manage(s, "dismiss", &id, &revision)
                })).child(action(format!("attention-cancel/{}", work.id), "Cancel",
                    format!("Cancel dismissal of {}", work.title), c, {
                        let return_to = format!("attention-dismiss/{}", work.id);
                        move |s, tx| {
                            s.attention.confirm = None;
                            tx.focus_when_shown(&return_to, true);
                        }
                    }));
        }
        DismissAttention::Available if s.can_operate => {
            actions = actions.child(action(format!("attention-dismiss/{}", work.id), "Dismiss",
                format!("Dismiss {} from attention", work.title), c, {
                    let selection = (work.id.clone(), controls.revision.clone());
                    let cancel = format!("attention-cancel/{}", work.id);
                    move |s, tx| {
                        s.attention.confirm = Some(selection.clone());
                        tx.focus_when_shown(&cancel, true);
                    }
                }));
        }
        DismissAttention::Available => notes.push("Full control is required to dismiss this item."),
        DismissAttention::Unavailable { reason } if !notes.contains(&reason.as_str()) => notes.push(reason),
        _ => {}
    }
    if !notes.is_empty() {
        result = result.child(label(&notes.join(" "), META, c.secondary).w_full().wrap());
    }
    if let Some((id, error)) = &s.attention.action_error && id == &work.id {
        result = result.child(label(error, META, c.waiting).w_full().wrap().role("status"));
    }
    result.child(actions)
}

pub(super) fn section(s: &State, items: &[UnfinishedWork], c: &Colors) -> El {
    let mut section = col().key("unfinished-work").w_full().max_w(720.).gap(12.);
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
            let id = work.project_id.as_deref();
            if let Some((_, children)) = groups.iter_mut().find(|(project, _)| *project == id) {
                children.push(work);
            } else {
                groups.push((id, vec![work]));
            }
        }
        if groups.is_empty() { continue; }
        let mut block = col().key(format!("attention-section/{name}")).w_full().gap(6.)
            .child(label(name, META, c.secondary).px(12.).role("heading"));
        for (id, rows) in groups {
            let project = id.and_then(|id| s.catalog.project_bots.iter().find(|p| p.project_id.as_deref() == Some(id)));
            let project_name = project.map_or("No single project", |p| p.name.as_str());
            let mut header = row().w_full().min_h(36.).px(8.).gap(8.).items_center().radius(8.);
            if let Some(project) = project {
                let page = Page::Project(project.id.clone());
                header = header.child(mark(s, Some(project), 20., c))
                    .role("button").label(format!("Open {} project chat", project.name))
                    .focusable(true).press_on_return().cursor(Cursor::Pointer).hover_fill(c.hover)
                    .on_press(move |s: &mut State| s.open(page.clone()));
            } else {
                header = header.child(glyph(&icons::IN_FLIGHT, 16., c.secondary).a11y_hidden());
            }
            header = header.child(label(project_name, LABEL, c.text).min_w(0.).shrink().max_lines(1))
                .child(label(&rows.len().to_string(), META, c.muted));
            if project.is_some() {
                header = header.child(rune::el().grow(1.))
                    .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted).a11y_hidden());
            }
            let mut group = well(col().key(format!("attention/{name}/{}", id.unwrap_or("workspace"))), c, 12.)
                .w_full().padding(4.).gap(2.).child(selected_fill(header, c));
            for (i, work) in rows.into_iter().enumerate() {
                if i > 0 {
                    group = group.child(row().w_full().px(8.).child(rune::el().h(1.).grow(1.).fill(c.edge_soft)));
                }
                group = group.child(item(s, work, c));
            }
            block = block.child(group);
        }
        section = section.child(block);
    }
    section
}
