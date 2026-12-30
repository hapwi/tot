use super::*;

pub(super) fn panel<S: 'static>(
    id: u64,
    pull: &PullRequestState,
    c: &ThemeColors,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> Option<El> {
    let draft = &pull.review;
    if draft.notes.is_empty() {
        return pull
            .file
            .as_ref()
            .and(pull.notice.as_ref())
            .map(|text| para(text, META, c.secondary).padding(8.).role("status"));
    }
    let current = draft.selected;
    let note = draft.notes.get(current)?;
    let count = draft.notes.len();
    let busy = pull.busy.is_some();
    let mut panel = col()
        .w_full()
        .min_w(0.)
        .gap(5.)
        .padding(8.)
        .border_sides([1., 0., 0., 0.], c.edge_soft);
    let mut header = row().w_full().items_center().gap(5.).flex_wrap().child(
        button(
            "review-toggle",
            &format!("Draft {}/{}", current + 1, count),
            !busy,
            false,
            c,
            move |s: &mut S| {
                let draft = get(s).review_mut(id);
                draft.expanded ^= true;
                draft.confirming = false;
            },
        )
        .help(if draft.expanded {
            "Collapse review"
        } else {
            "Show pending review"
        }),
    );
    if !draft.expanded {
        return Some(panel.child(header));
    }
    if count > 1 {
        for (key, title, step, label) in [
            ("review-prev", "‹", count - 1, "Previous draft"),
            ("review-next", "›", 1, "Next draft"),
        ] {
            header = header.child(
                button(key, title, !busy, false, c, move |s: &mut S| {
                    let draft = get(s).review_mut(id);
                    draft.selected = (current + step) % count;
                })
                .label(label),
            );
        }
    }
    panel = panel
        .child(header.child(el().grow(1.)).child(button(
            "remove-note",
            "Remove",
            !busy,
            false,
            c,
            move |s: &mut S| get(s).review_mut(id).remove(),
        )))
        .child(
            txt(
                format!("{} · {} line {}", note.path, note.side, note.line),
                TAB,
                c.text,
            )
            .truncate_head(),
        );
    if let Some(err) = pull.action_error.as_ref() {
        panel = panel.child(para(err, META, c.error).role("alert"));
    }
    if pull.detail.as_ref().is_some_and(|detail| !draft.matches(detail)) {
        panel = panel.child(para(
            "This diff changed. Copy your notes, remove the old drafts and select the updated lines.",
            META,
            c.error,
        ));
    }
    if busy {
        return Some(panel.child(para("Posting review…", META, c.secondary)));
    }
    if draft.confirming {
        let pr = pull.detail.as_ref()?;
        let target = format!(
            "Post {count} comment{} to {} #{} at {}?",
            if count == 1 { "" } else { "s" },
            pr.repository,
            pull.number,
            pr.head_sha.chars().take(9).collect::<String>()
        );
        panel = panel
            .child(para(&note.text.text, BODY, c.text).max_lines(4))
            .child(para(&target, META, c.secondary))
            .child(
                row()
                    .w_full()
                    .gap(6.)
                    .child(button("review-edit", "Edit", true, false, c, move |s: &mut S| {
                        get(s).review_mut(id).confirming = false
                    }))
                    .child(button(
                        "review-submit",
                        "Post review",
                        pull.reviewable() && draft.can_post(),
                        true,
                        c,
                        move |s: &mut S| get(s).submit_review(id),
                    )),
            );
    } else {
        panel = panel
            .child(
                text_input(&note.text, BODY)
                    .key("review-note")
                    .w_full()
                    .min_h(54.)
                    .max_h(120.)
                    .padding(5.)
                    .color(c.text)
                    .fill(c.search)
                    .radius(5.)
                    .label("Inline comment")
                    .placeholder("Write a comment on this line", c.muted)
                    .on_edit(move |s: &mut S| &mut get(s).review_mut(id).notes[current].text)
                    .on_input_change(move |s: &mut S, _| get(s).change_review_note(id)),
            )
            .child(
                row()
                    .w_full()
                    .items_center()
                    .gap(6.)
                    .flex_wrap()
                    .child(txt(
                        if draft.can_post() {
                            "Private until posted"
                        } else {
                            "Fill in each draft (1–16,384 characters)."
                        },
                        META,
                        c.secondary,
                    ))
                    .child(el().grow(1.))
                    .child(button(
                        "review-check",
                        "Review drafts",
                        pull.reviewable() && draft.can_post(),
                        true,
                        c,
                        move |s: &mut S| get(s).review_mut(id).confirming = true,
                    )),
            );
    }
    Some(panel)
}
