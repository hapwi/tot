//! Native Rune Usage surface.
//!
//! Preserves exact full-control scope gating, scoped inline confirmation before
//! irreversible reset-credit redemption, and system-browser portal URL actions.

use super::DesktopSurfacesState;
use super::models::{UsageAccount, UsageNotice};
use super::ui::{
    BADGE, BODY, LABEL, META, PAGE_TITLE, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar,
    external_url_button, secondary_button, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{ El, ScrollSpec, col, el, row};

use std::collections::{BTreeMap, BTreeSet};

fn hidden_file() -> Result<std::path::PathBuf, String> {
    crate::appearance::default_device_storage_path().map(|p| p.with_file_name("usage-hidden-providers.json")).ok_or_else(|| "Device settings folder unavailable.".to_owned())
}

pub(super) fn load_hidden() -> BTreeSet<String> {
    hidden_file().ok().and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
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
}

pub fn usage_view<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    narrow: bool,
) -> El {
    let margin = if narrow { 14. } else { 24. };
    let can_manage = s.client.scopes().can_manage_limits;
    let refreshing = s.usage_load.is_pending() || s.usage_action.is_pending();

    let header = row()
        .key("usage-header")
        .w_full()
        .min_h(48.)
        .px(16.)
        .gap(10.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(txt("Usage", PAGE_TITLE, c.text))
        .child(el().grow(1.))
        .child(secondary_button("usage-providers".into(), "Providers", s.usage_selector_open,
            !can_manage || s.usage.is_none(), c, move |root: &mut S| {
                let state = write(root);
                state.usage_selector_open = !state.usage_selector_open;
            }))
        .child(secondary_button(
            "usage-refresh".into(),
            if refreshing { "Refreshing…" } else { "Refresh" },
            false,
            !can_manage || refreshing,
            c,
            move |root: &mut S| write(root).trigger_usage_refresh(),
        ))
        .child(secondary_button(
            "usage-close".into(),
            "Done",
            false,
            false,
            c,
            move |root: &mut S| {
                write(root).close();
            },
        ));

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
                if s.usage_selector_open {
                    let mut providers = BTreeMap::new();
                    for driver in snapshot.accounts.iter().map(|a| &a.provider)
                        .chain(snapshot.notices.iter().filter_map(|n| n.provider.as_ref()))
                        .chain(snapshot.links.iter().filter_map(|l| l.driver.as_ref())) {
                        providers.insert(driver.clone(), super::models::provider_driver_label(driver));
                    }
                    let mut picker = col().w_full().padding(12.).gap(6.);
                    for (driver, name) in providers {
                        let visible = !s.usage_hidden.contains(&driver);
                        picker = picker.child(row().w_full().items_center()
                            .child(txt(&name, LABEL, c.text).grow(1.))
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
                if snapshot.accounts.is_empty() {
                    content = content.child(card_box(
                        col()
                            .w_full()
                            .padding(14.)
                            .gap(4.)
                            .child(txt("No provider accounts with usage limits", LABEL, c.text))
                            .child(txt(
                                "Connect or sign in to a supported provider on your Tot host to inspect live quotas.",
                                META,
                                c.secondary,
                            )),
                        c,
                        10.,
                    ));
                } else {
                    for account in snapshot.accounts.iter().filter(|a| !s.usage_hidden.contains(&a.provider)) {
                        content = content.child(usage_account_card(
                            s,
                            account,
                            write,
                            c,
                            refreshing,
                        ));
                    }
                }

                let notices: Vec<String> = snapshot
                    .notices
                    .iter()
                    .filter(|n| n.provider.as_ref().is_none_or(|d| !s.usage_hidden.contains(d)))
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

                let visible_links: Vec<_> = snapshot.links.iter().enumerate().filter(|(_, l)| l.driver.as_ref().is_none_or(|d| !s.usage_hidden.contains(d))).collect();
                if !visible_links.is_empty() {
                    let mut links_col = col().w_full().padding(12.).gap(8.);
                    for (idx, link) in visible_links {
                        links_col = links_col.child(
                            row()
                                .key(format!("usage-portal-row-{idx}"))
                                .w_full()
                                .gap(10.)
                                .items_center()
                                .child(
                                    col()
                                        .grow(1.)
                                        .shrink()
                                        .min_w(0.)
                                        .gap(2.)
                                        .child(txt(&link.label, LABEL, c.text))
                                        .child(txt(&link.url, META, c.muted).shrink().min_w(0.)),
                                )
                                .child(external_url_button(
                                    format!("usage-portal-open-{idx}"),
                                    "Open",
                                    &link.url,
                                    c,
                                    move |root: &mut S, result| {
                                        write(root).record_usage_portal_open(result);
                                    },
                                )),
                        );
                    }
                    content = content.child(
                        col()
                            .w_full()
                            .gap(6.)
                            .child(txt("EXTERNAL PORTALS", SECTION_TITLE, c.muted))
                            .child(card_box(links_col, c, 10.)),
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
    if let Some((mark, tinted)) = crate::provider_icons::mark(&account.provider) {
        let mark = rune::icon(mark, 18.);
        header = header.child(if tinted { mark.color(c.text) } else { mark });
    }
    let mut identity = col().min_w(0.).grow(1.).gap(2.)
        .child(txt(&account.label, PAGE_TITLE, c.text).w_full().wrap());
    if let Some(plan) = account.plan.as_deref().filter(|p| !p.trim().is_empty()) {
        identity = identity.child(txt(plan, META, c.secondary).w_full().wrap());
    }
    header = header.child(identity);
    if account.stale {
        header = header.child(badge_pill("Stale", c.paused_bg, c.paused));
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
        for window in &account.windows {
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
            if let Some(at) = window.resets_at.as_deref()
                && at.is_ascii()
                && let Some(epoch) = crate::work_area_project::models::parse_timestamp(at)
            {
                let left = epoch - crate::work_area_project::models::now_secs();
                let reset = match left {
                    ..=0 => "Reset due".to_owned(),
                    1..60 => "Resets in under a minute".into(),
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
