//! Native Rune Usage surface.
//!
//! Displays full-control account quotas and confirms reset-credit redemption.

type PinnedMeter<'a> = (&'a str, &'a str, Option<f32>, String, Option<String>);

use super::DesktopSurfacesState;
use super::models::{UsageAccount, UsageNotice};
use super::ui::{
    BODY, LABEL, LABEL_STRONG, META, META_ON, PAGE_TITLE, SECTION_TITLE, badge_pill, banner, card_box,
    confirm_bar, inset_control, secondary_button, txt,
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

fn pinned_file() -> Result<std::path::PathBuf, String> {
    crate::appearance::default_device_storage_path().map(|p| p.with_file_name("usage-pinned-accounts.json")).ok_or_else(|| "Device settings folder unavailable.".to_owned())
}

/// The most accounts the top bar shows as usage meters.
pub(crate) const MAX_PINNED: usize = 4;

pub(super) fn load_pinned() -> Vec<String> {
    pinned_file().ok().and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn save_pinned(pinned: &[String]) -> Result<(), String> {
    let path = pinned_file()?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec(pinned).unwrap()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// The reset countdown for a window, or `None` without a usable reset time.
fn reset_in(resets_at: Option<&str>, now: i64) -> Option<i64> {
    resets_at.filter(|at| at.is_ascii())
        .and_then(crate::work_area_project::models::parse_timestamp)
        .map(|epoch| epoch - now)
}

fn reset_label(left: i64) -> String {
    match left {
        ..60 => "Resets in under a minute".into(),
        60..3600 => format!("Resets in {}m", left / 60),
        3600..86400 => format!("Resets in {}h {}m", left / 3600, left % 3600 / 60),
        _ => format!("Resets in {}d {}h", left / 86400, left % 86400 / 3600),
    }
}

/// Keep the countdown paired with the window that actually limits this account.
fn tightest_window(account: &UsageAccount, now: i64) -> Option<(f32, &str, Option<i64>)> {
    account.windows.iter()
        .filter_map(|w| {
            let reset = reset_in(w.resets_at.as_deref(), now);
            if reset.is_some_and(|seconds| seconds <= 0) { return None; }
            Some((100. - w.used_percent.clamp(0., 100.) as f32, w.label.as_str(), reset))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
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

fn native_meter(driver: &str) -> bool {
    matches!(driver, "claudeAgent" | "codex" | "grok" | "antigravity")
}

impl DesktopSurfacesState {
    // Native usage reports use the provider instance ID. A missing sample must
    // never move a pin to a different account of the same provider.
    pub(super) fn can_pin_provider(&self, instance: &str, driver: &str) -> bool {
        native_meter(driver) || self.usage_pinned.iter().any(|id| id == instance) ||
            self.usage.as_ref().is_some_and(|u| u.accounts.iter().any(|a| a.id == instance))
    }

    pub(crate) fn load_rail_limits(&mut self, manual: bool) {
        if !self.scopes().can_manage_limits { return; }
        if !self.providers_load.is_pending() { self.request_providers_load(); }
        if !self.usage_load.is_pending() { self.request_usage_load(); }
        self.trigger_usage_refresh(manual);
    }

    pub(crate) fn rail_limits<S: 'static>(&self, expanded: Option<&str>,
        toggle: fn(&mut S, Option<String>), write: fn(&mut S) -> &mut Self, c: &ThemeColors) -> Option<El> {
        if !self.scopes().can_manage_limits { return None; }
        let now = crate::work_area_project::models::now_secs();
        let accounts = self.usage.as_ref().map_or(&[][..], |u| u.accounts.as_slice());
        let motion = rune::Spring::smooth(0.3, 0.);
        let mut list = col().w_full().px(6.).py(5.).label("Provider limits").frame_motion(motion);
        let mut entries = Vec::new();
        if let Some(data) = &self.providers_data {
            for provider in data.providers.iter().filter(|p| p.enabled) {
                entries.push((&provider.instance_id, &provider.driver, &provider.name));
            }
        } else {
            entries.extend(accounts.iter().map(|a| (&a.id, &a.provider, &a.label)));
        }
        if entries.is_empty() {
            let status = if self.providers_load.is_pending() { "Reading limits…" }
                else if self.providers_data.as_ref().is_some_and(|d| d.available) { "No providers enabled" }
                else { "Limits unavailable" };
            list = list.child(txt(status, META, c.muted).px(5.));
        }
        for (index, (id, driver, name)) in entries.into_iter().enumerate() {
            let mut entry = col().key(format!("limit-entry-{id}")).w_full().frame_motion(motion);
            if index > 0 {
                entry = entry.child(el().w_full().px(5.).child(el().w_full().h(1.).fill(c.text.alpha(0.13))));
            }
            let account = accounts.iter().find(|a| &a.id == id);
            let open = expanded == Some(id.as_str());
            let mut line = row().key(format!("limit-{id}")).instant_changes().instant_entrances().w_full().h(35.).px(5.).gap(6.).items_center()
                .child(el().size(15., 15.).center().children(super::ui::provider_brand_mark(driver, 15., c)))
                .child(txt(if name.is_empty() { driver } else { name }, LABEL, c.text).shrink().min_w(0.).truncate());
            if let Some(account) = account {
                let visible = open || self.usage_pinned.contains(id);
                line = line.child(el().size(20., 20.).children(visible.then(|| usage_pin(self, account, write, c, true))));
            }
            line = line.child(el().grow(1.));
            if let Some((left, window, reset)) = account.and_then(|a| tightest_window(a, now)) {
                let stale = self.usage_read_failed || account.is_some_and(|a| a.stale);
                let tone = if stale { c.muted } else { super::ui::usage_tone(left, c) };
                let hint = reset.map_or_else(|| window.to_owned(), |v| format!("{window} · {}", reset_label(v)));
                if !open { line = line.help(hint); }
                line = line.child(super::ui::meter_arc(left, 14., 2., tone, c))
                    .child(txt(&format!("{left:.0}% {}", if stale { "last known" } else { "left" }), META_ON, tone));
            } else {
                let reason = self.usage.as_ref().and_then(|u| u.notices.iter().find(|n|
                    n.provider.as_ref() == Some(driver) && n.label.as_ref().is_none_or(|l| l == name)))
                    .and_then(|n| n.message.as_deref()).unwrap_or("No limit data reported");
                line = line.help(reason).child(txt("No data", META, c.muted));
            }
            if let Some(account) = account {
                let next = (!open).then(|| id.clone());
                line = line.radius(6.).hover_fill(c.hover).cursor(Cursor::Pointer).role("button")
                    .label(format!("{name} limit details")).focusable(true).press_on_return()
                    .on_press(move |root: &mut S| toggle(root, next.clone()));
                let drawer = col().key(format!("limit-details-{id}")).w_full().min_h(0.)
                    .clip_rounded(0.).frame_motion(motion)
                    .child(usage_account_card(self, account, write, c, self.usage_action.is_pending(), true));
                entry = entry.child(line.expanded(open))
                    .child(if open { drawer } else { drawer.h(0.).inert().a11y_hidden() });
            } else {
                entry = entry.child(line);
            }
            list = list.child(entry);
        }
        if let Some(error) = self.usage_error.as_deref() {
            list = list.child(txt(error, META, c.error).w_full().wrap());
        } else if let Some(note) = self.usage_notice.as_deref() {
            list = list.child(txt(note, META, c.secondary).w_full().wrap());
        }
        Some(list)
    }

    pub(crate) fn pinned_usage_meters(&self) -> Vec<PinnedMeter<'_>> {
        let now = crate::work_area_project::models::now_secs();
        self.usage_pinned.iter().filter_map(|id| {
            let account = self.usage.as_ref().and_then(|u| u.accounts.iter().find(|a| &a.id == id));
            let provider = self.providers_data.as_ref()
                .and_then(|data| data.providers.iter().find(|p| &p.instance_id == id));
            if provider.is_some_and(|p| !p.enabled) { return None; }
            let (driver, label) = if let Some(a) = account {
                (a.provider.as_str(), a.label.as_str())
            } else if let Some(p) = provider {
                (p.driver.as_str(), p.name.as_str())
            } else if native_meter(id) {
                (id.as_str(), if id == "claudeAgent" { "Claude" } else { id.as_str() })
            } else {
                return None;
            };
            if self.usage_hidden.contains(driver) { return None; }
            if let Some((left, window, reset)) = account.and_then(|a| tightest_window(a, now)) {
                Some((id.as_str(), driver, Some(left), format!("{label} · {window}: {left:.0}% left"), reset.map(reset_label)))
            } else {
                let notice = self.usage.as_ref().and_then(|snapshot| snapshot.notices.iter()
                    .find(|n| n.provider.as_deref() == Some(driver) && n.label.as_deref() == Some(label)))
                    .and_then(|n| n.message.as_deref()).unwrap_or("Waiting for usage data");
                Some((id.as_str(), driver, None, format!("{label} · {notice}"), None))
            }
        }).take(MAX_PINNED).collect()
    }

    /// Pins accounts without touching the device's saved pins, for gallery captures.
    #[cfg(test)]
    pub(crate) fn pin_usage_for_test(&mut self, ids: Vec<String>) {
        self.usage_hidden.clear();
        self.usage_pinned = ids;
    }

    #[cfg(test)]
    pub(crate) fn open_usage_providers_for_test(&mut self) {
        self.usage_selector_open = true;
    }

    pub(super) fn toggle_usage_pin(&mut self, account_id: &str) {
        let mut pinned = self.usage_pinned.clone();
        if let Some(at) = pinned.iter().position(|id| id == account_id) {
            pinned.remove(at);
        } else if self.pinned_usage_meters().len() >= MAX_PINNED {
            self.usage_error = Some(format!("The top bar holds {MAX_PINNED} usage meters. Unpin one first."));
            return;
        } else {
            pinned.push(account_id.to_owned());
        }
        match save_pinned(&pinned) {
            Ok(()) => { self.usage_pinned = pinned; self.usage_error = None; }
            Err(e) => self.usage_error = Some(format!("Couldn’t save pinned usage. {e}")),
        }
    }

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
        el().key("usage-refresh").size(32., 32.).center().radius(8.).continuous_corners(),
        false,
        refresh_disabled,
        c,
    )
    .role("button")
    .label("Refresh provider limits")
    .help(if refreshing { "Refreshing…" } else { "Refresh provider limits" })
    .focusable(true)
    .disabled(refresh_disabled)
    .cursor(if refresh_disabled { Cursor::Default } else { Cursor::Pointer })
    .child(icon(&crate::hugeicons::REFRESH, 15.).color(if refresh_disabled || refreshing { c.muted } else { c.text }))
    .on_press(move |root: &mut S| write(root).trigger_usage_refresh(true));
    let providers_disabled = !can_manage || s.usage.is_none();
    let open = s.usage_selector_open;
    let ink = if providers_disabled { c.muted } else { c.text };
    let providers = inset_control(
        row().key("usage-providers").h(32.).pl(10.).pr(8.).gap(7.).items_center().radius(8.).continuous_corners(),
        open,
        providers_disabled,
        c,
    )
    .role("button")
    .label("Providers")
    .expanded(open)
    .focusable(true)
    .disabled(providers_disabled)
    .cursor(if providers_disabled { Cursor::Default } else { Cursor::Pointer })
    .child(icon(&crate::hugeicons::CPU, 14.).color(if providers_disabled { c.muted } else { c.secondary }))
    .child(txt("Providers", if open { META_ON } else { META }, ink))
    .child(icon(if open { &crate::hugeicons::CHEVRON_UP } else { &crate::hugeicons::CHEVRON_DOWN }, 13.).color(c.secondary))
    .on_press(move |root: &mut S| {
        let state = write(root);
        state.usage_selector_open = !state.usage_selector_open;
    });
    let controls = row().gap(6.).items_center().child(providers).child(refresh);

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
        .child(controls);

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
                    let mut picker = col().w_full().padding(10.).gap(6.)
                        .child(row().w_full().px(6.).pt(2.).pb(4.).gap(8.).items_center()
                            .child(txt("Shown providers", LABEL_STRONG, c.text).grow(1.))
                            .child(txt("Drag to reorder", META, c.muted)));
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
                    content = content.child(card_box(picker, c, 10.));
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
                            false,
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
                            .child(txt("Notices", SECTION_TITLE, c.text))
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

impl DesktopSurfacesState {
    pub(crate) fn usage_popup_body(&self, id: &str, driver: &str, label: &str, c: &ThemeColors) -> El {
        let body = col().w_full().gap(10.).padding(12.);
        if let Some(account) = self.usage.as_ref().and_then(|u| u.accounts.iter().find(|a| a.id == id)) {
            let (header, _) = account_header(self, account, c);
            account_windows(body.child(header), account, c)
        } else {
            body.child(row().w_full().gap(8.).items_center()
                .children(super::ui::provider_brand_mark(driver, 18., c))
                .child(txt(label, LABEL, c.secondary).min_w(0.).grow(1.).wrap()))
        }
    }
}

fn account_header(s: &DesktopSurfacesState, account: &UsageAccount, c: &ThemeColors) -> (El, bool) {
    let mut header = row().w_full().gap(11.).items_center();
    if let Some(mark) = super::ui::provider_brand_mark(&account.provider, 18., c) {
        header = header.child(super::ui::field_box(row().size(36., 36.).center().child(mark), c, 9.));
    }
    let mut identity = col().min_w(0.).grow(1.).gap(1.)
        .child(txt(&account.label, LABEL_STRONG, c.text).w_full().wrap());
    if let Some(plan) = account.plan.as_deref().filter(|p| !p.trim().is_empty()) {
        identity = identity.child(txt(plan, META, c.secondary).w_full().wrap());
    }
    header = header.child(identity);
    let last_known = account.stale || s.usage_read_failed;
    if last_known {
        header = header.child(badge_pill("Last known", c.paused_bg, c.paused));
    }
    (header, last_known)
}

fn account_windows(mut card: El, account: &UsageAccount, c: &ThemeColors) -> El {
    if account.windows.is_empty() {
        card = card.child(txt("Awaiting fresh usage window reading.", META, c.muted));
    } else {
        let now = crate::work_area_project::models::now_secs();
        let mut tiles = row().w_full().flex_wrap().gap(10.);
        for window in &account.windows {
            let reset = reset_in(window.resets_at.as_deref(), now);
            let tile = row().grow(1.).min_w(196.).gap(12.).padding(12.).items_center();
            if reset.is_some_and(|left| left <= 0) {
                tiles = tiles.child(super::ui::field_box(tile
                    .child(col().grow(1.).min_w(0.).gap(2.)
                        .child(txt(&window.label, LABEL, c.text).wrap())
                        .child(txt("Waiting for a post-reset reading", META, c.muted).wrap())), c, 10.));
                continue;
            }
            let remaining = (100. - window.used_percent.clamp(0.0, 100.0)) as f32;
            let tone = super::ui::usage_tone(remaining, c);
            let mut copy = col().grow(1.).min_w(0.).gap(2.)
                .child(txt(&window.label, LABEL, c.text).w_full().wrap())
                .child(txt(&format!("{remaining:.0}% left"), META_ON, tone));
            if let (Some(at), Some(left)) = (window.resets_at.as_deref(), reset) {
                copy = copy.child(txt(&reset_label(left), META, c.secondary).help(at));
            }
            tiles = tiles.child(super::ui::field_box(tile
                .child(super::ui::usage_ring(remaining, 48., 4.5, rune::TextStyle::new(13., 650.).lh(16.), c))
                .child(copy), c, 10.));
        }
        card = card.child(tiles);
    }

    card
}

fn usage_pin<S: 'static>(
    s: &DesktopSurfacesState,
    account: &UsageAccount,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    compact: bool,
) -> El {
    let pinned = s.usage_pinned.iter().any(|id| id == &account.id);
    let pin_id = account.id.clone();
    let pin_label = if pinned { format!("Unpin {} from the top bar", account.label) } else { format!("Pin {} to the top bar", account.label) };
    let pin = el().key(format!("usage-pin-{}", account.id)).center().continuous_corners();
    if compact {
        pin.size(20., 20.).radius(5.).hover_fill(c.text.alpha(0.09))
    } else {
        inset_control(pin.size(32., 32.).radius(8.), pinned, false, c)
    }
        .role("button").label(&pin_label).help(&pin_label).checked(pinned).focusable(true).cursor(Cursor::Pointer)
        .child(icon(&crate::hugeicons::PIN, if compact { 12. } else { 15. }).color(if compact && pinned { c.text } else if pinned { c.action } else { c.secondary }))
        .on_press(move |root: &mut S| write(root).toggle_usage_pin(&pin_id))
}

fn usage_account_card<S: 'static>(
    s: &DesktopSurfacesState,
    account: &UsageAccount,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    busy: bool,
    compact: bool,
) -> El {
    let card = col().key(format!("usage-account-{}", account.id)).w_full();
    let (mut card, last_known) = if compact {
        let mut details = card.pl(26.).pr(6.).pt(2.).pb(11.).gap(7.).instant_changes().instant_entrances();
        let plan = account.plan.as_deref().unwrap_or("").trim();
        let tier = plan.strip_prefix("ChatGPT ").unwrap_or(plan);
        let tier = tier.strip_suffix(" Subscription").unwrap_or(tier);
        if !tier.is_empty() && !tier.eq_ignore_ascii_case("account")
            && !tier.eq_ignore_ascii_case(&format!("{} account", account.label))
            && !tier.eq_ignore_ascii_case(&account.label)
        {
            details = details.child(txt(tier, META_ON, c.secondary).help(plan).w_full().truncate());
        }
        let now = crate::work_area_project::models::now_secs();
        let mut groups: Vec<(&str, Vec<_>)> = Vec::new();
        for window in &account.windows {
            let (family, label) = window.label.split_once(" · ").unwrap_or(("", &window.label));
            if let Some((_, rows)) = groups.iter_mut().find(|(name, _)| *name == family) {
                rows.push((label, window));
            } else {
                groups.push((family, vec![(label, window)]));
            }
        }
        for (i, (family, windows)) in groups.into_iter().enumerate() {
            if i > 0 { details = details.child(el().w_full().h(1.).fill(c.edge_soft)); }
            if !family.is_empty() {
                details = details.child(txt(family, META_ON, c.text).w_full().truncate());
            }
            for (label, window) in windows {
                let reset = match reset_in(window.resets_at.as_deref(), now) {
                    Some(t) if t > 0 => reset_label(t),
                    Some(_) => "Awaiting update".into(),
                    None => "Reset unknown".into(),
                };
                details = details.child(row().w_full().gap(6.).items_center()
                    .child(txt(label, META, c.secondary).grow(1.).min_w(0.).truncate())
                    .child(txt(&reset, META, c.muted).max_lines(1)));
            }
        }
        (details, account.stale || s.usage_read_failed)
    } else {
        let (header, stale) = account_header(s, account, c);
        let header = header.child(usage_pin(s, account, write, c, false));
        (account_windows(card.padding(16.).gap(14.).child(header), account, c), stale)
    };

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
                        super::ui::ConfirmText {
                                prompt: "Redeem one credit and clear this account’s current windows? This cannot be undone.",
                                confirm_label: "Use credit",
                                cancel_label: "Cancel",
                            },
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

    if compact { card } else { card_box(card, c, 12.) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_usage_respects_hidden_providers() {
        let mut s = crate::tests::state("http://127.0.0.1:1", false);
        s.surfaces.pin_usage_for_test(vec!["claudeAgent".into(), "grok".into()]);
        s.surfaces.usage_hidden.insert("claudeAgent".into());
        let meters = s.surfaces.pinned_usage_meters();
        assert_eq!(meters.len(), 1);
        assert_eq!(meters[0].0, "grok");
    }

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
