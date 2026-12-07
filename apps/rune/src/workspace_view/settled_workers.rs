use super::*;

pub(super) fn section(s: &State, project: &Channel, c: &Colors) -> Option<El> {
    let workers = project.settled_workers();
    if workers.is_empty() {
        return None;
    }
    let expanded = s.expanded_settled.contains(&project.id);
    let id = project.id.clone();
    let header = row().key("team-settled-toggle").w_full()
        .min_h(if s.embedded { 44. } else { 28. })
        .px(8.).gap(6.).items_center().radius(7.)
        .hover_fill(c.hover).cursor(Cursor::Pointer)
        .role("button").label(format!("Settled, {}", workers.len())).expanded(expanded)
        .focusable(true).press_on_return()
        .on_press(move |s: &mut State| {
            if !s.expanded_settled.remove(&id) { s.expanded_settled.insert(id.clone()); }
        })
        .child(label("Settled", SECTION, c.muted))
        .child(label(&workers.len().to_string(), META, c.muted))
        .child(el().grow(1.))
        .child(glyph(if expanded { &icons::CHEVRON_UP } else { &icons::CHEVRON_DOWN }, 13., c.secondary));
    let section = col().key("team-settled").gap(5.).w_full().pt(15.).child(header);
    if !expanded { return Some(section); }
    let mut group = well(col(), c, 11.).w_full().gap(2.).padding(3.);
    for worker in workers {
        let page = Page::Worker { project: project.id.clone(), thread: worker.thread_id.clone() };
        let selected = s.page == page;
        let title = worker.task_title();
        let status = worker.status_label();
        let model = worker.model.as_deref().unwrap_or("Model unavailable");
        let glyph_shape = if status == "Finished" { &icons::CHECK } else { &icons::STATUS_IDLE };
        let mut detail = row().gap(5.).min_w(0.).items_center();
        if let Some(driver) = &worker.driver_kind {
            detail = detail.child(provider_mark(s, Some(driver), 13., c));
        }
        detail = detail.child(label(&format!("{model} · {status}"), META, c.muted).shrink().min_w(0.).max_lines(2));
        let item = row().key(format!("team-settled/{}", worker.thread_id))
            .w_full().min_h(if s.embedded { 48. } else { 40. })
            .px(9.).py(7.).gap(8.).items_center().radius(7.)
            .role("button").label(format!("Open {title} · {model} · {status}"))
            .focusable(true).press_on_return().cursor(Cursor::Pointer)
            .hover_fill(c.well_hover).focus_fill(c.hover)
            .child(glyph(glyph_shape, 14., c.secondary))
            .child(col().grow(1.).min_w(0.).gap(4.)
                .child(label(&title, LABEL, c.text).w_full().max_lines(2))
                .child(detail))
            .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted))
            .on_press_tx(move |s: &mut State, tx| {
                s.open(page.clone());
                tx.focus_when_shown("transcript", false);
            });
        group = group.child(if selected { selected_fill(item, c) } else { item });
    }
    Some(section.child(group))
}
