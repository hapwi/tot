use super::*;
use crate::{
    hugeicons,
    work_area_context::{Category, ContextTab, Metric, Report},
};

fn count(n: u64) -> String {
    match n {
        0..=999 => n.to_string(),
        1000..=9999 => format!("{:.1}k", n as f64 / 1000.),
        _ => format!("{:.0}k", n as f64 / 1000.),
    }
}
fn share_text(pct: f32) -> String {
    if pct > 0. && pct < 0.1 {
        "<0.1%".into()
    } else if pct < 1. {
        format!("{pct:.1}%")
    } else {
        format!("{pct:.0}%")
    }
}
fn style(label: &str, c: &ThemeColors) -> (&'static Icon, Color) {
    let (glyph, [r, g, b]) = match label {
        "Thinking" => (&hugeicons::BRAIN, [185, 162, 108]),
        "Messages" => (&hugeicons::MESSAGE_SQUARE_TEXT, [177, 177, 181]),
        "Tools" => (&hugeicons::SETTINGS, [130, 148, 205]),
        "Project context" => (&hugeicons::FOLDER, [212, 153, 183]),
        "Shell" => (&hugeicons::TERMINAL, [102, 178, 134]),
        "Files" => (&hugeicons::FILE, [150, 176, 215]),
        "Tool catalog" => (&hugeicons::LAYOUT_GRID, [146, 152, 195]),
        "Skills" => (&hugeicons::BOOK_OPEN, [203, 149, 177]),
        "Summary" => (&hugeicons::MESSAGE_SQUARE_TEXT, [112, 171, 179]),
        "Code Mode" => (&hugeicons::SOURCE_CODE, [135, 164, 206]),
        "System" => (&hugeicons::SETTINGS, [176, 146, 201]),
        _ => (&hugeicons::MORE_HORIZONTAL, [144, 148, 156]),
    };
    let tone = Color {
        r: (r as f32 / 255.).powf(2.2),
        g: (g as f32 / 255.).powf(2.2),
        b: (b as f32 / 255.).powf(2.2),
        a: 1.,
    };
    (glyph, if c.dark { tone } else { tone.mix(c.text, 0.32) })
}
fn track(n: u64, total: u64, color: Color, c: &ThemeColors) -> El {
    let f = (n as f32 / total.max(1) as f32).min(1.);
    row()
        .h(4.)
        .radius(2.)
        .fill(c.edge)
        .child(el().h_full().grow(f * 100.).fill(color).radius(2.))
        .child(el().grow((1. - f) * 100.))
}
fn select<S: 'static>(node: El, cat: &Category, from_tile: bool, get: fn(&mut S) -> &mut WorkAreaState) -> El {
    let name = cat.label.clone();
    node.role("button")
        .label(&name)
        .cursor(Cursor::Pointer)
        .focusable(true)
        .help(format!(
            "{} · {}{} tokens",
            name,
            if cat.estimated { "≈" } else { "" },
            cat.tokens
        ))
        .on_press(move |s: &mut S| {
            if let Some(t) = get(s).context_mut() {
                t.selected = (t.from_tile != from_tile || t.selected.as_ref() != Some(&name))
                    .then(|| name.clone());
                t.from_tile = from_tile;
            }
        })
}
fn details(cat: &Category, c: &ThemeColors, small: bool) -> El {
    let (_, tone) = style(&cat.label, c);
    let total: u64 = cat.details.iter().map(|part| part.count).sum();
    let caption = match cat.label.as_str() {
        "Unattributed" => "The provider reported more tokens than the available records explain.".into(),
        "Thinking" => "Reasoning tokens reported by the provider. Private reasoning stays hidden.".into(),
        _ if cat.details.is_empty() => "No itemized data for this reading.".into(),
        "Tool catalog" => format!("{total} tool definitions · available to the model"),
        "Tools" => format!("{total} direct calls · includes input and results"),
        "Code Mode" => format!("{total} code cells · includes nested tool results"),
        _ => format!("{} · {} tokens", cat.label, cat.tokens),
    };
    let mut panel = col()
        .key(format!("context-details-{}", cat.label))
        .w_full().gap(4.).padding(10.).fill(c.panel).radius(7.)
        .child(txt(caption, META, c.secondary).wrap());
    for part in &cat.details {
        let mut line = row().w_full().items_center().gap(8.)
            .child(txt(&part.label, BODY, c.text).w(0.).grow(1.).min_w(0.).truncate());
        if part.count > 0 {
            line = line.child(txt(format!("×{}", part.count), META, c.secondary));
        }
        if !small {
            line = line.child(track(part.tokens, cat.tokens, tone, c).w(110.));
        }
        panel = panel.child(line.child(row().w(64.).justify_end().child(
            txt(format!("≈{}", part.tokens), META, c.text),
        )));
    }
    panel
}

fn chart<S: 'static>(
    report: &Report,
    metric: Metric,
    c: &ThemeColors,
    small: bool,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let title = match metric {
        Metric::Added => "Added over time",
        Metric::Total => "Context over time",
        Metric::Cache => "Cached input",
    };
    let mut head = row()
        .w_full()
        .items_center()
        .child(txt(if small { "History" } else { title }, LABEL, c.secondary).grow(1.));
    for (mode, name) in [
        (Metric::Added, "Added"),
        (Metric::Total, "Total"),
        (Metric::Cache, "Cache"),
    ] {
        head = head.child(chip_button(
            &format!("context-{name}"),
            name,
            mode == metric,
            c,
            move |s: &mut S| {
                if let Some(t) = get(s).context_mut() {
                    t.metric = mode;
                }
            },
        ));
    }
    let turns = &report.turns;
    let start = turns.len().saturating_sub(if small { 40 } else { 96 });
    let values: Vec<_> = (start..turns.len())
        .map(|i| match metric {
            Metric::Added if i == 0 && turns[i].ordinal > 1 => None,
            Metric::Added => {
                Some(turns[i].used as i64 - if i == 0 { 0 } else { turns[i - 1].used as i64 })
            }
            Metric::Total => Some(turns[i].used as i64),
            Metric::Cache => turns[i].cached.map(|n| n as i64),
        })
        .collect();
    let peak = values.iter().flatten().map(|v| v.unsigned_abs()).max();
    let mut body = col().w_full().gap(6.).child(head);
    let Some(peak) = peak else {
        return body.child(txt("No readings reported.", BODY, c.muted));
    };
    let mut bars = row().items_end().h(48.).w_full().gap(2.);
    for (i, value) in values.iter().enumerate() {
        let v = value.unwrap_or(0);
        let color = if value.is_none() {
            c.edge
        } else if v < 0 {
            c.paused
        } else if metric == Metric::Cache {
            style("Shell", c).1
        } else {
            style("Tools", c).1
        };
        let h = 46. * v.unsigned_abs() as f32 / peak.max(1) as f32;
        bars = bars.child(
            el().grow(1.)
                .h(h.max(2.))
                .radius(2.)
                .fill(color.alpha(0.64))
                .hover_fill(color)
                .help(format!(
                    "#{} · {}",
                    turns[start + i].ordinal,
                    value.map_or("Unavailable".into(), |n| {
                        if metric == Metric::Added { format!("{n:+} tokens") } else { format!("{n} tokens") }
                    })
                )),
        );
    }
    let last = turns.last().unwrap();
    body.child(
        col()
            .w_full()
            .padding(10.)
            .gap(5.)
            .radius(8.)
            .fill(c.card)
            .border(1., c.edge_soft)
            .child(bars)
            .child(
                row()
                    .w_full()
                    .child(txt(format!("#{}", turns[start].ordinal), META, c.muted).grow(1.))
                    .child(txt(format!("Peak {}", count(peak)), META, c.secondary))
                    .child(el().grow(1.))
                    .child(txt(
                        format!(
                            "#{} · {}",
                            last.ordinal,
                            values
                                .last()
                                .copied()
                                .flatten()
                                .map_or("—".into(), |n| if n < 0 {
                                    format!("−{}", count(n.unsigned_abs()))
                                } else if metric == Metric::Added && n > 0 {
                                    format!("+{}", count(n as u64))
                                } else {
                                    count(n as u64)
                                })
                        ),
                        META,
                        c.secondary,
                    )),
            ),
    )
}

pub(super) fn view<S: 'static>(
    tab: &ContextTab,
    c: &ThemeColors,
    small: bool,
    get: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut body = col()
        .key("context-report")
        .w_full()
        .h_full()
        .padding(if small { 12. } else { 20. })
        .gap(13.)
        .scroll(ScrollSpec::default());
    let refresh = viewer_action(
        "context-refresh",
        "Refresh context",
        &hugeicons::REFRESH,
        false,
        c,
        move |s: &mut S, _| {
            if let Some(t) = get(s).context_mut() {
                t.refresh = true;
            }
        },
    );
    let Some(data) = &tab.report else {
        return body.child(
            row()
                .items_center()
                .w_full()
                .child(
                    txt(
                        tab.error.as_deref().unwrap_or("Reading context…"),
                        BODY,
                        c.secondary,
                    )
                    .grow(1.)
                    .wrap(),
                )
                .child(refresh),
        );
    };
    let mut head = row().key("context-header").items_center().w_full().gap(6.);
    let used = data.used.unwrap_or(0);
    if let (Some(n), Some(max)) = (data.used, data.limit.filter(|m| *m > 0)) {
        let pct = n as f32 * 100. / max as f32;
        head = head
            .child(crate::desktop_surfaces::ui::meter_arc(
                pct, 17., 2., c.text, c,
            ))
            .child(txt(format!("{pct:.0}%"), TextStyle::new(16., 600.), c.text));
    }
    let totals = match (data.used, data.limit) {
        (Some(n), Some(max)) => format!("{} / {}", count(n), count(max)),
        (Some(n), _) => format!("{} tokens", count(n)),
        _ => "Context".into(),
    };
    head = head.child(
        txt(totals, LABEL, c.secondary)
            .truncate()
            .shrink()
            .min_w(0.),
    );
    let cache = match (data.cached, data.input) {
        (Some(n), Some(all)) if all > 0 && n <= all => Some(txt(
            format!("Cache hit {:.2}%", 100. * n as f64 / all as f64),
            BODY,
            c.muted,
        )),
        _ => None,
    };
    if !small && let Some(label) = cache.clone() {
        head = head.child(txt("·", LABEL, c.muted)).child(label);
    }
    head = head
        .child(el().grow(1.))
        .child(chip_button(
            "context-raw",
            if tab.raw { "Chart" } else { "Raw" },
            tab.raw,
            c,
            move |s: &mut S| {
                if let Some(t) = get(s).context_mut() {
                    t.raw = !t.raw;
                }
            },
        ))
        .child(viewer_action(
            "context-export",
            "Download context report",
            &hugeicons::DOWNLOAD,
            false,
            c,
            move |s: &mut S, tx| {
                let Some(bytes) = get(s)
                    .context_mut()
                    .and_then(|t| t.report.as_ref())
                    .and_then(|r| serde_json::to_vec_pretty(r).ok())
                else {
                    return;
                };
                tx.save_file(
                    rune::FileDialogOptions {
                        title: "Save context report".into(),
                        file_name: Some("context.json".into()),
                        ..Default::default()
                    },
                    move |s: &mut S, path, _| {
                        let error = match path {
                            Ok(Some(path)) => {
                                std::fs::write(path, &bytes).err().map(|e| e.to_string())
                            }
                            Ok(None) => None,
                            Err(e) => Some(e.to_string()),
                        };
                        if let Some(t) = get(s).context_mut() {
                            t.error = error;
                        }
                    },
                );
            },
        ))
        .child(refresh);
    body = body.child(head);

    if let Some(e) = &tab.error {
        body = body.child(txt(e, BODY, c.paused).wrap());
    }
    if tab.raw {
        return body.child(
            txt(
                serde_json::to_string_pretty(data).unwrap_or_default(),
                TextStyle::new(12., 400.).lh(18.).mono(),
                c.text,
            )
            .wrap(),
        );
    }
    if data.used.is_none() {
        return body.child(
            txt(
                "This provider hasn’t reported context usage for this conversation.",
                BODY,
                c.secondary,
            )
            .wrap(),
        );
    }
    let mut bar = row().w_full().h(5.).gap(1.).radius(2.).fill(c.edge_soft);
    let mut tiles = (if small { col() } else { row() })
        .key("context-tiles")
        .w_full()
        .h(if small && data.categories.len() > 2 {
            136.
        } else if small {
            70.
        } else {
            102.
        })
        .padding(4.)
        .gap(3.)
        .fill(c.card)
        .border(1., c.edge_soft)
        .radius(9.);
    let mut minor = vec![];
    let mut other = 0.;
    let mut mobile = vec![];
    let pane = BODY_W.with(|w| if w.get().is_finite() { w.get() } else { 620. }) - 64.;
    for (index, cat) in data.categories.iter().enumerate() {
        let (glyph, tone) = style(&cat.label, c);
        let selected = tab.selected.as_ref() == Some(&cat.label);
        let pct = 100. * cat.tokens as f32 / used.max(1) as f32;
        bar = bar.child(el().h_full().grow(cat.tokens as f32).fill(tone).radius(1.));
        let tile = col()
            .key(format!("context-tile-{}", cat.label))
            .radius(5.)
            .border(1., if selected { tone } else { c.edge })
            .fill(c.panel.mix(tone, if selected { 0.25 } else { 0.105 }))
            .hover_fill(c.panel.mix(tone, 0.19));
        let width = pane * pct / 100.;
        let tile_label = if !small && cat.label == "Project context" && width < 135. {
            "Project"
        } else {
            cat.label.as_str()
        };
        let top = row()
            .w_full()
            .gap(5.)
            .items_center()
            .child(icon(glyph, 14.).color(tone))
            .child(
                txt(tile_label, TAB_FONT, c.text)
                    .min_w(0.)
                    .shrink()
                    .truncate(),
            );
        let share = txt(
            share_text(pct),
            TITLE,
            c.text,
        );
        let tokens = txt(count(cat.tokens), META, c.secondary);
        if small {
            // A readable two-column summary instead of compressing the desktop mosaic.
            if index < 4 {
                let card = tile
                    .w(0.)
                    .grow(1.)
                    .h_full()
                    .padding(9.)
                    .child(top)
                    .child(el().grow(1.))
                    .child(
                        row()
                            .w_full()
                            .items_center()
                            .child(share)
                            .child(el().grow(1.))
                            .child(tokens),
                    );
                mobile.push(select(card, cat, true, get));
            }
        } else if pct < 11. && index > 0 {
            other += pct;
            minor.push(select(
                tile.grow(1.)
                    .w_full()
                    .center()
                    .child(icon(glyph, 14.).color(tone)),
                cat,
                true,
                get,
            ));
        } else {
            let mut bottom = row().w_full().gap(5.).items_center().child(share);
            if width > 106. {
                bottom = bottom.child(tokens);
            }
            let head = if width >= 37. + tile_label.len() as f32 * 7. {
                top
            } else {
                icon(glyph, 14.).color(tone)
            };
            tiles = tiles.child(select(
                tile.w(0.)
                    .grow(pct)
                    .h_full()
                    .padding(8.)
                    .child(head)
                    .child(el().grow(1.))
                    .child(bottom),
                cat,
                true,
                get,
            ));
        }
    }
    if small {
        let mut children = mobile.into_iter();
        while let Some(first) = children.next() {
            let mut line = row().w_full().h(0.).grow(1.).gap(4.).child(first);
            if let Some(next) = children.next() {
                line = line.child(next);
            }
            tiles = tiles.child(line);
        }
    } else if !minor.is_empty() {
        let cols = minor.len().div_ceil(3);
        let mut children = minor.into_iter();
        for _ in 0..cols {
            let mut column = col()
                .h_full()
                .w(0.)
                .min_w(32.)
                .grow(other.max(6.) / cols as f32)
                .gap(3.);
            for child in children.by_ref().take(3) {
                column = column.child(child);
            }
            tiles = tiles.child(column);
        }
    }
    if let Some(limit) = data.limit {
        bar = bar.child(el().grow(limit.saturating_sub(used) as f32));
    }
    if used > 0 {
        let mut caption = row().w_full().items_center().child(
            txt(
                if small && data.categories.len() > 4 {
                    "Top categories"
                } else {
                    "Used context"
                },
                LABEL,
                c.secondary,
            )
            .grow(1.),
        );
        if small && let Some(label) = cache {
            caption = caption.child(label);
        }
        body = body
            .child(bar)
            .child(col().w_full().gap(6.).child(caption).child(tiles));
    }
    if tab.from_tile && let Some(cat) = data.categories.iter().find(|cat| tab.selected.as_ref() == Some(&cat.label)) {
        body = body.child(details(cat, c, small));
    }
    if !data.turns.is_empty() {
        body = body.child(chart(data, tab.metric, c, small, get));
    }
    for (title, group) in [("Session", 0), ("Setup & rules", 1), ("Other", 2)] {
        let rows: Vec<_> = data
            .categories
            .iter()
            .filter(|cat| {
                let section = match cat.label.as_str() {
                    "Project context" | "System" | "Tool catalog" | "Skills" => 1,
                    "Unattributed" => 2,
                    _ => 0,
                };
                section == group
            })
            .collect();
        if rows.is_empty() {
            continue;
        }
        let total = rows.iter().map(|cat| cat.tokens).sum();
        let mut list = col()
            .w_full()
            .radius(8.)
            .padding(1.)
            .fill(c.edge)
            .border(1., c.edge)
            .gap(1.)
            .clip_rounded(8.);
        for cat in rows {
            let (glyph, tone) = style(&cat.label, c);
            let pct = 100. * cat.tokens as f32 / used.max(1) as f32;
            let active = tab.selected.as_ref() == Some(&cat.label);
            let expanded = active && !tab.from_tile;
            let line = row()
                .key(format!("context-row-{}", cat.label))
                .w_full()
                .h(34.)
                .items_center()
                .px(10.)
                .gap(8.)
                .fill(if active {
                    c.active
                } else {
                    c.panel.mix(c.card, 0.3)
                })
                .hover_fill(c.hover)
                .child(icon(glyph, 14.).color(tone))
                .child(
                    txt(&cat.label, BODY, c.text)
                        .w(0.)
                        .grow(1.)
                        .min_w(0.)
                        .truncate(),
                )
                .child(track(cat.tokens, used, tone, c).w(if small { 18. } else { 110. }))
                .child(row().w(54.).justify_end().child(txt(
                    if active {
                        cat.tokens.to_string()
                    } else {
                        count(cat.tokens)
                    },
                    LABEL,
                    c.text,
                )))
                .child(row().w(38.).justify_end().child(txt(
                    share_text(pct),
                    META,
                    c.secondary,
                )))
                .child(icon(if expanded { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12.).color(c.muted));
            list = list.child(select(line, cat, false, get));
            if expanded {
                list = list.child(details(cat, c, small));
            }
        }
        body = body.child(
            col()
                .w_full()
                .gap(6.)
                .child(
                    row()
                        .w_full()
                        .child(txt(title, LABEL, c.secondary).grow(1.))
                        .child(txt(count(total), META, c.muted)),
                )
                .child(list),
        );
    }
    let note = if data.categories.iter().any(|cat| cat.label == "Unattributed") {
        "Category sizes are estimates. Unattributed is the portion missing from available records."
    } else {
        "Category sizes are estimates based on available records."
    };
    body.child(txt(note, META, c.muted).wrap())
}
