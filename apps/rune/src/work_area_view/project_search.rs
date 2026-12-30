use super::*;

pub(super) fn pane<S: 'static>(
    id: u64,
    p: &ProjectTab,
    c: &ThemeColors,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let search = &p.search;
    let input = text_input(&search.query, BODY)
        .key("project-query")
        .label("Search project contents")
        .placeholder("Search code", c.muted)
        .grow(1.)
        .min_w(0.)
        .h(28.)
        .px(7.)
        .py(4.)
        .radius(6.)
        .fill(c.search)
        .color(c.text)
        .on_edit(move |s: &mut S| &mut get(s).project_tab_mut(id).expect("open project").search.query)
        .on_input_change(move |s: &mut S, tx| {
            get(s).run_search(id, 0);
            tx.scroll_to_instant("project-results", 0., 0.);
        })
        .on_input_key(move |s: &mut S, event, tx| {
            let wa = get(s);
            let Some(p) = wa.project_tab_mut(id) else {
                return false;
            };
            let search = &mut p.search;
            let count = search.page.as_ref().map_or(0, |p| p.matches.len());
            match event.key {
                Key::Escape => wa.close_search(id),
                Key::Down | Key::Up if count > 0 => {
                    let step = if event.key == Key::Down { 1 } else { count - 1 };
                    search.selected = (search.selected + step) % count;
                    tx.scroll_center_in_instant(
                        "project-results",
                        format!("project-hit-{}", search.selected),
                    );
                }
                Key::Enter if !tx.key_repeat() => {
                    let index = search.selected;
                    if count == 0 && !search.loading {
                        wa.run_search(id, 0);
                    } else {
                        wa.open_hit(id, index, event.mods.cmd || event.mods.ctrl);
                    }
                }
                _ => return false,
            }
            true
        });
    let mut options = row().w_full().gap(4.).items_center();
    for (key, label, help, selected) in [
        ("search-case", "Aa", "Match case", search.case),
        ("search-word", "Word", "Whole words", search.word),
        ("search-regex", ".*", "Regular expression", search.regex),
    ] {
        options = options.child(
            chip_button(key, label, selected, c, move |s: &mut S| {
                let wa = get(s);
                let Some(p) = wa.project_tab_mut(id) else { return };
                match key {
                    "search-case" => p.search.case ^= true,
                    "search-word" => p.search.word ^= true,
                    _ => p.search.regex ^= true,
                }
                wa.run_search(id, 0);
            })
            .help(help)
            .label(help)
            .press_on_return(),
        );
    }
    let mut pane = col()
        .w_full()
        .grow(1.)
        .min_h(0.)
        .padding(8.)
        .gap(6.)
        .child(
            row().w_full().items_center().gap(4.).child(input).child(
                viewer_action(
                    "close-project-search",
                    "Return to folders",
                    &icons::CLEAR,
                    false,
                    c,
                    move |s: &mut S, _| get(s).close_search(id),
                )
                .press_on_return(),
            ),
        )
        .child(options);
    let mut list = col()
        .key("project-results")
        .label("Matching lines")
        .role("list")
        .grow(1.)
        .min_h(0.)
        .w_full()
        .scroll(ScrollSpec::default());
    if let Some(error) = &search.error {
        list = list
            .child(txt(error, BODY, c.status("Failed")))
            .child(chip_button(
                "retry-search",
                "Search again",
                false,
                c,
                move |s: &mut S| get(s).run_search(id, 0),
            ));
    } else if let Some(page) = &search.page {
        let count = page.matches.len();
        let more = !page.cursor.is_empty();
        let status = if search.loading {
            "Searching…".into()
        } else if count == 0 && !more && search.previous.is_empty() {
            "No matches".into()
        } else {
            format!("{count} matching line{}", if count == 1 { "" } else { "s" })
        };
        pane = pane.child(txt(format!("{status} · {}/{} files", page.scanned, page.total), META, c.secondary)
            .help(format!("Tracked and unignored text files up to 1 MiB. Skipped {} unavailable, large or binary files in this batch.", page.skipped)));
        let hits = page.matches.clone();
        let colors = *c;
        let selected = search.selected;
        list = list.child(col().w_full().growth(rune::GrowthSpec::default()).virtual_rows(
            count,
            48.,
            move |_: &S, i| format!("project-hit-{i}").into(),
            move |_: &S, i| {
                let hit = &hits[i];
                let path = format!("{}:{}", hit.path, hit.line);
                let label = format!("{path}  {}", hit.text);
                let mut item = col()
                    .key(format!("project-hit-{i}"))
                    .w_full()
                    .h(48.)
                    .px(6.)
                    .py(5.)
                    .role("button")
                    .focusable(true)
                    .focus_selected(i == selected)
                    .label(&label)
                    .help(label)
                    .cursor(Cursor::Pointer)
                    .radius(6.)
                    .hover_fill(colors.hover)
                    .on_press(move |s: &mut S| get(s).open_hit(id, i, false))
                    .on_middle_press(move |s: &mut S, _| get(s).open_hit(id, i, true))
                    .press_on_return()
                    .child(txt(path, META, colors.secondary).truncate_head())
                    .child(txt(&hit.text, BODY, colors.text).truncate());
                if i == selected {
                    item = item.fill(colors.active);
                }
                item
            },
        ));
    } else {
        list = list.child(txt(
            if search.loading {
                "Searching…"
            } else {
                "Search source files in this checkout. Use ↑ and ↓ to choose a line, then Enter to open it."
            },
            BODY,
            c.muted,
        ));
    }
    pane = pane.child(list);
    if !search.loading {
        let mut nav = row().w_full().gap(4.);
        for (key, title, step, shown) in [
            (
                "previous-search-page",
                "Previous",
                -1,
                !search.previous.is_empty(),
            ),
            (
                "next-search-page",
                "Next",
                1,
                search.page.as_ref().is_some_and(|p| !p.cursor.is_empty()),
            ),
        ] {
            if shown {
                nav = nav
                    .child(
                        viewer_action(
                            key,
                            title,
                            if step < 0 {
                                &icons::CHEVRON_UP
                            } else {
                                &icons::CHEVRON_DOWN
                            },
                            false,
                            c,
                            move |s: &mut S, tx| {
                                get(s).run_search(id, step);
                                tx.scroll_to_instant("project-results", 0., 0.);
                            },
                        )
                        .press_on_return(),
                    )
                    .child(txt(title, META, c.secondary));
            }
        }
        pane = pane.child(nav);
    }
    pane
}
