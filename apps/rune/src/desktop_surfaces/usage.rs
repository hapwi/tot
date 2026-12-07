//! Native Rune Usage surface.
//!
//! Displays full-control account quotas and confirms reset-credit redemption.

use super::DesktopSurfacesState;
use super::models::{UsageAccount, UsageNotice};
use super::ui::{
    BADGE, BODY, LABEL, META, PAGE_TITLE, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar,
    inset_control, secondary_button, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{Cursor, El, Icon, Key, Phase, ScrollSpec, col, el, icon, row};

use std::collections::{BTreeMap, BTreeSet};

const GRIP: Icon = Icon {
    name: "drag-grip",
    view: 16.0,
    body: r#"<circle cx="5.75" cy="3.5" r="1.15" fill="currentColor"/><circle cx="10.25" cy="3.5" r="1.15" fill="currentColor"/><circle cx="5.75" cy="8" r="1.15" fill="currentColor"/><circle cx="10.25" cy="8" r="1.15" fill="currentColor"/><circle cx="5.75" cy="12.5" r="1.15" fill="currentColor"/><circle cx="10.25" cy="12.5" r="1.15" fill="currentColor"/>"#,
};

const ROW_STEP: f32 = 38.0; // min_h(32.) + gap(6.)

#[derive(Clone, Debug)]
pub(super) struct UsageProviderDrag {
    driver: String,
    snapshot: Vec<String>,
    start_index: usize,
}

fn hidden_file() -> Result<std::path::PathBuf, String> {
    crate::appearance::default_device_storage_path().map(|p| p.with_file_name("usage-hidden-providers.json")).ok_or_else(|| "Device settings folder unavailable.".to_owned())
}

fn order_file() -> Result<std::path::PathBuf, String> {
    crate::appearance::default_device_storage_path().map(|p| p.with_file_name("usage-provider-order.json")).ok_or_else(|| "Device settings folder unavailable.".to_owned())
}

pub(super) fn load_hidden() -> BTreeSet<String> {
    hidden_file().ok().and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub(super) fn load_order() -> Vec<String> {
    order_file().ok().and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn save_order(order: &[String]) -> Result<(), String> {
    let path = order_file()?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec(order).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Orders known provider drivers by saved preference, appending new providers alphabetically.
fn ordered_providers(known: &BTreeMap<String, String>, saved: &[String]) -> Vec<(String, String)> {
    let mut out = Vec::with_capacity(known.len());
    let mut seen = BTreeSet::new();
    for driver in saved {
        if let Some(name) = known.get(driver) && seen.insert(driver.clone()) {
            out.push((driver.clone(), name.clone()));
        }
    }
    for (driver, name) in known {
        if seen.insert(driver.clone()) {
            out.push((driver.clone(), name.clone()));
        }
    }
    out
}

fn provider_rank(driver: &str, order: &[String]) -> usize {
    order.iter().position(|d| d == driver).unwrap_or(usize::MAX)
}

impl DesktopSurfacesState {
    fn toggle_usage_provider(&mut self, driver: &str) {
        let mut hidden = self.usage_hidden.clone();
        if !hidden.remove(driver) { hidden.insert(driver.to_owned()); }
        let save = || -> Result<(), String> {
            let path = hidden_file()?;
            std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
            let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
            std::fs::write(&tmp, serde_json::to_vec(&hidden).unwrap()).map_err(|e| e.to_string())?;
            std::fs::rename(&tmp, path).map_err(|e| e.to_string())
        };
        match save() {
            Ok(()) => { self.usage_hidden = hidden; self.usage_error = None; }
            Err(e) => self.usage_error = Some(format!("Couldn’t save the provider filter. {e}")),
        }
    }

    fn current_usage_provider_ids(&self) -> Vec<String> {
        let mut known = BTreeMap::new();
        if let Some(snapshot) = &self.usage {
            for driver in snapshot.accounts.iter().map(|a| &a.provider)
                .chain(snapshot.notices.iter().filter_map(|n| n.provider.as_ref())) {
                known.insert(driver.clone(), super::models::provider_driver_label(driver));
            }
        }
        ordered_providers(&known, &self.usage_order).into_iter().map(|(d, _)| d).collect()
    }

    fn move_usage_provider(&mut self, driver: &str, delta: isize) {
        let mut order = self.current_usage_provider_ids();
        let Some(from) = order.iter().position(|d| d == driver) else { return };
        let to = (from as isize + delta).clamp(0, order.len().saturating_sub(1) as isize) as usize;
        if from == to { return; }
        let moved = order.remove(from);
        order.insert(to, moved);
        // Preserve any previously ordered drivers not currently present in the snapshot.
        for extra in &self.usage_order {
            if !order.contains(extra) { order.push(extra.clone()); }
        }
        match save_order(&order) {
            Ok(()) => { self.usage_order = order; self.usage_error = None; }
            Err(e) => self.usage_error = Some(format!("Couldn’t save the provider order. {e}")),
        }
    }

    fn drag_usage_provider(&mut self, driver: &str, phase: Phase, dy: f32, cancelled: bool) {
        match phase {
            Phase::Down => {
                let ids = self.current_usage_provider_ids();
                let Some(start_index) = ids.iter().position(|d| d == driver) else { return };
                let mut full = ids;
                for extra in &self.usage_order {
                    if !full.contains(extra) { full.push(extra.clone()); }
                }
                self.usage_drag = Some(UsageProviderDrag {
                    driver: driver.to_owned(),
                    snapshot: self.usage_order.clone(),
                    start_index,
                });
                self.usage_order = full;
            }
            Phase::Move => {
                let Some(drag) = self.usage_drag.as_ref().filter(|d| d.driver == driver) else { return };
                let visible_count = self.current_usage_provider_ids().len();
                if visible_count < 2 { return; }
                let steps = (dy / ROW_STEP).round() as isize;
                let target = (drag.start_index as isize + steps).clamp(0, (visible_count - 1) as isize) as usize;
                if let Some(current) = self.usage_order.iter().position(|d| d == driver) && current != target {
                    let moved = self.usage_order.remove(current);
                    self.usage_order.insert(target, moved);
                }
            }
            Phase::Up => {
                let Some(drag) = self.usage_drag.take() else { return };
                if cancelled {
                    self.usage_order = drag.snapshot;
                    return;
                }
                if let Err(e) = save_order(&self.usage_order) {
                    self.usage_order = drag.snapshot;
                    self.usage_error = Some(format!("Couldn’t save the provider order. {e}"));
                } else {
                    self.usage_error = None;
                }
            }
        }
    }
}

pub fn usage_view<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
    dock_room: f32,
) -> El {
    let margin = if narrow { 14. } else { 24. };
    let can_manage = s.client.scopes().can_manage_limits;
    let refreshing = s.usage_load.is_pending() || s.usage_action.is_pending();
    let refresh_disabled = !can_manage || (s.usage_action.is_pending() && !s.can_queue_usage_refresh());
    let refresh = inset_control(
        el().key("usage-refresh").size(34., 34.).center().radius(7.).continuous_corners(),
        false,
        refresh_disabled,
        c,
    )
    .role("button")
    .label("Refresh provider limits")
    .help("Refresh provider limits")
    .focusable(true)
    .disabled(refresh_disabled)
    .cursor(if refresh_disabled { Cursor::Default } else { Cursor::Pointer })
    .child(icon(&crate::hugeicons::REFRESH, 15.).color(if refresh_disabled { c.muted } else { c.text }))
    .on_press(move |root: &mut S| write(root).trigger_usage_refresh(true));
    let controls = row().padding(3.).gap(3.).items_center()
        .child(secondary_button("usage-providers".into(), "Providers", s.usage_selector_open,
            !can_manage || s.usage.is_none(), c, move |root: &mut S| {
                let state = write(root);
                state.usage_selector_open = !state.usage_selector_open;
            }))
        .child(refresh);

    let header = row()
        .key("usage-header")
        .w_full()
        .min_h(48.)
        .px(16.)
        .pl(dock_room.max(16.))
        .gap(10.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(txt("Usage", PAGE_TITLE, c.text))
        .child(el().grow(1.))
        .child(well_box(controls, c, 10.));

    let mut content = col()
        .w_full()
        .max_w(720.)
        .gap(14.)
        .px(margin)
        .py(18.);

    if !can_manage {
        content = content.child(banner(
            "Provider account limits require full control access on this Tot host.",
            true,
            c,
        ));
    } else {
        if let Some(err) = &s.usage_error {
            content = content.child(banner(err, true, c));
        } else if let Some(note) = &s.usage_notice {
            content = content.child(banner(note, false, c));
        }

        match &s.usage {
            None if refreshing => {
                content = content.child(txt("Loading account usage limits…", BODY, c.secondary));
            }
            None => {
                content = content.child(txt("No usage data loaded yet.", BODY, c.secondary));
            }
            Some(snapshot) => {
                let mut known_providers = BTreeMap::new();
                for driver in snapshot.accounts.iter().map(|a| &a.provider)
                    .chain(snapshot.notices.iter().filter_map(|n| n.provider.as_ref())) {
                    known_providers.insert(driver.clone(), super::models::provider_driver_label(driver));
                }
                let ordered = ordered_providers(&known_providers, &s.usage_order);
                let rank_list: Vec<String> = ordered.iter().map(|(d, _)| d.clone()).collect();
                if s.usage_selector_open {
                    let dragging_driver = s.usage_drag.as_ref().map(|d| d.driver.as_str());
                    let mut picker = col().w_full().padding(10.).gap(6.);
                    for (driver, name) in ordered {
                        let visible = !s.usage_hidden.contains(&driver);
                        let dragging = dragging_driver == Some(driver.as_str());
                        let drag_driver = driver.clone();
                        let key_driver = driver.clone();
                        let handle = el()
                            .key(format!("usage-provider-drag-{driver}"))
                            .size(24., 28.)
                            .center()
                            .radius(6.)
                            .continuous_corners()
                            .role("button")
                            .label(format!("Reorder {name}"))
                            .help(format!("Drag or press Up/Down to reorder {name}"))
                            .cursor(Cursor::Grab)
                            .focusable(true)
                            .hover_fill(c.well_hover)
                            .focus_fill(c.well_hover)
                            .child(icon(&GRIP, 13.).color(if dragging { c.text } else { c.muted }))
                            .on_drag(move |root: &mut S, d, _| {
                                let cancelled = d.cancelled();
                                write(root).drag_usage_provider(&drag_driver, d.phase, d.dy, cancelled);
                            })
                            .on_key(move |root: &mut S, ev, _| {
                                if ev.mods.cmd || ev.mods.ctrl || ev.mods.alt || ev.mods.shift {
                                    return false;
                                }
                                match ev.key {
                                    Key::Up => { write(root).move_usage_provider(&key_driver, -1); true }
                                    Key::Down => { write(root).move_usage_provider(&key_driver, 1); true }
                                    _ => false,
                                }
                            });
                        let mut line = row()
                            .key(format!("usage-provider-row-{driver}"))
                            .w_full()
                            .min_h(32.)
                            .pl(2.)
                            .pr(4.)
                            .gap(8.)
                            .items_center()
                            .radius(8.)
                            .continuous_corners()
                            .child(handle);
                        if dragging {
                            line = line.fill(c.active).border_gradient(1., c.edge_top, c.edge);
                        }
                        if let Some(mark) = super::ui::provider_brand_mark(&driver, 16., c) {
                            line = line.child(mark);
                        }
                        picker = picker.child(line
                            .child(txt(&name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
                            .child(super::ui::toggle_pill(format!("usage-provider-{driver}"),
                                &format!("Show {name}"), visible, false, c, move |root: &mut S| {
                                    write(root).toggle_usage_provider(&driver);
                                })));
                    }
                    content = content.child(well_box(picker, c, 10.));
                }
                if !snapshot.accounts.is_empty() && snapshot.accounts.iter().all(|a| s.usage_hidden.contains(&a.provider)) {
                    content = content.child(txt("Choose a provider to see its usage.", BODY, c.secondary));
                }
                if snapshot.accounts.is_empty() && snapshot.notices.is_empty() {
                    content = content.child(card_box(
                        col()
                            .w_full()
                            .padding(14.)
                            .gap(4.)
                            .child(txt("No provider accounts with usage limits", LABEL, c.text))
                            .child(txt(
                                "Connect a provider to see its limits.",
                                META,
                                c.secondary,
                            )),
                        c,
                        10.,
                    ));
                } else {
                    let mut visible_accounts: Vec<&UsageAccount> = snapshot
                        .accounts
                        .iter()
                        .filter(|a| !s.usage_hidden.contains(&a.provider))
                        .collect();
                    visible_accounts.sort_by_key(|a| provider_rank(&a.provider, &rank_list));
                    for account in visible_accounts {
                        content = content.child(usage_account_card(
                            s,
                            account,
                            write,
                            c,
                            refreshing,
                        ));
                    }
                }

                let mut visible_notices: Vec<&UsageNotice> = snapshot
                    .notices
                    .iter()
                    .filter(|n| n.provider.as_ref().is_none_or(|d| !s.usage_hidden.contains(d)))
                    .collect();
                visible_notices.sort_by_key(|n| {
                    n.provider
                        .as_deref()
                        .map_or(usize::MAX, |d| provider_rank(d, &rank_list))
                });
                let notices: Vec<String> = visible_notices
                    .into_iter()
                    .filter_map(UsageNotice::display_text)
                    .collect();
                if !notices.is_empty() {
                    let mut notice_col = col().w_full().padding(12.).gap(6.);
                    for item in notices {
                        notice_col = notice_col.child(txt(&item, META, c.secondary).w_full().wrap());
                    }
                    content = content.child(
                        col()
                            .w_full()
                            .gap(6.)
                            .child(txt("NOTICES", SECTION_TITLE, c.muted))
                            .child(card_box(notice_col, c, 10.)),
                    );
                }

            }
        }
    }

    let scroll_body = col()
        .key("usage-scroll")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .items_center()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(content);

    col()
        .key("usage-surface")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .child(header)
        .child(scroll_body)
}

fn usage_account_card<S: 'static>(
    s: &DesktopSurfacesState,
    account: &UsageAccount,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    busy: bool,
) -> El {
    let mut header = row().w_full().gap(9.).items_center();
    if let Some(mark) = super::ui::provider_brand_mark(&account.provider, 18., c) {
        header = header.child(mark);
    }
    let mut identity = col().min_w(0.).grow(1.).gap(2.)
        .child(txt(&account.label, PAGE_TITLE, c.text).w_full().wrap());
    if let Some(plan) = account.plan.as_deref().filter(|p| !p.trim().is_empty()) {
        identity = identity.child(txt(plan, META, c.secondary).w_full().wrap());
    }
    header = header.child(identity);
    let last_known = account.stale || s.usage_read_failed;
    if last_known {
        header = header.child(badge_pill("Last known", c.paused_bg, c.paused));
    }

    let mut card = col()
        .key(format!("usage-account-{}", account.id))
        .w_full()
        .padding(14.)
        .gap(10.)
        .child(header);

    if account.windows.is_empty() {
        card = card.child(txt("Awaiting fresh usage window reading.", META, c.muted));
    } else {
        let now = crate::work_area_project::models::now_secs();
        for window in &account.windows {
            let reset = window.resets_at.as_deref().filter(|at| at.is_ascii())
                .and_then(crate::work_area_project::models::parse_timestamp)
                .map(|epoch| epoch - now);
            if reset.is_some_and(|left| left <= 0) {
                card = card.child(col().w_full().gap(5.)
                    .child(txt(&window.label, LABEL, c.text).wrap())
                    .child(txt("Waiting for a post-reset reading", META, c.muted)));
                continue;
            }
            let pct = window.used_percent.clamp(0.0, 100.0);
            let bar_color = if pct >= 90.0 {
                c.error
            } else if pct >= 75.0 {
                c.paused
            } else {
                c.working
            };
            let remaining = 100. - pct;
            let label_row = row().w_full().gap(8.).items_center()
                .child(txt(&window.label, LABEL, c.text).grow(1.).min_w(0.).wrap())
                .child(txt(&format!("{remaining:.0}% left"), LABEL, bar_color));
            let mut track = row().w_full().h(10.).padding(2.).clip_rounded(5.);
            if remaining > 0. {
                track = track.child(el().h_full().radius(3.).fill(bar_color).grow(remaining as f32));
            }
            if pct > 0. {
                track = track.child(el().h_full().grow(pct as f32));
            }
            let mut meter = col().w_full().gap(5.).child(label_row).child(well_box(track, c, 5.));
            if let (Some(at), Some(left)) = (window.resets_at.as_deref(), reset) {
                let reset = match left {
                    ..60 => "Resets in under a minute".into(),
                    60..3600 => format!("Resets in {}m", left / 60),
                    3600..86400 => format!("Resets in {}h {}m", left / 3600, left % 3600 / 60),
                    _ => format!("Resets in {}d {}h", left / 86400, left % 86400 / 3600),
                };
                meter = meter.child(txt(&reset, BADGE, c.secondary).help(at));
            }
            card = card.child(meter);
        }
    }

    if let (Some(credits), Some(credit_id)) = (account.credits, account.credit_id.as_ref())
        && !last_known
        && credits > 0
        && !credit_id.trim().is_empty()
    {
        let confirming = s.pending_credit_redeem.as_ref().is_some_and(|pending| {
            pending.account_id == account.id && pending.credit_id == *credit_id
        });
        let acct_id = account.id.clone();
        let acct_label = account.label.clone();
        let cred_id = credit_id.clone();
        let credit_summary = format!(
            "{credits} reset credit{} available",
            if credits == 1 { "" } else { "s" }
        );

        if confirming {
            card = card.child(
                col()
                    .w_full()
                    .pt(4.)
                    .gap(8.)
                    .child(txt(&credit_summary, META, c.secondary))
                    .child(confirm_bar(
                        &format!("usage-redeem-{}", account.id),
                        "Redeem one credit and clear this account’s current windows? This cannot be undone.",
                        "Use credit",
                        "Cancel",
                        true,
                        busy,
                        c,
                        move |root: &mut S| write(root).cancel_redeem_credit(),
                        move |root: &mut S| write(root).confirm_redeem_credit(),
                    )),
            );
        } else {
            card = card.child(
                row()
                    .w_full()
                    .pt(4.)
                    .gap(8.)
                    .items_center()
                    .child(txt(&credit_summary, META, c.secondary).grow(1.))
                    .child(secondary_button(
                        format!("usage-redeem-{}", account.id),
                        "Use reset",
                        false,
                        busy,
                        c,
                        move |root: &mut S| {
                            write(root).begin_redeem_credit(
                                acct_id.clone(),
                                acct_label.clone(),
                                cred_id.clone(),
                            );
                        },
                    )),
            );
        }
    }

    well_box(card, c, 12.)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordered_providers_respects_saved_order_and_appends_new_alphabetically() {
        let known = BTreeMap::from([
            ("antigravity".to_owned(), "Antigravity".to_owned()),
            ("claudeAgent".to_owned(), "Claude".to_owned()),
            ("codex".to_owned(), "Codex".to_owned()),
            ("grok".to_owned(), "Grok".to_owned()),
        ]);
        let saved = vec!["codex".to_owned(), "grok".to_owned(), "deleted".to_owned()];
        let ordered = ordered_providers(&known, &saved);
        let ids: Vec<&str> = ordered.iter().map(|(d, _)| d.as_str()).collect();
        assert_eq!(ids, vec!["codex", "grok", "antigravity", "claudeAgent"]);
        assert!(provider_rank("codex", &ids.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>()) < provider_rank("claudeAgent", &ids.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>()));
    }
}
