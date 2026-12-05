use super::*;

pub(super) fn section(s: &State, project: &Channel, c: &Colors) -> Option<El> {
    if project.settled_workers.is_empty() {
        return None;
    }
    let mut group = well(col(), c, 11.).w_full().gap(2.).padding(3.);
    for worker in &project.settled_workers {
        let page = Page::Worker { project: project.id.clone(), thread: worker.thread_id.clone() };
        let selected = s.page == page;
        let title = worker.task_title();
        let item = row().key(format!("team-settled/{}", worker.thread_id))
            .w_full().min_h(if s.embedded { 48. } else { 40. })
            .px(9.).py(7.).gap(8.).items_center().radius(7.)
            .role("button").label(format!("Open settled thread {title}"))
            .focusable(true).press_on_return().cursor(Cursor::Pointer)
            .hover_fill(c.well_hover).focus_fill(c.hover)
            .child(glyph(&icons::CHECK, 14., c.secondary))
            .child(label(&title, LABEL, c.text).grow(1.).min_w(0.).max_lines(2))
            .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted))
            .on_press_tx(move |s: &mut State, tx| {
                s.open(page.clone());
                tx.focus_when_shown("transcript", false);
            });
        group = group.child(if selected { selected_fill(item, c) } else { item });
    }
    Some(col().key("team-settled").gap(5.).w_full().pt(15.)
        .child(row().px(8.).gap(6.).items_center()
            .child(label("Settled", SECTION, c.muted))
            .child(label(&project.settled_workers.len().to_string(), META, c.muted)))
        .child(group))
}
