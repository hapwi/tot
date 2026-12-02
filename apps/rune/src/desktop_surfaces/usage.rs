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
use rune::{Color, El, ScrollSpec, col, el, row};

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
                    for account in &snapshot.accounts {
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

                if !snapshot.links.is_empty() {
                    let mut links_col = col().w_full().padding(12.).gap(8.);
                    for (idx, link) in snapshot.links.iter().enumerate() {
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
    let mut header = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(
            txt(&account.label, LABEL, c.text)
                .grow(1.)
                .shrink()
                .min_w(0.),
        )
        .child(badge_pill(&account.provider, c.pill, c.secondary));
    if let Some(plan) = &account.plan
        && !plan.trim().is_empty()
    {
        header = header.child(badge_pill(plan, c.pill, c.secondary));
    }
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
            let fill_ratio = (pct as f32 / 100.0).clamp(0.0, 1.0);
            let mut label_row = row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(txt(&window.label, META, c.text).grow(1.).shrink().min_w(0.))
                .child(txt(&format!("{:.0}% used", pct), META, bar_color));
            if let Some(resets) = &window.resets_at
                && !resets.trim().is_empty()
            {
                label_row = label_row.child(txt(&format!("Resets {resets}"), BADGE, c.muted));
            }
            let bar = well_box(
                row()
                    .w_full()
                    .h(8.)
                    .clip_rounded(4.)
                    .child(
                        el().h_full()
                            .grow(fill_ratio.max(0.001))
                            .fill(if fill_ratio > 0.0 {
                                bar_color
                            } else {
                                Color::TRANSPARENT
                            }),
                    )
                    .child(el().h_full().grow((1.0 - fill_ratio).max(0.001))),
                c,
                4.,
            );
            card = card.child(col().w_full().gap(4.).child(label_row).child(bar));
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

    card_box(card, c, 10.)
}
