use super::*;

fn find(p: &mut ProjectTab, diff: bool) -> &mut code::Find {
    if diff { &mut p.diff_find } else { &mut p.file_find }
}

pub(super) fn bar<S: 'static>(
    tab_id: u64,
    state: &code::Find,
    diff: bool,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let input = text_input(&state.query, BODY)
        .key("code-find-input")
        .label(if diff { "Find in diff" } else { "Find in source" })
        .placeholder(if diff { "Find in diff" } else { "Find text or :line" }, c.muted)
        .color(c.text)
        .grow(1.)
        .min_w(0.)
        .h(28.)
        .px(7.)
        .py(4.)
        .radius(6.)
        .fill(c.search)
        .on_edit(move |s: &mut S| {
            &mut find(get_mut(s).project_tab_mut(tab_id).expect("open file"), diff).query
        })
        .on_input_change(move |s: &mut S, tx| {
            let Some(p) = get_mut(s).project_tab_mut(tab_id) else { return };
            if diff {
                p.diff_find.update(p.change_diff.as_deref().unwrap_or_default(), true);
            } else {
                p.file_find.update(
                    p.file_content.as_ref().and_then(|f| f.text.as_deref()).unwrap_or_default(),
                    false,
                );
            }
            find(p, diff).reveal(diff, 0, tx);
        })
        .on_input_key(move |s: &mut S, ev, tx| {
            let Some(p) = get_mut(s).project_tab_mut(tab_id) else { return false };
            let state = find(p, diff);
            match ev.key {
                Key::Escape => state.open = false,
                Key::Enter if !diff && state.query.text.starts_with(':') => state.reveal(diff, 0, tx),
                Key::Enter | Key::Up | Key::Down => {
                    state.reveal(diff, if ev.mods.shift || ev.key == Key::Up { -1 } else { 1 }, tx)
                }
                _ => return false,
            }
            true
        });
    let count = if state.query.text.is_empty() {
        String::new()
    } else if state.matches.is_empty() {
        "No matches".into()
    } else {
        format!("{}/{}", state.index + 1, state.matches.len())
    };
    let mut bar =
        row().w_full().gap(4.).items_center().px(8.).py(4.).child(input).child(txt(count, META, c.secondary));
    for (key, title, icon, step) in [
        ("code-prev", "Previous matching line", &icons::CHEVRON_UP, -1),
        ("code-next", "Next matching line", &icons::CHEVRON_DOWN, 1),
    ] {
        bar = bar.child(
            viewer_action(key, title, icon, false, c, move |s: &mut S, tx| {
                if let Some(p) = get_mut(s).project_tab_mut(tab_id) {
                    find(p, diff).reveal(diff, step, tx);
                }
            })
            .disabled(state.matches.is_empty())
            .press_on_return(),
        );
    }
    bar.child(
        viewer_action("code-find-close", "Close find", &icons::CLEAR, false, c, move |s: &mut S, _| {
            if let Some(p) = get_mut(s).project_tab_mut(tab_id) {
                find(p, diff).open = false;
            }
        })
        .press_on_return(),
    )
}
