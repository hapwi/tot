//! System settings pages: Host & devices and Updates.

use super::DesktopSurfacesState;
use super::models::{
    EnvironmentEntry, HostMachineInfo, NetworkMode, PairingAccessLevel, PrivateNetworkStatus, SettingsTab,
};
use super::ui::{
    BODY, LABEL, META, PAGE_TITLE, SETTINGS_HEADING, badge_pill, banner, settings_group,
    external_url_button, input_field, primary_button, secondary_button, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{Cursor, El, SurfaceFit, col, el, row};
use std::time::Duration;

// ---------------------------------------------------------------------------
// Host & devices
// ---------------------------------------------------------------------------

fn section_copy(title: &str, description: &str, c: &ThemeColors) -> El {
    col().grow(1.).min_w(0.).gap(3.)
        .child(txt(title, SETTINGS_HEADING, c.text).w_full().wrap().role("heading").level(2))
        .child(txt(description, META, c.secondary).w_full().wrap())
}

fn system_status(label: &str, bg: rune::Color, fg: rune::Color) -> El {
    badge_pill(label, bg, fg).role("status").label(label)
}

fn worker_badge(enabled: bool, connected: bool, entry: Option<&EnvironmentEntry>, c: &ThemeColors) -> El {
    let (label, bg, fg) = if !enabled {
        ("Off", c.pill, c.muted)
    } else if !connected {
        ("Not connected", c.pill, c.muted)
    } else if entry.is_some_and(|e| e.authorized == Some(false)) {
        ("Approval expired", c.waiting_bg, c.waiting)
    } else if entry.is_some_and(|e| e.unavailable.is_some()) {
        ("Not ready", c.waiting_bg, c.waiting)
    } else {
        ("Connected", c.working_bg, c.working)
    };
    system_status(label, bg, fg)
}

struct Review<'a> {
    title: &'a str,
    detail: &'a str,
    confirm: &'a str,
    cancel: &'a str,
    destructive: bool,
    busy: bool,
}

fn review_panel<S: 'static>(
    key: &str,
    review: Review<'_>,
    rows: Option<El>,
    c: &ThemeColors,
    cancel: impl Fn(&mut S) + 'static,
    confirm: impl Fn(&mut S) + 'static,
) -> El {
    let confirm_button = if review.destructive {
        super::ui::danger_button(format!("{key}-confirm"), review.confirm, review.busy, c, confirm)
    } else {
        primary_button(format!("{key}-confirm"), review.confirm, review.busy, c, confirm)
    };
    let background = if review.destructive {
        c.waiting_bg.mix(c.card, 0.68)
    } else {
        c.card
    };
    col().key(format!("{key}-box")).w_full().padding(14.).gap(10.)
        .fill(background).radius(10.).continuous_corners().border(1., c.edge)
        .role("group").label(review.title)
        .child(col().w_full().gap(4.)
            .child(txt(review.title, super::ui::LABEL_STRONG, c.text).w_full().wrap().role("heading").level(3))
            .child(txt(review.detail, META, c.secondary).w_full().wrap_anywhere()))
        .children(rows)
        .child(row().w_full().flex_wrap().gap(8.).justify_end()
            .child(secondary_button(format!("{key}-cancel"), review.cancel, false, review.busy, c, cancel)
                .press_on_return())
            .child(confirm_button.press_on_return()))
}

pub fn settings_host_devices_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_manage = s.client.scopes().can_manage_limits;
    let loading = s.host_devices_load.is_pending();
    let busy = s.mutation.is_pending();

    if !can_manage {
        body = body.child(super::ui::permission_note(
            "This connection can view devices. To manage devices, worker environments, or linked hosts, use a connection with full control.",
            c,
        ));
    }

    body = body.child(
        row()
            .w_full()
            .items_center()
            .gap(12.)
            .child(section_copy(
                "Connected host",
                "The computer serving your Tot workspace. Use its private connection to pair other devices.",
                c,
            ))
            .child(super::ui::refresh_button(
                "host-devices-refresh", "Refresh host and devices", loading || busy, c,
                move |root: &mut S| write(root).request_host_devices_load(),
            )),
    );

    if s.settings_read_errors.contains_key(&SettingsTab::HostDevices) {
        return body;
    }
    if let Some(data) = &s.host_devices_data {
        if !loading {
            let missing = [
                (data.machines.is_none(), "paired devices"),
                (data.environments.is_none(), "worker environments"),
                (data.host_links.is_none(), "linked hosts"),
            ].into_iter().filter_map(|(missing, name)| missing.then_some(name)).collect::<Vec<_>>();
            if !missing.is_empty() {
                body = body.child(banner(
                    &format!("Couldn’t load {}. Refresh to retry.", missing.join(" and ")), true, c,
                ));
            }
        }
        // 1. This host (Tailscale / private connection) & paired devices (single-user own Mac/iPhone)
        if let Some(machines) = &data.machines {
            let host_opt = machines.host.as_ref();
            let can_manage_devices = can_manage
                && host_opt.and_then(|h| h.can_manage_devices).unwrap_or(true);
            let can_manage_host = s.client.scopes().can_host_control
                && host_opt.and_then(|h| h.can_manage_host).unwrap_or(true);
            let remote_ready = host_opt.is_some_and(|h| h.endpoint.starts_with("https:"));
            let host_label = host_opt
                .map(|h| h.name.as_str())
                .filter(|n| !n.is_empty())
                .unwrap_or("the host computer");
            let current_device_id = host_opt.and_then(|h| h.current_device_id.as_deref());
            let now_ms = s.pairing_now_ms();

            // 1a. Tot host & Tailscale / private network mode card
            if let Some(host) = host_opt {
                body = body.child(host_network_card(
                    s,
                    write,
                    c,
                    host,
                    NetworkStatus { can_manage_host, remote_ready, host_label, busy: busy || loading },
                ));
            } else {
                body = body.child(super::ui::permission_note("This host didn’t report its connection details.", c));
            }

            // 1b. Own-device pairing & paired devices card (single-user, no human invitations)
            let mut devices_header = row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(section_copy(
                    "Paired devices",
                    "Choose which of your devices can connect to this host and what they can do.",
                    c,
                ));
            if can_manage_devices {
                devices_header = devices_header.child(secondary_button(
                    "pair-device-toggle".into(),
                    if s.pairing_panel_open {
                        "Close pairing"
                    } else {
                        "Pair device"
                    },
                    s.pairing_panel_open,
                    busy || loading,
                    c,
                    move |root: &mut S| write(root).toggle_pairing_panel(),
                ));
            }
            body = body.child(devices_header);

            let mut card = col().w_full().padding(12.).gap(10.);

            if let Some(label) = &s.paired_device_label {
                card = card.child(txt(&format!("{label} connected"), LABEL, c.working)
                    .key("pairing-connected").w_full().wrap());
            }

            // Deliberate pairing panel (never auto-generated or displayed until user clicks)
            if can_manage_devices && s.pairing_panel_open {
                card = card.child(own_device_pairing_panel(
                    s,
                    write,
                    c,
                    remote_ready,
                    now_ms,
                    busy,
                ));
            }

            let mut active_devices: Vec<_> = machines
                .devices
                .iter()
                .filter(|d| d.revoked_at.is_none())
                .collect();
            // Newest pairing first, so a re-paired device's live entry leads its older ones.
            active_devices.sort_by_key(|d| std::cmp::Reverse(d.created_at.unwrap_or(0)));
            let mut seen_names = std::collections::HashSet::new();

            if active_devices.is_empty() && !s.pairing_panel_open {
                card = card.child(
                    col().w_full().gap(3.)
                        .child(txt("No paired devices", LABEL, c.text))
                        .child(txt(
                            if can_manage_devices { "Use Pair device to connect another Mac, Linux computer, or iPhone." }
                            else { "Devices with access to this host will appear here." },
                            META, c.secondary,
                        ).w_full().wrap()),
                );
            } else {
                for (idx, device) in active_devices.iter().enumerate() {
                    if idx > 0 || (can_manage_devices && s.pairing_panel_open) {
                        card = card.child(el().w_full().h(1.).fill(c.edge_soft));
                    }
                    let did = device.device_id.clone();
                    let is_mine = current_device_id == Some(did.as_str());
                    let confirming = s.device_confirm_revoke_id.as_deref() == Some(did.as_str());
                    let did_btn = did.clone();
                    let display_name = if !device.device_label.is_empty() {
                        &device.device_label
                    } else if !device.label.is_empty() {
                        &device.label
                    } else {
                        &device.device_id
                    };
                    let expired_device = device.expires_at.is_some_and(|exp| exp <= now_ms);
                    let older = !seen_names.insert(display_name.to_lowercase());
                    let mut details = vec![if device.scopes.len() <= 1 { "Read only" } else { "Chat and control" }.to_owned()];
                    if let Some(paired) = device.created_at.map(|at| paired_ago(at, now_ms)) {
                        details.push(paired);
                    }
                    let detail = if expired_device {
                        "Access expired. Pair it again.".to_owned()
                    } else {
                        details.join(" · ")
                    };
                    let mut name_row = row()
                        .gap(6.)
                        .items_center()
                        .min_w(0.)
                        .child(txt(display_name, LABEL, c.text).shrink().min_w(0.).truncate());
                    if is_mine {
                        name_row = name_row.child(badge_pill("This device", c.working_bg, c.working));
                    } else if older {
                        name_row = name_row.child(badge_pill("Older pairing", c.pill, c.secondary)
                            .help("This name was paired again later. Revoke this entry if the old pairing is no longer used."));
                    }
                    card = card.child(
                        row()
                            .key(format!("device-row-{}", device.device_id))
                            .w_full()
                            .gap(10.)
                            .items_center()
                            .child(device_glyph(display_name, c))
                            .child(
                                col()
                                    .grow(1.)
                                    .shrink()
                                    .min_w(0.)
                                    .gap(2.)
                                    .child(name_row)
                                    .child(txt(&detail, META, if expired_device { c.waiting } else { c.secondary })
                                        .w_full().wrap()),
                            )
                            .child(secondary_button(
                                format!("device-revoke-{}", device.device_id),
                                if is_mine { "Unpair" } else { "Revoke" },
                                confirming,
                                !can_manage_devices || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).device_confirm_revoke_id = Some(did_btn.clone());
                                },
                            ).label(if is_mine { "Unpair this device".to_owned() } else { format!("Revoke access for {display_name}") })),
                    );
                    if confirming {
                        let did_go = device.device_id.clone();
                        let title = if is_mine {
                            "Unpair this device?".to_owned()
                        } else {
                            format!("Revoke access for {display_name}?")
                        };
                        let detail = if is_mine {
                            format!("This device will lose access to {host_label}. You’ll need a new pairing link to reconnect.")
                        } else {
                            "This device won’t be able to connect with its current pairing. Its work on the host is kept.".into()
                        };
                        card = card.child(review_panel(
                            &format!("device-revoke-confirm-{}", device.device_id),
                            Review {
                                title: &title, detail: &detail,
                                confirm: if is_mine { "Unpair device" } else { "Revoke access" },
                                cancel: if is_mine { "Keep paired" } else { "Cancel" },
                                destructive: true, busy: busy || !can_manage_devices,
                            },
                            None,
                            c,
                            move |root: &mut S| write(root).device_confirm_revoke_id = None,
                            move |root: &mut S| write(root).confirm_revoke_device(did_go.clone()),
                        ));
                    }
                }
            }

            if !machines.invitations.is_empty() {
                card = card
                    .child(el().w_full().h(1.).fill(c.edge_soft))
                    .child(txt("Active device pairing codes", META, c.muted));
                for inv in &machines.invitations {
                    let code = inv.code.clone();
                    let expired = inv.expires_at.is_some_and(|exp| exp <= now_ms);
                    let row_label = inv
                        .label
                        .as_deref()
                        .filter(|l| !l.trim().is_empty())
                        .unwrap_or("Pending device");
                    let subtitle = if expired {
                        format!("{row_label} · Expired")
                    } else {
                        row_label.to_owned()
                    };
                    card = card.child(
                        row()
                            .w_full()
                            .gap(8.)
                            .items_center()
                            .child(txt(&subtitle, META, c.text).grow(1.))
                            .child(secondary_button(
                                format!("pairing-cancel-pending-{row_label}"),
                                "Cancel",
                                false,
                                !can_manage_devices || busy,
                                c,
                                move |root: &mut S| write(root).cancel_invitation(code.clone()),
                            )),
                    );
                }
            }

            body = body.child(settings_group(card, c, 10.));
        }

        // 2. Worker environments
        if let Some(envs) = &data.environments {
            let locked = !can_manage || busy || loading;
            let visible = |env: &&EnvironmentEntry| {
                env.kind != "local" && !env.historical && env.label != "Previous T3 work"
                    && (env.key == "primary" || envs.project_execution.as_deref() != Some("tot"))
            };
            let mut workers = envs.environments.iter().filter(visible).peekable();
            let mut heading = row().w_full().gap(10.).items_center().child(section_copy(
                "Worker environments",
                "Choose where new project work can run. Turning off a worker keeps its existing work.",
                c,
            ));
            if workers.clone().any(|e| e.key != "primary" && e.connected) {
                heading = heading.child(secondary_button(
                    "envs-discover".into(),
                    "Refresh projects",
                    false,
                    locked,
                    c,
                    move |root: &mut S| write(root).trigger_discover_environments(),
                ));
            }
            let mut env_section = col().w_full().gap(8.).child(heading);
            if envs.local.is_none() && workers.peek().is_none() {
                env_section = env_section.child(settings_group(
                    col().w_full().padding(12.).gap(3.)
                        .child(txt("No workers connected", LABEL, c.text))
                        .child(txt("Available workers will appear here when this host connects to them.", META, c.secondary)
                            .w_full().wrap()),
                    c, 10.,
                ));
            }
            if let Some(local) = &envs.local {
                let enabled = local.enabled;
                let entry = envs.environments.iter().find(|e| e.kind == "local");
                let host_name = if s.client.is_loopback() { "This computer" } else { "Host computer" };
                env_section = env_section.child(settings_group(
                    row()
                        .w_full()
                        .padding(12.)
                        .gap(10.)
                        .items_center()
                        .child(update_glyph(&crate::hugeicons::LAPTOP, c))
                        .child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .gap(3.)
                                .child(
                                    row()
                                        .gap(6.)
                                        .items_center()
                                        .flex_wrap()
                                        .child(txt(host_name, LABEL, c.text).shrink().min_w(0.).truncate())
                                        .child(worker_badge(enabled, local.connected, entry, c)),
                                )
                                .child(txt(
                                    entry.filter(|_| enabled).and_then(|e| e.unavailable.as_deref())
                                        .unwrap_or("Allow new project work to run on this host."),
                                    META,
                                    c.secondary,
                                ).w_full().wrap()),
                        )
                        .child(toggle_pill(
                            "env-local-toggle",
                            "Allow new work on this host",
                            enabled,
                            locked,
                            c,
                            move |root: &mut S| write(root).toggle_local_environment(!enabled),
                        )),
                    c,
                    10.,
                ));
            }

            for env in workers {
                let primary = env.key == "primary";
                let slot_toggle = env.key.clone();
                let slot_remove = env.key.clone();
                let enabled = env.enabled;
                let removable = !primary && env.work_count == 0;
                let confirming = removable && s.env_confirm_remove_key.as_deref() == Some(&env.key);
                let note = if primary {
                    Some("Primary worker managed by this host.")
                } else if !removable {
                    Some("Saved work uses this worker. Turn it off to stop new work.")
                } else {
                    None
                };
                let mut card = col()
                    .key(format!("env-row-{}", env.key))
                    .w_full()
                    .padding(12.)
                    .gap(8.)
                    .child(
                        row()
                            .w_full()
                            .gap(10.)
                            .items_center()
                            .child(device_glyph(&env.label, c))
                            .child(
                                col()
                                    .grow(1.)
                                    .shrink()
                                    .min_w(0.)
                                    .gap(3.)
                                    .child(
                                        row()
                                            .gap(6.)
                                            .items_center()
                                            .flex_wrap()
                                            .child(txt(&env.label, LABEL, c.text).min_w(0.).shrink().truncate().help(&env.label))
                                            .child(worker_badge(enabled, env.connected, Some(env), c)),
                                    )
                                    .children(env.endpoint.as_deref().map(|endpoint| {
                                        txt(endpoint, META, c.muted).w_full().truncate().help(endpoint)
                                    }))
                                    .children(env.unavailable.as_deref().filter(|_| enabled).map(|reason| {
                                        txt(reason, META, c.secondary).w_full().wrap()
                                    }))
                                    .children(note.map(|note| txt(note, META, c.secondary).w_full().wrap())),
                            )
                            .children((!primary).then(|| toggle_pill(
                                format!("env-enable-{}", env.key),
                                &format!("Allow new work on {}", env.label),
                                enabled,
                                locked,
                                c,
                                move |root: &mut S| {
                                    write(root).toggle_remote_environment(slot_toggle.clone(), !enabled);
                                },
                            )))
                            .children(removable.then(|| secondary_button(
                                format!("env-remove-{}", env.key),
                                "Remove",
                                confirming,
                                locked,
                                c,
                                move |root: &mut S| {
                                    write(root).env_confirm_remove_key = Some(slot_remove.clone());
                                },
                            ).label(format!("Remove {}", env.label)))),
                    );

                if confirming {
                    let slot_go = env.key.clone();
                    card = card.child(review_panel(
                        &format!("env-remove-confirm-{}", env.key),
                        Review {
                            title: &format!("Remove {}?", env.label),
                            detail: "This worker will no longer appear here or receive new work from this host.",
                            confirm: "Remove worker", cancel: "Keep worker",
                            destructive: true, busy: locked,
                        },
                        None,
                        c,
                        move |root: &mut S| write(root).env_confirm_remove_key = None,
                        move |root: &mut S| write(root).confirm_remove_environment(slot_go.clone()),
                    ));
                }
                env_section = env_section.child(settings_group(card, c, 10.));
            }

            body = body.child(env_section);
        }

        // 3. Linked Tot hosts
        if let Some(links) = &data.host_links {
            let mut links_card = col().w_full().padding(12.).gap(10.);
            if links.hosts.is_empty() {
                links_card = links_card.child(txt(
                    "No linked Tot hosts.",
                    META,
                    c.secondary,
                ).w_full().wrap());
            } else {
                for host in &links.hosts {
                    let hid = host.id.clone();
                    let confirming = s.host_link_confirm_remove_id.as_deref() == Some(hid.as_str());
                    let hid_btn = hid.clone();
                    let status = if !host.available {
                        system_status("Pair again", c.waiting_bg, c.waiting)
                    } else if host.control {
                        system_status("Control", c.pill, c.secondary)
                    } else {
                        system_status("Read only", c.pill, c.secondary)
                    };
                    links_card = links_card.child(
                        row()
                            .key(format!("host-link-row-{}", host.id))
                            .w_full()
                            .gap(10.)
                            .items_center()
                            .child(device_glyph(&host.label, c))
                            .child(
                                col()
                                    .grow(1.)
                                    .shrink()
                                    .min_w(0.)
                                    .gap(2.)
                                    .child(
                                        row()
                                            .gap(6.)
                                            .items_center()
                                            .flex_wrap()
                                            .child(txt(&host.label, LABEL, c.text).min_w(0.).shrink().truncate().help(&host.label))
                                            .child(status),
                                    )
                                    .child(txt(&host.endpoint, META, c.secondary)
                                        .w_full().truncate().help(&host.endpoint)),
                            )
                            .child(secondary_button(
                                format!("host-link-remove-{}", host.id),
                                "Remove",
                                confirming,
                                !can_manage || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).host_link_confirm_remove_id = Some(hid_btn.clone());
                                },
                            ).label(format!("Remove {}", host.label))),
                    );
                    if confirming {
                        let hid_go = host.id.clone();
                        links_card = links_card.child(review_panel(
                            &format!("host-link-remove-confirm-{}", host.id),
                            Review {
                                title: &format!("Unlink {}?", host.label),
                                detail: "This host will no longer appear here or receive updates from this workspace. The other Tot host will keep running.",
                                confirm: "Unlink host", cancel: "Keep linked",
                                destructive: true, busy: busy || !can_manage,
                            },
                            None,
                            c,
                            move |root: &mut S| write(root).host_link_confirm_remove_id = None,
                            move |root: &mut S| write(root).confirm_remove_host_link(hid_go.clone()),
                        ));
                    }
                }
            }

            if can_manage {
                let blocked = busy || loading || s.host_link_input.text.trim().is_empty();
                let linking = busy && s.settings_notice.as_deref() == Some("Linking Tot host…");
                links_card = links_card.child(well_box(
                    col().key("host-link-form").w_full().padding(12.).gap(8.)
                        .child(section_copy(
                            "Add a Tot host",
                            "Create a fresh pairing link on the other host. Paste it here to link that host to this workspace.",
                            c,
                        ))
                        .child(txt("Pairing link", LABEL, c.text))
                        .child(row().w_full().flex_wrap().gap(8.).items_center()
                            .child(input_field(
                                "host-link-input",
                                &s.host_link_input,
                                "Tot pairing link",
                                "Paste a pairing link",
                                c,
                                move |root: &mut S| &mut write(root).host_link_input,
                            ).min_w(144.).secure()
                                .on_submit(move |root: &mut S, _| {
                                    let state = write(root);
                                    if state.client.scopes().can_manage_limits
                                        && !state.mutation.is_pending()
                                        && !state.host_devices_load.is_pending()
                                        && !state.host_link_input.text.trim().is_empty()
                                    {
                                        state.submit_connect_host_link();
                                    }
                                }))
                            .child(primary_button(
                                "host-link-connect",
                                if linking { "Linking…" } else { "Link host" },
                                blocked,
                                c,
                                move |root: &mut S| write(root).submit_connect_host_link(),
                            ).press_on_return()))
                        .child(txt("The link is kept out of view because it grants access to the other host.", META, c.secondary)
                            .w_full().wrap()),
                    c, 8.,
                ));
            }

            body = body.child(
                col()
                    .w_full()
                    .gap(8.)
                    .child(section_copy(
                        "Linked Tot hosts",
                        "Connect another Tot host to see it here and manage its updates if it grants control.",
                        c,
                    ))
                    .child(settings_group(links_card, c, 10.)),
            );
        }
    } else if loading || busy {
        body = body.child(super::ui::permission_note("Reading the host, paired devices, and linked computers…", c));
    }

    body
}

#[allow(clippy::too_many_arguments)]
/// The icon well that leads each device card on the Updates page.
fn update_glyph(glyph: &'static rune::Icon, c: &ThemeColors) -> El {
    super::ui::field_box(
        row().size(36., 36.).items_center().justify_center().child(rune::icon(glyph, 18.).color(c.secondary)),
        c,
        9.,
    )
}

/// A device's icon, guessed from the name it paired with.
fn device_glyph(name: &str, c: &ThemeColors) -> El {
    let lower = name.to_lowercase();
    let glyph = if ["iphone", "ipad", "android", "phone", "pixel"].iter().any(|k| lower.contains(k)) {
        &crate::hugeicons::SMARTPHONE
    } else if ["browser", "chrome", "safari", "firefox", "web"].iter().any(|k| lower.contains(k)) {
        &crate::hugeicons::GLOBE
    } else {
        &crate::hugeicons::LAPTOP
    };
    super::ui::field_box(
        row().size(32., 32.).items_center().justify_center().child(rune::icon(glyph, 16.).color(c.secondary)),
        c,
        8.,
    )
}

fn paired_ago(at_ms: u64, now_ms: u64) -> String {
    let days = now_ms.saturating_sub(at_ms) / 86_400_000;
    match days {
        0 => "Paired today".into(),
        1 => "Paired yesterday".into(),
        2..=29 => format!("Paired {days} days ago"),
        30..=59 => "Paired a month ago".into(),
        60..=364 => format!("Paired {} months ago", days / 30),
        _ => "Paired over a year ago".into(),
    }
}

struct NetworkStatus<'a> {
    can_manage_host: bool,
    remote_ready: bool,
    host_label: &'a str,
    busy: bool,
}

fn host_network_card<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    host: &HostMachineInfo,
    NetworkStatus { can_manage_host, remote_ready, host_label, busy }: NetworkStatus<'_>,
) -> El {
    let mut card = col()
        .key("host-network-card")
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .gap(10.)
                .items_center()
                .child(device_glyph(&host.name, c))
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(
                            row()
                                .gap(6.)
                                .items_center()
                                .child(txt(&host.name, super::ui::LABEL_STRONG, c.text).min_w(0.).shrink().truncate().help(&host.name))
                                .children((!host.platform.is_empty()).then(|| badge_pill(&host.platform, c.pill, c.secondary))),
                        )
                        .child(txt(&host.endpoint, META, c.secondary)
                            .w_full().truncate().help(&host.endpoint)),
                )
                .child(if remote_ready {
                    system_status("Private HTTPS", c.working_bg, c.working)
                } else {
                    system_status("Private HTTPS off", c.pill, c.secondary)
                }),
        )
        .child(el().w_full().h(1.).fill(c.edge_soft));

    if !can_manage_host {
        let desc = if remote_ready {
            format!("On. Only Tot on {host_label} can change it.")
        } else {
            format!("Off. Turn it on from Tot on {host_label}.")
        };
        card = card.child(
            col()
                .w_full()
                .gap(2.)
                .child(txt("Tailscale HTTPS", LABEL, c.text))
                .child(txt(&desc, META, c.secondary).w_full().wrap()),
        );
        return settings_group(card, c, 10.);
    }

    let mode = s.effective_network_mode();
    let saved_mode = NetworkMode::from_wire(host.network.as_ref().and_then(|n| n.mode.as_deref()));
    let net: Option<&PrivateNetworkStatus> = match mode {
        NetworkMode::Embedded => host.builtin_network.as_ref().or(host.network.as_ref()),
        NetworkMode::System => {
            if mode == saved_mode {
                host.network.as_ref()
            } else {
                None
            }
        }
    };
    let net_enabled = net.is_some_and(|n| n.enabled);
    let net_available = match mode {
        NetworkMode::Embedded => net.is_some_and(|n| n.available),
        NetworkMode::System => {
            if mode == saved_mode {
                net.is_some_and(|n| n.available)
            } else {
                true
            }
        }
    };

    let description = match mode {
        NetworkMode::Embedded => {
            if let Some(err) = net.and_then(|n| n.error.as_deref()) {
                err.to_owned()
            } else if net.and_then(|n| n.state.as_deref()) == Some("ready") {
                format!(
                    "Connected at {}",
                    net.and_then(|n| n.address.as_deref())
                        .unwrap_or(&host.endpoint)
                )
            } else if net_enabled {
                "Connecting Tot to your tailnet…".to_owned()
            } else {
                "A private address for Tot."
                    .to_owned()
            }
        }
        NetworkMode::System => {
            if net_enabled {
                if let Some(addr) = net
                    .and_then(|n| n.address.as_deref())
                    .filter(|a| *a != host.endpoint)
                {
                    format!("On at {addr}")
                } else {
                    "On. Your other Tailscale devices can reach this host.".to_owned()
                }
            } else if host.network_managed {
                "Set up outside Tot by this host’s own Tailscale configuration.".to_owned()
            } else if !net_available {
                net.and_then(|n| n.error.clone()).unwrap_or_else(|| {
                    "Install Tailscale and sign in on this host to pair devices.".into()
                })
            } else {
                "Private HTTPS for your Tailscale devices."
                    .to_owned()
            }
        }
    };

    card = card.child(
        row()
            .w_full()
            .gap(10.)
            .items_center()
            .child(
                col()
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .gap(2.)
                    .child(txt("Private connection", LABEL, c.text)
                        .help("Reach this Tot host from other devices on your Tailscale network."))
                    .child(txt(&description, META, c.secondary).w_full().wrap()),
            )
            .child(if host.network_managed {
                badge_pill("Managed by host", c.pill, c.secondary)
                    .help("This host sets TOT_PUBLIC_ORIGIN, so its Tailscale listener is configured outside Tot.")
            } else {
                toggle_pill(
                    "network-tailscale-toggle",
                    "Enable Tailscale HTTPS",
                    net_enabled,
                    busy || (!net_available && !net_enabled),
                    c,
                    move |root: &mut S| write(root).toggle_private_network(!net_enabled),
                )
            }),
    );

    if !host.network_managed {
        let host_net_enabled = host.network.as_ref().is_some_and(|n| n.enabled);
        card = card.child(
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(secondary_button(
                    "network-options-toggle".into(),
                    if s.network_options_open {
                        "Hide connection options"
                    } else {
                        "Connection options"
                    },
                    s.network_options_open,
                    false,
                    c,
                    move |root: &mut S| {
                        let st = write(root);
                        st.network_options_open = !st.network_options_open;
                    },
                )),
        );

        if s.network_options_open {
            let mut opts = col()
                .key("network-options-panel")
                .w_full()
                .padding(10.)
                .gap(8.)
                .child(
                    row()
                        .w_full()
                        .flex_wrap()
                        .gap(6.)
                        .items_center()
                        .child(secondary_button(
                            "network-mode-embedded".into(),
                            "Built into Tot",
                            mode == NetworkMode::Embedded,
                            busy || host_net_enabled,
                            c,
                            move |root: &mut S| write(root).set_network_mode(NetworkMode::Embedded),
                        ))
                        .child(secondary_button(
                            "network-mode-system".into(),
                            "Computer’s Tailscale",
                            mode == NetworkMode::System,
                            busy || host_net_enabled,
                            c,
                            move |root: &mut S| write(root).set_network_mode(NetworkMode::System),
                        )),
                );

            match mode {
                NetworkMode::Embedded => {
                    opts = opts
                        .child(
                            col()
                                .w_full()
                                .gap(4.)
                                .child(txt("Tot device name", META, c.secondary))
                                .child(input_field(
                                    "network-hostname-input",
                                    &s.network_hostname_edit,
                                    "Tot device name",
                                    "tot",
                                    c,
                                    move |root: &mut S| {
                                        let st = write(root);
                                        st.network_hostname_dirty = true;
                                        &mut st.network_hostname_edit
                                    },
                                )),
                        )
                        .child(
                            txt(
                                "Changing it requires pairing devices again.",
                                META,
                                c.muted,
                            )
                            .w_full()
                            .wrap(),
                        );
                }
                NetworkMode::System => {
                    if net_available && !net_enabled {
                        opts = opts.child(
                            col()
                                .w_full()
                                .gap(5.)
                                .child(txt("HTTPS port", LABEL, c.text))
                                .child(input_field(
                                    "network-port-input",
                                    &s.network_port_edit,
                                    "HTTPS port",
                                    "8443",
                                    c,
                                    move |root: &mut S| {
                                        let st = write(root);
                                        st.network_port_dirty = true;
                                        &mut st.network_port_edit
                                    },
                                ))
                                .child(txt(
                                    "Use an available HTTPS port for this Tot host.",
                                    META,
                                    c.secondary,
                                ).w_full().wrap()),
                        );
                    }
                }
            }

            card = card.child(well_box(opts, c, 8.));
        }

        if mode == NetworkMode::Embedded {
            if let Some(auth_url) = net.and_then(|n| n.auth_url.as_deref()) {
                card = card.child(external_url_button(
                    "network-tailscale-signin".into(),
                    "Sign in to Tailscale",
                    auth_url,
                    c,
                    move |root: &mut S, res| write(root).record_settings_url_open(res),
                ));
            }
            if net.and_then(|n| n.state.as_deref()) == Some("needs_https") {
                card = card.child(external_url_button(
                    "network-tailscale-dns".into(),
                    "Open Tailscale DNS settings",
                    "https://login.tailscale.com/admin/dns",
                    c,
                    move |root: &mut S, res| write(root).record_settings_url_open(res),
                ));
            }
            if net.and_then(|n| n.state.as_deref()) == Some("needs_approval") {
                card = card.child(external_url_button(
                    "network-tailscale-approve".into(),
                    "Approve Tot in Tailscale",
                    "https://login.tailscale.com/admin/machines",
                    c,
                    move |root: &mut S, res| write(root).record_settings_url_open(res),
                ));
            }
        }
    }

    settings_group(card, c, 10.)
}

fn own_device_pairing_panel<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    remote_ready: bool,
    now_ms: u64,
    busy: bool,
) -> El {
    if !remote_ready {
        return well_box(
            col()
                .key("pairing-needs-tailscale")
                .w_full()
                .padding(10.)
                .gap(4.)
                .child(txt("Turn on Tailscale HTTPS first", super::ui::LABEL_STRONG, c.text).w_full().wrap())
                .child(
                    txt(
                        "Enable the private connection on the host above, then return here to create a pairing code.",
                        META,
                        c.secondary,
                    )
                    .w_full()
                    .wrap(),
                ),
            c,
            8.,
        );
    }

    let mut panel = col()
        .key("pairing-form-panel")
        .w_full()
        .padding(14.)
        .gap(12.)
        .child(section_copy(
            "Pair another device",
            "Create a one-time code. On your other device, scan it or open the pairing link in Tot.",
            c,
        ))
        .child(
            row()
                .w_full()
                .flex_wrap()
                .gap(10.)
                .items_start()
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(148.)
                        .gap(4.)
                        .child(txt("Device name", LABEL, c.text))
                        .child(input_field(
                            "pairing-label-input",
                            &s.pairing_label,
                            "Device name",
                            "My Mac or iPhone",
                            c,
                            move |root: &mut S| &mut write(root).pairing_label,
                        )),
                )
                .child(
                    col()
                        .gap(4.)
                        .child(txt("Access", LABEL, c.text))
                        .child(
                            row()
                                .flex_wrap()
                                .gap(6.)
                                .items_center()
                                .child(secondary_button(
                                    "pairing-access-control".into(),
                                    "Chat and control",
                                    s.pairing_access == PairingAccessLevel::Control,
                                    busy,
                                    c,
                                    move |root: &mut S| {
                                        write(root).set_pairing_access(PairingAccessLevel::Control);
                                    },
                                ).press_on_return().checked(s.pairing_access == PairingAccessLevel::Control))
                                .child(secondary_button(
                                    "pairing-access-read".into(),
                                    "Read only",
                                    s.pairing_access == PairingAccessLevel::Read,
                                    busy,
                                    c,
                                    move |root: &mut S| {
                                        write(root).set_pairing_access(PairingAccessLevel::Read);
                                    },
                                ).press_on_return().checked(s.pairing_access == PairingAccessLevel::Read)),
                        ),
                ),
        )
        .child(txt(
            if s.pairing_access == PairingAccessLevel::Read {
                "Read only allows viewing. It can’t send messages or manage this host."
            } else {
                "Chat and control allows sending messages and managing this host."
            }, META, c.secondary,
        ).w_full().wrap())
        .child(
            row()
                .w_full()
                .child(secondary_button(
                    "pairing-client-origin-toggle".into(),
                    if s.pairing_client_origin_open {
                        "Hide advanced options"
                    } else {
                        "Advanced options"
                    },
                    s.pairing_client_origin_open,
                    false,
                    c,
                    move |root: &mut S| {
                        let st = write(root);
                        st.pairing_client_origin_open = !st.pairing_client_origin_open;
                    },
                ).expanded(s.pairing_client_origin_open).press_on_return()),
        );

    if s.pairing_client_origin_open {
        panel = panel.child(
            col()
                .w_full()
                .gap(4.)
                .child(txt("Client website address", META, c.secondary))
                .child(input_field(
                    "pairing-client-origin-input",
                    &s.pairing_client_origin,
                    "Client website address",
                    "https://your-tot-client.example",
                    c,
                    move |root: &mut S| &mut write(root).pairing_client_origin,
                ))
                .child(
                    txt(
                        "Only set this if you use a separate client website. Leave it blank for the Tot app.",
                        META,
                        c.secondary,
                    )
                    .w_full()
                    .wrap(),
                ),
        );
    }

    let label_length = s.pairing_label.text.trim().chars().count();
    let can_create = !busy && (1..=64).contains(&label_length);
    let creating = busy && s.settings_notice.as_deref() == Some("Creating pairing code…");
    if label_length > 64 {
        panel = panel.child(banner("Use no more than 64 characters for the device name.", true, c));
    }

    if let Some(active) = &s.active_pairing {
        let expired = active.is_expired(now_ms);
        let mut details = col().grow(1.).shrink().min_w(168.).gap(8.).child(txt(
            if expired {
                "This pairing code expired"
            } else {
                "Pairing code ready"
            },
            super::ui::LABEL_STRONG,
            c.text,
        ).w_full().wrap().role("status"));

        if !expired {
            details = details.child(txt(
                &format!("Code for {}. Name or access changes apply only after you replace it.", active.payload.label),
                META, c.secondary,
            ).w_full().wrap_anywhere());
            let link_to_copy = active.link.clone();
            let ttl_secs = active
                .payload
                .expires_at
                .saturating_sub(now_ms)
                .div_ceil(1000)
                .clamp(30, 600);
            let copy_btn = super::ui::neutral_focus(row(), c)
                .key("pairing-copy-link")
                .h(28.)
                .px(10.)
                .items_center()
                .justify_center()
                .radius(7.)
                .continuous_corners()
                .fill(c.card)
                .hover_fill(c.hover)
                .border_gradient(1., c.edge_soft, c.edge)
                .role("button")
                .label(if s.pairing_copied {
                    "Copied"
                } else {
                    "Copy link"
                })
                .focusable(true).press_on_return()
                .cursor(Cursor::Pointer)
                .child(txt(
                    if s.pairing_copied {
                        "Copied"
                    } else {
                        "Copy link"
                    },
                    META,
                    c.text,
                ))
                .on_press_tx(move |root: &mut S, tx| {
                    tx.copy_secret(link_to_copy.clone(), Duration::from_secs(ttl_secs));
                    write(root).mark_pairing_copied();
                });

            details = details.child(
                row()
                    .key("pairing-link-row")
                    .w_full()
                    .flex_wrap()
                    .gap(8.)
                    .items_center()
                    .child(
                        txt("Single-use pairing link", META, c.secondary)
                            .grow(1.)
                            .shrink()
                            .min_w(0.)
                            .wrap(),
                    )
                    .child(copy_btn),
            );
        }

        let rem_min = active.remaining_minutes(now_ms);
        details = details
            .child(
                txt(
                    &if expired {
                        "Create a new one to pair a device.".to_owned()
                    } else {
                        format!(
                            "Scan the code or paste the link into Tot on your other device. This code expires in {rem_min} min."
                        )
                    },
                    META,
                    c.muted,
                )
                .w_full()
                .wrap(),
            )
            .child(
                row()
                    .gap(8.)
                    .items_center()
                    .child(primary_button(
                        "pairing-new-code",
                        if creating { "Creating…" } else if expired { "New code" } else { "Replace code" },
                        !can_create,
                        c,
                        move |root: &mut S| write(root).create_or_replace_pairing_code(),
                    ).press_on_return())
                    .child(secondary_button(
                        "pairing-cancel-active".into(),
                        if expired { "Dismiss" } else { "Cancel code" },
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).cancel_active_pairing(),
                    ).press_on_return()),
            );

        let mut body_row = row().key("pairing-active-display").w_full().gap(12.).flex_wrap();
        if !expired
            && let Some(pixels) = &active.qr_pixels
        {
            body_row = body_row.child(
                el().key("pairing-qr-image")
                    .role("img")
                    .label("Pairing QR code. Scan it with your other device's camera.")
                    .size(164., 164.)
                    .radius(8.)
                    .continuous_corners()
                    .pixels_fit(pixels, SurfaceFit::Fit),
            );
        }
        body_row = body_row.child(details);
        panel = panel.child(settings_group(body_row.padding(12.), c, 8.));
    } else {
        panel = panel.child(
            row().w_full().child(primary_button(
                "pairing-create-code",
                if creating { "Creating…" } else { "Create pairing code" },
                !can_create,
                c,
                move |root: &mut S| write(root).create_or_replace_pairing_code(),
            ).press_on_return()),
        );
    }

    well_box(panel, c, 8.)
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------

fn desktop_update_channel_row<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    use super::snapshot_updates::UpdateChannel;
    let configured = super::snapshot_updates::configured();
    let blocked = s.update_controls_locked();
    let mut picker = super::ui::segment_track("desktop-update-channel", c).label("Update channel");
    for (channel, key, label) in [
        (UpdateChannel::Stable, "updates-channel-stable", "Stable"),
        (UpdateChannel::Latest, "updates-channel-latest", "Latest"),
    ] {
        picker = picker.child(super::ui::segment(
            key.into(), label, s.desktop_update_channel == channel,
            blocked || (channel == UpdateChannel::Latest && !configured), c,
            move |root: &mut S| write(root).change_desktop_update_channel(channel),
        ));
    }
    let note = match s.desktop_update_channel {
        UpdateChannel::Stable if super::snapshot_updates::running_snapshot() =>
            "Still running Latest. Download Stable and confirm to switch.",
        _ if !configured => "Published releases. Latest isn’t available in this build.",
        UpdateChannel::Stable => "Published releases for this desktop. Linked hosts keep their own channels.",
        UpdateChannel::Latest => "Get changes sooner on this desktop. Linked hosts keep their own channels.",
    };
    super::ui::preference_row("Update channel", note, picker, false, c).key("desktop-update-channel-row")
}

pub(super) fn host_update_decision<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    if !s.scopes().can_manage_limits {
        return None;
    }
    let host = s.updates_data.as_ref()?.host_update.as_ref()?;
    if !matches!(host.request.as_ref()?.phase.as_str(), "installing" | "error") {
        return None;
    }
    let decision = host.blocking_decision.clone()?;
    let kind = match decision.kind.as_str() {
        "question" | "user_input" => "Pending question",
        "command" | "file_change" | "approval" | "permission" => "Pending approval",
        _ => "Pending provider decision",
    };
    Some(col().w_full().gap(5.)
        .child(txt(kind, LABEL, c.waiting).w_full().wrap())
        .child(txt(&format!("{} · {}", decision.project_title, decision.thread_title), META, c.secondary)
            .w_full().wrap())
        .child(row().child(secondary_button(
            "host-update-review-decision".into(), "Review decision", false, false, c,
            move |root: &mut S| write(root).review_update_decision = Some(decision.clone()),
        ))))
}

pub(super) fn desktop_update_status(s: &DesktopSurfacesState, c: &ThemeColors) -> El {
    desktop_update_status_for(s, true, c)
}

pub(super) fn desktop_update_status_for(s: &DesktopSurfacesState, include_version: bool, c: &ThemeColors) -> El {
    use super::self_update::{ClientUpdateOffer, ClientUpdatePhase, DownloadStage};

    let detail_for = |offer: &ClientUpdateOffer, detail: &str| {
        if include_version {
            format!("Tot v{}. {detail}", offer.display_version())
        } else {
            detail.to_owned()
        }
    };
    let notice = s.client_update_last_notice.as_deref();
    let (title, detail, tone, progress) = match &s.client_update_phase {
        ClientUpdatePhase::Idle => match notice {
            Some(notice) => ("Desktop update complete", notice.to_owned(), c.working, None),
            None => (
                "Check for a new version",
                "Look for a new desktop version on the selected update channel.".into(),
                c.secondary,
                None,
            ),
        },
        ClientUpdatePhase::Current { .. } => ("Up to date", String::new(), c.working, None),
        ClientUpdatePhase::Available { offer, .. } => (
            "Update available",
            detail_for(offer, s.client_update_env.manual_reason.as_deref()
                .unwrap_or("Download the update before installing.")),
            c.secondary,
            None,
        ),
        ClientUpdatePhase::Downloading { offer, progress, stage } => (
            match stage {
                DownloadStage::Authorizing => "Preparing download",
                DownloadStage::Downloading => "Downloading update",
                DownloadStage::Verifying => "Verifying update",
                DownloadStage::Unpacking => "Unpacking update",
                DownloadStage::Preparing => "Preparing to install",
                DownloadStage::WaitingForProviderSession => "Waiting for active work",
            },
            if *stage == DownloadStage::WaitingForProviderSession {
                super::self_update::WAITING_FOR_PROVIDER_SESSION.into()
            } else {
                detail_for(offer, "Keep Tot open until the download is ready.")
            },
            c.secondary,
            Some(*progress),
        ),
        ClientUpdatePhase::Ready { .. } => (
            "Ready to install",
            String::new(),
            c.working,
            None,
        ),
        ClientUpdatePhase::Installing { .. } if s.installing_offer.as_ref().is_some_and(|offer| {
            s.updates_data.as_ref().and_then(|data| data.host_update.as_ref())
                .and_then(|host| host.request.as_ref())
                .is_some_and(|request| request.version == offer.version && request.phase == "installing"
                    && request.detail.as_deref() == Some(super::self_update::WAITING_FOR_PROVIDER_SESSION))
        }) => (
            "Update waiting for active work",
            super::self_update::WAITING_FOR_PROVIDER_SESSION.into(),
            c.secondary,
            None,
        ),
        ClientUpdatePhase::Installing { version } => (
            "Installing and reopening Tot",
            if include_version {
                let version = s.installing_offer.as_ref().map_or_else(|| version.clone(), |offer| offer.display_version());
                format!("Applying v{version}. This window will close and Tot will reopen.")
            } else {
                "This window will close and Tot will reopen.".into()
            },
            c.secondary,
            None,
        ),
        ClientUpdatePhase::Error { message, .. } if super::fleet::disconnected(message) => (
            "Host connection",
            s.reconnect_message().to_owned(),
            c.paused,
            None,
        ),
        ClientUpdatePhase::Error { context, message, retained_offer, .. } => (
            if retained_offer.as_ref().is_some_and(|offer| offer.returning_to_stable) {
                "Could not switch to Stable"
            } else {
                context.prefix()
            },
            message.clone(),
            c.error,
            None,
        ),
    };
    let is_error = tone == c.error;
    col().key("client-updates-status").w_full().gap(6.).min_w(0.)
        .instant_changes()
        .child(row().w_full().gap(8.).items_start()
            .child(col().grow(1.).min_w(0.).gap(2.)
                .child(row().w_full().gap(7.).items_center()
                    .child(el().size(7., 7.).radius(4.).fill(tone).a11y_hidden())
                    .child(txt(title, super::ui::LABEL_STRONG, if is_error { c.error } else { c.text }).grow(1.).min_w(0.).wrap()
                    .role(if is_error { "alert" } else { "status" })
                    .label(if is_error { format!("{title}. {detail}") } else { title.to_owned() })))
                .children((!detail.is_empty()).then(|| txt(&detail, META, c.secondary).w_full().wrap_anywhere())))
            .children(progress.map(|pct| {
                txt(&format!("{}%", pct.min(100)), META, c.text).w(42.).align(rune::Align::End)
            })))
        .children(progress.map(|percent| {
            super::fleet::update_progress("client-updates-progress-track", percent, c).animated_changes()
        }))
}

fn client_self_update_section<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    include_notes: bool,
) -> El {
    use super::self_update::{ClientUpdatePhase, ErrorContext};

    let env = &s.client_update_env;
    let phase = &s.client_update_phase;
    let can_read = s.client.scopes().can_read;
    let checking = s.update_check_pending();
    let checking_download = s.client_download_after_check.is_some();
    let offer = s.desktop_offer_for_notes();
    let version = match phase {
        ClientUpdatePhase::Installing { version } => s.installing_offer.as_ref()
            .map_or_else(|| version.clone(), |offer| offer.display_version()),
        _ => offer.map_or_else(
            || env.installed_build_label().trim_start_matches('v').to_owned(),
            |offer| offer.display_version(),
        ),
    };
    let local_only = offer.is_some_and(|o| o.snapshot.is_some()) && !s.update_plan().hosts.is_empty();
    let action = match phase {
        ClientUpdatePhase::Available { offer, .. } if !s.fleet_busy() && s.fleet.confirm.is_none() => {
            if env.manual_reason.is_some() {
                (!offer.release_url.is_empty()).then(|| external_url_button(
                    "client-updates-open-release".into(),
                    "Open release",
                    &offer.release_url,
                    c,
                    move |root: &mut S, res| write(root).record_settings_url_open(res),
                ))
            } else {
                Some(primary_button(
                    "client-updates-download",
                    if checking_download { "Checking release…" }
                    else if offer.returning_to_stable { "Download Stable" }
                    else if local_only { "Download here only" } else { "Download update" },
                    !can_read || checking,
                    c,
                    move |root: &mut S| write(root).request_client_update_download(),
                ).min_w(164.))
            }
        }
        ClientUpdatePhase::Ready { offer, .. } if !s.client_update_confirm_install && s.fleet.confirm.is_none() && !s.fleet_busy() => {
            let disabled = checking || !s.local_update_action_allowed(offer)
                || s.update_controls_locked() || s.mutation.is_pending();
            let reviewed = offer.clone();
            Some(primary_button("client-updates-install",
                if reviewed.returning_to_stable { "Review Stable switch" } else if local_only { "Install here only" } else { "Install & relaunch" },
                disabled, c,
                move |root: &mut S| { write(root).request_client_update_install(&reviewed); }))
        }
        ClientUpdatePhase::Error {
            context: ErrorContext::Download,
            retained_offer: Some(_),
            ..
        } if env.manual_reason.is_none() => {
            Some(primary_button(
                "client-updates-retry-download",
                if checking_download { "Checking release…" } else { "Retry download" },
                !can_read || checking,
                c,
                move |root: &mut S| write(root).request_client_update_download(),
            ).min_w(164.))
        }
        ClientUpdatePhase::Error {
            context: ErrorContext::Install,
            retained_offer: Some(offer),
            retained_staged: Some(_),
            ..
        } if !s.client_update_confirm_install && s.fleet.confirm.is_none() && !s.fleet_busy() => {
            let disabled = checking || !s.local_update_action_allowed(offer)
                || s.update_controls_locked() || s.mutation.is_pending();
            let reviewed = offer.clone();
            Some(primary_button(
                "client-updates-retry-install",
                if reviewed.returning_to_stable { "Review Stable switch" } else { "Retry install & relaunch" },
                disabled, c,
                move |root: &mut S| { write(root).request_client_update_install(&reviewed); },
            ))
        }
        _ => None,
    };

    let installed = env.installed_build_label();
    let has_target = offer.is_some() || matches!(phase, ClientUpdatePhase::Installing { .. });
    let version_line = row().w_full().min_w(0.).items_center().flex_wrap().gap(6.)
        .child(txt("Version", LABEL, c.text).role("heading").level(3))
        .child(txt(&installed, LABEL.mono(), c.text).key("client-updates-installed-version")
            .min_w(0.).shrink().wrap_anywhere())
        .children(has_target.then(|| txt("→", META, c.secondary).a11y_hidden()))
        .children(has_target.then(|| txt(&format!("v{version}"), LABEL.mono(), c.action)
            .key("client-updates-target-version").min_w(0.).shrink().wrap_anywhere()));
    let check = action.is_none().then(|| settings_updates_actions(s, write, c));
    let mut card = col().key("client-updates-card").w_full()
        .child(row().w_full().flex_wrap().justify_end().items_center().gap(10.).padding(12.).instant_changes()
            .child(col().grow(1.).min_w(160.).gap(4.)
                .child(version_line)
                .child(desktop_update_status_for(s, false, c)))
            .children(check))
        .child(desktop_update_channel_row(s, write, c).padding(12.)
            .border_sides([1., 0., 0., 0.], super::ui::hairline(c)));

    let confirm_offer = match phase {
        ClientUpdatePhase::Ready { offer, .. } => Some(offer),
        ClientUpdatePhase::Error {
            context: ErrorContext::Install,
            retained_offer: Some(offer),
            retained_staged: Some(_),
            ..
        } => Some(offer),
        _ => None,
    };
    let confirmation = if s.client_update_confirm_install
        && let Some(offer) = confirm_offer.filter(|offer| offer.returning_to_stable)
    {
        let prompt = if s.coordinates_local_host() {
            format!("Install Stable {} and restart Tot and its host on this computer?", offer.version)
        } else {
            format!("Install Stable {} and reopen this desktop? Its connected host will not change.", offer.version)
        };
        Some(review_panel(
            "client-updates-install-confirm",
            Review {
                title: "Switch to Stable?",
                detail: &prompt,
                confirm: "Install & relaunch", cancel: "Cancel",
                destructive: false, busy: checking || s.fleet_busy(),
            },
            None,
            c,
            move |root: &mut S| write(root).client_update_confirm_install = false,
            move |root: &mut S| write(root).confirm_client_update_install(),
        ))
    } else { None };

    if s.coordinates_local_host()
        && matches!(phase, ClientUpdatePhase::Error { retained_offer: Some(offer), .. }
            if offer.returning_to_stable)
    {
        card = card.child(row().child(external_url_button(
            "client-stable-recovery".into(),
            "Recovery steps",
            "https://github.com/hapwi/tot/blob/main/docs/desktop-update-channels.md#recover-a-host-that-cannot-switch",
            c,
            move |root: &mut S, res| write(root).record_settings_url_open(res),
        )));
    }

    card = card.children(confirmation.map(|review| review.padding(12.)));
    col().w_full().gap(8.)
        .child(row().w_full().min_h(super::ui::BUTTON_H).items_center().justify_between().gap(8.)
            .child(txt("App", SETTINGS_HEADING, c.text).px(3.).role("heading").level(2))
            .children(action))
        .child(settings_group(card, c, 10.))
        .children(include_notes.then(|| offer.and_then(|offer| desktop_notes_inset(s, offer, write, c))).flatten())
}

fn update_versions(key: &str, installed: &str, target: Option<&str>, c: &ThemeColors) -> El {
    row().min_w(0.).flex_wrap().gap(6.).items_center()
        .role("group").label(target.map_or_else(
            || format!("Installed {installed}"),
            |target| format!("Installed {installed}, update {target}"),
        ))
        .child(txt(installed, META.mono(), c.secondary).key(key).min_w(0.).shrink().wrap_anywhere())
        .children(target.map(|target| {
            row().min_w(0.).shrink().gap(6.).items_center()
                .child(txt("→", META, c.secondary).a11y_hidden())
                .child(txt(target, LABEL.mono(), c.action).min_w(0.).shrink().wrap_anywhere())
        }))
}

// Older release notes have no Markdown lead. Prefer a short heading, then
// a subject with a clear boundary. Leave ambiguous prose alone.
fn note_lead(item: &str) -> Option<usize> {
    if let Some((lead, _)) = item.split_once(". ").or_else(|| item.split_once(": "))
        && lead.split_whitespace().count() <= 6 && lead.chars().any(char::is_alphabetic)
    {
        return Some(lead.len() + 1);
    }
    let mut start = 0;
    for word in item.split(' ').take(7) {
        if start > 0 && matches!(word, "now" | "can" | "will" | "is" | "are" | "has" | "have"
            | "show" | "shows" | "appear" | "appears" | "keep" | "keeps" | "use" | "uses"
            | "fit" | "fits" | "open" | "opens" | "tuck" | "tucks") {
            return Some(start - 1);
        }
        if let Some(lead) = word.strip_suffix(',') {
            return Some(start + lead.len());
        }
        start += word.len() + 1;
    }
    None
}

enum NotesLayout {
    Inset(f32),
    Sidebar { displayed_version: Option<String> },
}

fn update_notes_panel<S: 'static>(
    key: String,
    history: Option<&super::update_notes::UpdateHistory>,
    pending: bool,
    retry: impl Fn(&mut S) + 'static,
    layout: NotesLayout,
    c: &ThemeColors,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
) -> El {
    let sidebar = matches!(layout, NotesLayout::Sidebar { .. });
    let (height, padding, displayed_version) = match layout {
        NotesLayout::Inset(height) => (height, 12., None),
        NotesLayout::Sidebar { displayed_version } => (448., 0., displayed_version),
    };
    let mut content = col().w_full().gap(12.).padding(padding);
    if let Some(history) = history {
        if let Some(notice) = &history.notice {
            content = content.child(txt(notice, META, c.secondary).w_full().wrap().role("status").label(notice));
        } else if history.sections.is_empty() {
            content = content.child(txt("No release notes were published for this build.", META, c.secondary).w_full().wrap().role("status"));
        }
        for (index, section) in history.sections.iter().enumerate() {
            let mut release = col().w_full().gap(8.)
                .children((index > 0).then(|| el().w_full().h(1.).fill(super::ui::hairline(c))));
            if index > 0 || displayed_version.as_deref() != Some(section.title.trim_start_matches('v')) {
                release = release.child(col().w_full().gap(3.)
                    .child(txt(&section.title, super::ui::LABEL_STRONG, c.text).w_full().wrap_anywhere().role("heading").level(3))
                    .children(section.date_label.as_deref().map(|date| txt(date, META, c.secondary).w_full().wrap())));
            }
            if let Some(notes) = &section.notes {
                let mut list = col().w_full().gap(if sidebar { 6. } else { 7. }).role("list").label(&section.title);
                let font = if sidebar { META.lh(20.) } else { BODY };
                for (index, item) in notes.items.iter().enumerate() {
                    let mut line = txt(item, font, if sidebar { c.text.mix(c.secondary, 0.2) } else { c.text });
                    let authored = notes.bold_prefixes.get(index).copied().filter(|&end| end > 0);
                    if sidebar && let Some(end) = authored.or_else(|| note_lead(item)) {
                        line = line.spans(vec![rune::Span::new(0, end).weight(600.).color(c.text)]);
                    }
                    list = list.child(row().w_full().gap(6.).items_start().role("listitem").label(item)
                        .child(txt("•", font, c.secondary).w(10.).a11y_hidden())
                        .child(line.grow(1.).min_w(0.).wrap_anywhere()));
                }
                release = release.child(list);
                if notes.more != 0 {
                    release = release.child(txt(&format!("{} more notes not shown.", notes.more), META, c.secondary).w_full().wrap());
                }
            } else {
                let empty = if section.full_notes_url.is_some() {
                    "No bullet notes to display. Read the full release notes."
                } else {
                    "No notes were published for this build."
                };
                release = release.child(txt(empty, META, c.secondary).w_full().wrap());
            }
            if section.shortened || section.notes.as_ref().is_some_and(|notes| notes.shortened) {
                release = release.child(txt("Long notes were shortened.", META, c.secondary).w_full().wrap());
            }
            if let Some(url) = &section.full_notes_url {
                let label = if section.shortened || section.notes.as_ref().is_none_or(|notes| notes.shortened || notes.more > 0) {
                    "Read full notes"
                } else {
                    "View release"
                };
                release = release.child(row().child(super::ui::external_url_control(
                    format!("{key}-full-{index}"), label, url, c, sidebar,
                    move |root: &mut S, res| write(root).record_settings_url_open(res),
                )));
            }
            content = content.child(release);
        }
    } else if pending {
        content = content.child(txt("Loading notes…", META, c.secondary).role("status").label("Loading notes"));
    } else {
        content = content.child(row().w_full().gap(8.).items_center()
            .child(txt("Notes didn’t load.", META, c.secondary).grow(1.).min_w(0.).wrap().role("status"))
            .child(secondary_button(format!("{key}-retry"), "Try again", false, false, c, retry)));
    }
    col().key(key.clone()).max_h(height).w_full().scroll(rune::ScrollSpec::default())
        .on_key(move |_: &mut S, event, tx| {
            match event.key {
                rune::Key::PageUp => tx.scroll_page(key.clone(), -1),
                rune::Key::PageDown => tx.scroll_page(key.clone(), 1),
                rune::Key::Home => tx.scroll_to_y(key.clone(), 0.),
                rune::Key::End => tx.scroll_to_bottom_instant(key.clone()),
                _ => return false,
            }
            true
        })
        .role("region").label("What’s new").focusable(true)
        .focus_ring(1.5, 1., c.secondary).radius(8.)
        .child(content)
}

fn earlier_desktop_notes<S: 'static>(
    key: &str,
    s: &DesktopSurfacesState,
    history: Option<&super::update_notes::UpdateHistory>,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    history?.continuation.as_ref()?;
    let loading = s.latest_notes_load.is_pending();
    Some(secondary_button(format!("{key}-earlier"),
        if loading { "Loading earlier notes…" } else { "Load earlier notes" },
        false, loading, c, move |root: &mut S| write(root).load_earlier_latest_notes()))
}

pub(super) fn show_update_notes(history: &super::update_notes::UpdateHistory) -> bool {
    history.notice.is_some() || history.continuation.is_some()
        || history.sections.iter().any(|section| section.notes.is_some() || section.full_notes_url.is_some())
}

fn desktop_notes_inset<S: 'static>(
    s: &DesktopSurfacesState,
    offer: &super::self_update::ClientUpdateOffer,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    let history = s.offer_history(offer);
    if offer.snapshot.is_none() && !history.is_some_and(show_update_notes) { return None; }
    let key = "client-updates-notes";
    let pending = s.latest_notes_load.is_pending();
    let footer = earlier_desktop_notes(key, s, history, write, c)
        .or_else(|| retry_latest_notes(key, offer, history, pending, write, c));
    let notes = if history.is_none() && !pending {
        txt("Release notes aren’t available yet.", META, c.secondary).w_full().wrap().role("status")
    } else {
        update_notes_panel::<S>(format!("{key}-scroll"), history, pending, |_: &mut S| {}, NotesLayout::Inset(224.), c, write)
            .scroll_edge_fade(12.)
    };
    Some(col().key(key).w_full().gap(7.)
        .child(txt("What’s new", super::ui::SECTION_TITLE, c.text).w_full().wrap().role("heading").level(3))
        .child(notes)
        .children(footer.map(|button| row().child(button))))
}

fn retry_latest_notes<S: 'static>(
    key: &str,
    offer: &super::self_update::ClientUpdateOffer,
    history: Option<&super::update_notes::UpdateHistory>,
    pending: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    let missing = offer.snapshot.is_some()
        && !pending
        && history.is_none_or(|history| history.sections.is_empty() && history.notice.is_some());
    missing.then(|| secondary_button(format!("{key}-try-again"), "Retry notes", false, false, c,
        move |root: &mut S| {
            let s = write(root);
            if s.latest_notes.as_ref().is_some_and(|(_, history)| history.sections.is_empty()) {
                s.latest_notes = None;
            }
            s.retry_latest_notes();
        }))
}

fn notes_inset<S: 'static>(
    history: Option<&super::update_notes::UpdateHistory>,
    pending: bool,
    key: &str,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    footer: Option<El>,
) -> El {
    let heading = txt("What’s new", super::ui::SECTION_TITLE, c.text).w_full().wrap().role("heading").level(2);
    let notes = if history.is_none() && !pending {
        txt("Verified release notes aren’t available yet.", META, c.secondary)
            .w_full().wrap().padding(12.).role("status")
    } else {
        update_notes_panel::<S>(format!("{key}-scroll"), history, pending, |_: &mut S| {}, NotesLayout::Inset(224.), c, write)
            .scroll_edge_fade(12.)
    };
    well_box(col().key(key).w_full()
        .child(row().w_full().px(12.).py(9.).border_sides([0., 0., 1., 0.], super::ui::hairline(c)).child(heading))
        .child(notes)
        .children(footer.map(|button| row().w_full().px(10.).pb(8.).child(button))), c, 8.)
}

pub(super) fn sidebar_desktop_notes<S: 'static>(
    desktop_only: bool,
    s: &DesktopSurfacesState,
    offer: &super::self_update::ClientUpdateOffer,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    let key = "sidebar-update-notes";
    let history = s.offer_history(offer);
    let pending = s.latest_notes_load.is_pending();
    if offer.snapshot.is_none() && !history.is_some_and(show_update_notes) {
        return None;
    }
    let panel = update_notes_panel::<S>(
        format!("{key}-scroll"), history, pending,
        move |root: &mut S| write(root).open_latest_notes(),
        NotesLayout::Sidebar { displayed_version: desktop_only.then(|| offer.display_version()) }, c, write,
    ).min_h(0.).shrink();
    let footer = earlier_desktop_notes(key, s, history, write, c).or_else(|| {
        history.and_then(|history| retry_latest_notes(key, offer, Some(history), pending, write, c))
    });
    Some(col().key(key).w_full().min_h(0.).shrink().gap(6.).instant_changes()
        .child(panel).children(footer))
}

pub(super) fn host_notes_disclosure<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    surface: &str,
    installed: &str,
    target: &str,
    height: f32,
) -> El {
    let key = format!("{surface}-notes-{installed}-{target}");
    let open = s.fleet.host_notes_open.as_deref() == Some(&key);
    let history = s.host_notes.as_ref().filter(|(stored, _)| stored == &key).map(|(_, history)| history);
    let (installed, target) = (installed.to_owned(), target.to_owned());
    let pending = s.host_notes_load.is_pending();
    let retry = {
        let (key, installed, target) = (key.clone(), installed.clone(), target.clone());
        move |root: &mut S| write(root).load_host_update_notes(key.clone(), installed.clone(), target.clone())
    };
    let panel = open.then(|| well_box(
        update_notes_panel::<S>(format!("{key}-scroll"), history, pending, retry, NotesLayout::Inset(height), c, write), c, 8.,
    ));
    col().w_full().gap(6.)
        .child(row().w_full().child(secondary_button(key.clone(), "What’s new", open, false, c,
            move |root: &mut S| write(root).toggle_host_update_notes(key.clone(), installed.clone(), target.clone()))
            .expanded(open)))
        .children(panel)
}

fn settings_updates_actions<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    if s.coordinates_local_host() && s.fleet.run.is_none()
        && matches!(s.client_update_phase, super::self_update::ClientUpdatePhase::Installing { .. })
    {
        return row();
    }
    let checking = s.update_check_pending();
    let busy = checking || s.update_controls_locked();
    row().key("settings-update-tools").gap(8.).items_center().instant_changes()
        .child(secondary_button("client-updates-check".into(), if checking { "Checking…" } else { "Check for updates" },
            false, busy || !s.scopes().can_read, c,
            move |root: &mut S| write(root).refresh_update_page())
            .min_w(138.).keyboard_focus_only().preserve_focus_on_press(true))
}

pub fn settings_updates_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_manage = s.client.scopes().can_manage_limits;
    if s.coordinates_local_host() && s.fleet.run.is_none()
        && matches!(s.client_update_phase, super::self_update::ClientUpdatePhase::Installing { .. })
    {
        return body.child(client_self_update_section(s, write, c, false));
    }
    let checking = s.update_check_pending();
    let mutating = s.mutation.is_pending();
    let busy = checking || mutating;
    let plan = s.update_plan();
    let confirming = s.fleet.confirm.is_some() || s.client_update_confirm_install;
    let working = s.fleet_busy();
    if let Some(pending) = &s.fleet.confirm {
        let mut targets = col().key("updates-install-targets").w_full().gap(8.);
        let row = |name: &str, version: &str, note: &str| {
            well_box(row().w_full().gap(8.).padding(8.).items_center()
                .child(col().grow(1.).min_w(0.).gap(2.)
                    .child(txt(name, LABEL, c.text).w_full().wrap_anywhere())
                    .children((!note.is_empty()).then(|| txt(note, META, c.secondary).w_full().wrap())))
                .child(txt(&format!("v{version}"), META.mono(), c.secondary).min_w(0.).shrink().wrap_anywhere()),
                c, 7.,
            )
        };
        for target in pending.hosts.iter().filter(|target| target.peer.is_none()) {
            let note = if pending.hosts.len() > 1 { "Restarts first" } else { "Connected host" };
            targets = targets.child(row(&target.name, &target.display_version(), note));
        }
        let mut desktop_row = pending.desktop.as_ref().map(|version| {
            let name = if s.coordinates_local_host() { "This desktop & host" } else { "This desktop" };
            let note = if pending.hosts.is_empty() { "" } else if s.coordinates_local_host() { "Restarts first" } else { "Restarts last" };
            let version = pending.desktop_snapshot.as_ref()
                .map_or_else(|| version.clone(), super::models::HostSnapshotTarget::display_version);
            row(name, &version, note)
        });
        if s.coordinates_local_host() { targets = targets.children(desktop_row.take()); }
        for target in pending.hosts.iter().filter(|target| target.peer.is_some()) {
            targets = targets.child(row(&target.name, &target.display_version(), "Linked computer"));
        }
        targets = targets.children(desktop_row);
        for skipped in &pending.skipped {
            targets = targets.child(col().w_full().gap(2.).px(8.)
                .child(txt(&skipped.name, LABEL, c.text).w_full().wrap_anywhere())
                .child(txt(&format!("Not included: {}", skipped.reason), META, c.secondary).w_full().wrap_anywhere()));
        }
        body = body.child(review_panel("updates-install",
            Review {
                title: "Review updates and restarts",
                detail: super::fleet::NO_REMOTE_CLIENT_CONTROLLER_NOTE,
                confirm: "Update and restart", cancel: "Cancel",
                destructive: false, busy: working || checking,
            },
            Some(targets),
            c,
            move |root: &mut S| write(root).fleet.confirm = None,
            move |root: &mut S| write(root).confirm_plan(),
        ));
    }
    if let Some(run) = &s.fleet.run {
        let mut run_box = col().key("updates-fleet-run").w_full().padding(12.).gap(8.);
        let heading = if run.all_done() {
            "Fleet update complete"
        } else if run.is_active() {
            "Fleet update in progress"
        } else if run.has_failures() {
            "Fleet update needs attention"
        } else {
            "Fleet update"
        };
        run_box = run_box.child(txt(heading, PAGE_TITLE, c.text).w_full().wrap().role("heading").level(2));
        let mut steps = col().w_full().padding(10.).gap(12.);
        let combined = run.desktop.as_ref().filter(|desktop| desktop.coordinates_local_host);
        if let Some(desktop) = combined {
            let status = if desktop.status.is_done() {
                run.connected_host.as_ref().map_or(&desktop.status, |host| &host.status)
            } else { &desktop.status };
            steps = steps.child(super::fleet::run_step_row("This desktop & host", &desktop.display_version(), status, Some("Restarts first"), c));
        } else if let Some(host) = &run.connected_host {
            steps = steps.child(super::fleet::run_step_row(&host.target.name, &host.target.display_version(), &host.status, Some("Restarts first"), c));
        }
        for peer in &run.peers {
            steps = steps.child(super::fleet::run_step_row(&peer.target.name, &peer.target.display_version(), &peer.status, None, c));
        }
        if combined.is_none() && let Some(desktop) = &run.desktop {
            steps = steps.child(super::fleet::run_step_row("This desktop", &desktop.display_version(), &desktop.status, Some("Restarts last"), c));
        }
        run_box = run_box.child(well_box(steps, c, 8.));
        if !run.is_active() {
            let mut run_actions = row().w_full().gap(8.).justify_end();
            if run.has_failures() && s.can_retry_fleet_run(run) {
                run_actions = run_actions.child(primary_button(
                    "updates-fleet-retry",
                    "Retry failed",
                    checking || s.update_controls_locked(),
                    c,
                    move |root: &mut S| write(root).retry_failed_fleet_updates(),
                ));
            }
            run_actions = run_actions.child(secondary_button(
                "updates-fleet-dismiss".into(),
                if run.all_done() { "Done" } else { "Dismiss" },
                false,
                false,
                c,
                move |root: &mut S| write(root).dismiss_fleet_run(),
            ));
            run_box = run_box.child(run_actions);
        }
        body = body.child(settings_group(run_box, c, 10.));
    }
    let delegated_local = s.delegated_to_local_host();
    let local_hosted = s.coordinates_local_host();
    let host_name = s.host_display_name();
    if let Some(msg) = &s.fleet.feedback { body = body.child(banner(msg, true, c)); }
    let local = s.updates_data.as_ref().and_then(|d| d.host_update.as_ref());
    body = body.children(host_update_decision(s, write, c).map(|decision| settings_group(decision.padding(14.), c, 10.)));
    let release_check = s.updates_data.as_ref().and_then(|d| d.release_check.as_ref());
    let next = release_check.and_then(|r| r.as_ref().ok()).filter(|r| r.available).and_then(|r| r.version.as_deref());
    if !delegated_local {
        body = body.child(client_self_update_section(s, write, c, false));
    }
    let update_all = (plan.count() > 1 && !confirming).then(|| {
        let plan = plan.clone();
        secondary_button("updates-all".into(), "Update all", false,
            checking || s.update_controls_locked() || mutating || s.waiting_for_preparation(&plan), c,
            move |root: &mut S| {
                let s = write(root);
                if !s.update_check_pending() && !s.update_controls_locked() { s.fleet.confirm = Some(plan.clone()); }
            })
    });
    if let Some(update_all) = update_all {
        let mut actions = row().w_full().flex_wrap().gap(8.).items_center()
            .child(txt(&format!("{} computers can update on their selected channels.", plan.count()), META, c.secondary)
                .grow(1.).min_w(140.).wrap());
        if s.can_prepare_fleet(&plan) {
            actions = actions.child(secondary_button("updates-prepare-all".into(), "Download all", false,
                busy || s.update_controls_locked(), c, move |root: &mut S| write(root).prepare_fleet(None)));
        }
        body = body.child(settings_group(actions.child(update_all).padding(12.), c, 10.));
    }
    let mut devices = col().key("updates-device-list").w_full();
    let render_host = |name: &str, key: &str, status: Option<&super::models::HostUpdateView>, next: Option<&str>, error: Option<&str>, target: Option<&super::fleet::Target>, read_only: bool| {
        let installed = status.map(|v| v.display_version()).filter(|v| !v.is_empty());
        let uses_latest = status.is_some_and(|view| view.uses_latest());
        let selected_latest = status.is_some_and(|view| view.channel.as_deref() == Some("latest"));
        let requires_local_stable_switch = uses_latest && !selected_latest
            && status.is_some_and(|view| view.channel.as_deref() == Some("stable"));
        let snapshot = status.and_then(|view| view.latest_offer.as_ref()).filter(|_| !requires_local_stable_switch);
        let latest_error = status.and_then(|view| view.latest_error.as_deref()).filter(|_| !requires_local_stable_switch);
        let next = if uses_latest { None } else { next };
        let target_version = snapshot.map(super::models::HostSnapshotTarget::display_version)
            .or_else(|| next.filter(|version| status.is_some_and(|view| view.backend_version != *version))
                .map(str::to_owned));
        let request_version = |request: &super::models::HostUpdateRequestState| {
            match (request.source_commit.as_deref(), request.snapshot_sequence) {
                (Some(commit), Some(sequence)) => super::update_notes::latest_label(Some(&request.version), Some(sequence), commit),
                _ => request.version.clone(),
            }
        };
        let app_ver = s.client_update_env.app_version.as_str();
        let preparation = status.and_then(|view| view.preparation());
        let message = if let Some(err) = error {
            if super::fleet::disconnected(err) && key == "updates-start-host" { s.reconnect_message().to_owned() }
            else { err.to_owned() }
        } else if let Some(view) = status {
            if let Some(r) = preparation {
                let stage = match (r.phase.as_str(), r.detail.as_deref()) {
                    ("prepared", _) => "Verified and ready to install",
                    ("preparing", _) => "Waiting for the hosting app",
                    (_, Some("authorizing")) => "Authorizing download",
                    (_, Some("downloading")) => "Downloading",
                    (_, Some("verifying")) => "Verifying files",
                    (_, Some("unpacking")) => "Unpacking files",
                    _ => "Preparing files",
                };
                format!("{stage} · v{}", request_version(r))
            } else if let Some(r) = view.request.as_ref().filter(|_| view.updating()) {
                let stage = match r.phase.as_str() {
                    "queued" => "Queued",
                    "downloading" => "Downloading",
                    "committing" => "Waiting to install verified files",
                    "installing" if r.detail.as_deref() == Some(super::self_update::WAITING_FOR_PROVIDER_SESSION) =>
                        super::self_update::WAITING_FOR_PROVIDER_SESSION,
                    "installing" => "Installing and restarting",
                    _ => "Updating",
                };
                format!("{stage} · v{}{}", request_version(r),
                    r.progress.map(|p| format!(" · {p:.0}%")).unwrap_or_default())
            } else if let Some(r) = view.request.as_ref().filter(|r| r.phase == "error") {
                r.error.clone().unwrap_or_else(|| "Update failed. Try again.".into())
            } else if key == "updates-start-host" && local_hosted
                && s.desktop_update_channel == super::snapshot_updates::UpdateChannel::Stable
                && super::snapshot_updates::running_snapshot()
            {
                "This host is still running Latest.".into()
            } else if requires_local_stable_switch {
                "Open Tot on this host to finish switching back to Stable.".into()
            } else if uses_latest {
                if let Some(err) = latest_error { err.to_owned() }
                else if snapshot.is_some() {
                    if read_only { "Read-only access. Open Tot on the host to update.".into() }
                    else if !view.available { "Open Tot on this host to install.".into() }
                    else { "Ready to download.".into() }
                } else if view.latest_checked {
                    "Up to date".into()
                } else {
                    "Check for updates to see what’s available.".into()
                }
            } else if key == "updates-start-host" && local_hosted && target.is_none() && next.is_some_and(|v| v != view.backend_version) {
                format!("Updates together with this desktop app to v{}.", next.unwrap_or_default())
            } else if let Some(v) = next.filter(|v| *v != view.backend_version) {
                if read_only { format!("Version {v} available · Read-only access") }
                else if !view.available {
                    if key == "updates-start-host" {
                        format!("No remote update controller running. Open Tot on the hosting computer to install version {v}.")
                    } else {
                        format!("No remote update controller running. Open Tot on {name} to install version {v}.")
                    }
                }
                else if key == "updates-start-host" && delegated_local {
                    format!("Version {v} is available. Updates both this computer’s host and desktop app.")
                }
                else if target.is_some() && !view.staging { format!("Version {v} is available. This host downloads when you confirm its update.") }
                else { format!("Version {v} is available.") }
            } else if key == "updates-start-host" && delegated_local && !view.backend_version.is_empty() && view.backend_version != app_ver {
                format!("Host updated to v{}. Reopen Tot to switch this window from v{app_ver}.", view.backend_version)
            } else if key == "updates-start-host" {
                match release_check {
                    Some(Ok(_)) => "Up to date".into(),
                    Some(Err(message)) => format!("Couldn’t check for a newer version. {message}"),
                    None => "No host release result yet.".into(),
                }
            } else { "Up to date".into() }
        } else if checking { "Reading the installed version…".into() }
        else { "No version reported. Check for updates to try again.".into() };
        let connected_host = key == "updates-start-host";
        let failed = error.is_some() || status.and_then(|view| view.request.as_ref()).is_some_and(|r| r.phase == "error");
        let release_failed = latest_error.is_some() || (!uses_latest && connected_host && release_check.is_some_and(Result::is_err));
        let running_latest = connected_host && local_hosted
            && s.desktop_update_channel == super::snapshot_updates::UpdateChannel::Stable
            && super::snapshot_updates::running_snapshot();
        let updating = status.is_some_and(|view| view.updating());
        let needs_update = target.is_some() || snapshot.is_some() || status.is_some_and(|view| next.is_some_and(|v| v != view.backend_version));
        let (state, tone) = if failed { ("Needs attention", c.error) }
            else if preparation.is_some_and(|r| r.phase == "prepared") { ("Ready to install", c.working) }
            else if preparation.is_some() { ("Preparing update", c.action) }
            else if updating { ("Update in progress", c.action) }
            else if needs_update { ("Update available", c.action) }
            else if checking { ("Checking", c.muted) }
            else if release_failed { ("Couldn’t check", c.error) }
            else if running_latest || requires_local_stable_switch { ("Running Latest", c.secondary) }
            else if installed.is_none() || (uses_latest && status.is_none_or(|view| !view.latest_checked))
                || (!uses_latest && connected_host && release_check.is_none())
            { ("Not checked", c.secondary) }
            else { ("Up to date", c.working) };
        let shown_version = installed.as_deref().map(|version| format!("v{version}"));
        let shown_target = target_version.as_deref().map(|version| format!("v{version}"));
        let info = col().grow(1.).min_w(146.).gap(5.)
            .child(row().w_full().flex_wrap().gap(7.).items_center()
                .child(txt(name, super::ui::LABEL_STRONG, c.text).grow(1.).min_w(116.).wrap_anywhere()
                    .role("heading").level(3))
                .children((shown_version.is_some() || shown_target.is_some()).then(|| {
                    update_versions(&format!("{key}-installed-version"), shown_version.as_deref().unwrap_or("—"),
                        shown_target.as_deref(), c)
                })))
            .child(col().w_full().gap(2.)
                .child(row().w_full().gap(7.).items_center()
                    .child(el().size(7., 7.).radius(4.).fill(tone).a11y_hidden())
                    .child(txt(state, super::ui::LABEL_STRONG, if tone == c.error { c.error } else { c.text })
                        .min_w(0.).shrink().wrap().role(if tone == c.error { "alert" } else { "status" }).label(state)))
                .children((message != state).then(|| txt(&message, META, c.secondary).w_full().wrap_anywhere())));
        let mut actions = row().flex_wrap().gap(6.).items_center().self_center();
        if let Some(t) = target && !confirming {
            let one = super::fleet::Plan { desktop: None, hosts: vec![t.clone()], ..Default::default() };
            if preparation.is_none_or(|r| r.phase == "prepared" && r.version == t.version
                && t.snapshot.as_ref().map_or_else(|| r.snapshot_sequence.is_none(), |snapshot| {
                    r.source_commit.as_deref() == Some(snapshot.source_commit.as_str())
                        && r.snapshot_sequence == Some(snapshot.sequence)
                }))
            {
                let label = if preparation.is_some() { "Review install" } else { "Review update" };
                actions = actions.child(secondary_button(key.into(), label, false, checking || s.update_controls_locked(), c,
                    move |root: &mut S| { let s = write(root); if !s.update_check_pending() && !s.update_controls_locked() { s.fleet.confirm = Some(one.clone()); } }));
            }
            if preparation.is_none() && s.can_prepare_target(t) {
                let t = t.clone();
                let retry = status.and_then(|view| view.request.as_ref()).is_some_and(|r| r.phase == "error");
                actions = actions.child(secondary_button(format!("{key}-prepare"), if retry { "Retry download" } else { "Download only" },
                    false, working || checking, c, move |root: &mut S| write(root).prepare_fleet(Some(t.clone()))));
            }
        }
        let can_discard = preparation.is_some() && !read_only && error.is_none() && !confirming;
        if let Some(r) = preparation.filter(|_| can_discard) && let Some(view) = status {
            let t = super::fleet::Target {
                peer: key.strip_prefix("update-peer-").map(str::to_owned),
                instance: view.instance_id.clone(), name: name.to_owned(),
                version: r.version.clone(), from_version: None,
                snapshot: r.source_commit.as_ref().zip(r.snapshot_sequence)
                    .map(|(commit, sequence)| super::models::HostSnapshotTarget {
                        version: r.version.clone(), source_commit: commit.clone(), sequence,
                    }),
            };
            let id = r.id.clone();
            actions = actions.child(secondary_button(format!("{key}-cancel-prepare"),
                if r.phase == "prepared" { "Discard download" } else { "Cancel preparation" }, false, working, c,
                move |root: &mut S| write(root).cancel_host_preparation(t.clone(), id.clone())));
        }
        let progress = preparation.filter(|r| r.detail.as_deref() == Some("downloading"))
            .or_else(|| status.and_then(|view| view.request.as_ref().filter(|_| view.updating())))
            .and_then(|request| request.progress)
            .map(|percent| super::fleet::update_progress("update-host-progress", percent.clamp(0., 100.).round() as u8, c));
        let show_actions = can_discard || (target.is_some() && !confirming);
        let top = row().w_full().flex_wrap().gap(8.).items_start().child(info)
            .children(show_actions.then_some(actions));
        let mut card = col().w_full().padding(10.).gap(8.).child(top).children(progress);
        if uses_latest {
            if snapshot.is_some() && !(local_hosted && key == "updates-start-host") {
                card = card.child(txt("Open Updates on this host to read the build’s release notes.", META, c.secondary).w_full().wrap());
            }
        } else if let Some(view) = status
            && let Some(version) = view.request.as_ref().filter(|_| view.updating()).map(|r| r.version.as_str())
                .or(next.filter(|version| *version != view.backend_version))
        {
            if key == "updates-start-host"
                && let Some(Ok(check)) = release_check
                && check.version.as_deref() == Some(version)
            {
                if !local_hosted || !s.desktop_offer_for_notes().is_some_and(|offer| offer.version == version) {
                    let history = super::update_notes::stable_history(check, &view.backend_version, false);
                    if history.sections.iter().any(|section| section.notes.is_some() || section.full_notes_url.is_some()) {
                        card = card.child(notes_inset(Some(&history), false, "host-updates-notes", write, c, None));
                    }
                }
            } else {
                card = card.child(host_notes_disclosure(s, write, c, key, &view.backend_version, version, 255.));
            }
        } else if key == "updates-start-host" && delegated_local
            && let Some(offer) = s.desktop_offer_for_notes()
        {
            card = card.children(desktop_notes_inset(s, offer, write, c));
        }
        card
    };
    let host_target = plan.hosts.iter().find(|t| t.peer.is_none());
    // This desktop runs the host itself: the desktop card above already names this computer and
    // its version, so a second identical card appears only when the host has its own news.
    let host_news = s.fleet.host_read_error.is_some()
        || host_target.is_some()
        || local.is_some_and(|v| v.updating() || v.preparation().is_some() || v.request.as_ref().is_some_and(|r| r.phase == "error"));
    let show_host = delegated_local || !local_hosted || host_news;
    if show_host {
        let device = render_host(&host_name, "updates-start-host", local, next, s.fleet.host_read_error.as_deref(), host_target, !can_manage)
            .key("updates-host-card");
        devices = devices.child(device);
    }
    if let Some(err) = &s.fleet.peers_error { body = body.child(banner(err, true, c)); }
    for (index, peer) in s.fleet.peers.iter().enumerate() {
        let target = plan.hosts.iter().find(|t| t.peer.as_ref() == Some(&peer.id));
        let device = render_host(&peer.label, &format!("update-peer-{}", peer.id), peer.status.as_ref(),
            peer.version.as_deref(), peer.error.as_deref(), target, !peer.control);
        devices = devices.child(if show_host || index > 0 {
            device.border_sides([1., 0., 0., 0.], super::ui::hairline(c))
        } else { device });
    }
    let computer_heading = row().w_full().min_h(34.).flex_wrap().gap(8.).items_center().px(3.)
        .child(txt("Connected computers", SETTINGS_HEADING, c.text).grow(1.).min_w(0.)
            .wrap().role("heading").level(2));
    if show_host || !s.fleet.peers.is_empty() {
        body = body.child(col().key("updates-machines").w_full().gap(8.)
            .child(computer_heading).child(settings_group(devices, c, 10.)));
    }
    if !delegated_local {
        body = body.children(s.desktop_offer_for_notes()
            .and_then(|offer| desktop_notes_inset(s, offer, write, c))
            .map(|notes| settings_group(notes.padding(12.), c, 10.)));
    }
    if s.preparation_request_pending() {
        body = body.child(txt("Contacting computers about preparation…", META, c.secondary)
            .w_full().wrap().role("status"));
    }
    let mut prefs = col().w_full().padding(14.).gap(13.);
    if let Some(policy) = &s.update_policy {
        let enabled = policy.enabled;
        let inst_id = policy.instance_id.clone();
        let note = policy.reason.as_deref()
            .unwrap_or("After an update restarts Tot, threads that were working pick up where they stopped.");
        prefs = prefs.child(super::ui::preference_row(
            "Resume threads after updates",
            note,
            toggle_pill(
                "updates-recovery-toggle",
                "Resume threads after updates",
                enabled,
                !can_manage || mutating || !policy.available,
                c,
                move |root: &mut S| {
                    write(root).toggle_host_update_policy(inst_id.clone(), !enabled);
                },
            ),
            false,
            c,
        ));
    }
    if s.update_policy.is_some() {
        body = body.child(col().w_full().gap(8.)
            .child(section_copy("Update preferences", "Choose what Tot checks for and what happens after a restart.", c))
            .child(settings_group(prefs, c, 10.)));
    }
    if s.updates_data.is_none() && busy {
        body = body.child(txt("Reading host update status…", BODY, c.secondary));
    }

    body
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::appearance::AppearanceStore;
    use crate::desktop_surfaces::{
        DesktopClient, DesktopSurface,
        models::{HostUpdateRequestState, HostUpdateView, UpdatesSnapshot},
    };
    use rune::{Env, Runtime};

    #[test]
    fn update_note_leads_preserve_short_headings_and_subjects() {
        for (text, expected) in [
            ("Project chats. Catch up on replies.", Some("Project chats.")),
            ("GitHub deployments appear as centered activity rows.", Some("GitHub deployments")),
            ("Chat code blocks, files and reviews use theme colors.", Some("Chat code blocks")),
            ("Café chats now load faster.", Some("Café chats")),
            ("Fixed a bug during startup.", None),
        ] {
            assert_eq!(note_lead(text).map(|end| &text[..end]), expected);
        }
    }

    #[test]
    fn link_review_keeps_the_pairing_secret_hidden_and_cancel_safe_at_compact_width() {
        use crate::desktop_surfaces::tests::spawn_disposable_http;
        use std::{thread, time::Instant};
        use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
        let attempts = Arc::new(AtomicUsize::new(0));
        let hits = attempts.clone();
        let (origin, server) = spawn_disposable_http(move |method, path, body| match (method, path) {
            ("POST", "/api/host-links/connect") => {
                assert_eq!(serde_json::from_str::<serde_json::Value>(body).unwrap()["link"], "fixture-sensitive-pairing-link");
                if hits.fetch_add(1, Ordering::SeqCst) == 0 {
                    (400, r#"{"error":"Fixture rejected the link."}"#.into())
                } else {
                    (200, r#"{"hosts":[{"id":"host-2","label":"New fixture host"}]}"#.into())
                }
            },
            ("GET", "/__shutdown") => (200, "{}".into()),
            _ => (404, "{}".into()),
        });
        let client = DesktopClient::new(&origin, "", "", None, None).unwrap();
        let mut state = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
        state.host_link_input = rune::TextEdit::new("fixture-sensitive-pairing-link");
        state.host_link_confirm_remove_id = Some("host-1".into());
        state.host_devices_data = Some(super::super::models::HostDevicesSnapshot {
            host_links: Some(super::super::models::HostLinksSnapshot {
                hosts: vec![super::super::models::TotHostLinkEntry {
                    id: "host-1".into(),
                    label: "Fixture host".into(),
                    endpoint: "https://fixture.invalid".into(),
                    control: true,
                    available: true,
                }],
            }),
            ..Default::default()
        });
        let mut rt = Runtime::new(
            state,
            |s: &DesktopSurfacesState, cx| {
                let c = s.colors(cx.system_dark());
                settings_host_devices_body(s, |s| s, &c, col().w_full().gap(10.))
            },
            (319., 740.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let elements = rt.elements();
        assert!(elements.iter().any(|el| el.role == "group" && el.label.as_deref() == Some("Unlink Fixture host?")));
        let input = elements.iter().find(|el| el.key.as_deref() == Some("host-link-input")).unwrap();
        assert!(input.text.is_none(), "a pairing link must not be inspectable as text");
        let cancel = elements.iter()
            .find(|el| el.key.as_deref() == Some("host-link-remove-confirm-host-1-cancel"))
            .unwrap();
        for el in [input, cancel, elements.iter().find(|el| el.key.as_deref() == Some("host-link-connect")).unwrap()] {
            assert!(el.rect[0] >= -1. && el.rect[0] + el.rect[2] <= 320., "{:?}: {:?}", el.key, el.rect);
        }
        let [x, y, w, h] = cancel.rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1. / 60.);
        assert!(rt.state.host_link_confirm_remove_id.is_none());
        assert!(!rt.state.mutation.is_pending());
        assert_eq!(rt.state.host_link_input.text, "fixture-sensitive-pairing-link");

        let click = |rt: &mut Runtime<DesktopSurfacesState>, key: &str| {
            let [x, y, w, h] = rt.elements().into_iter()
                .find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            rt.frame(1. / 60.);
        };
        let settle = |rt: &mut Runtime<DesktopSurfacesState>, ready: &dyn Fn(&DesktopSurfacesState) -> bool| {
            let deadline = Instant::now() + Duration::from_secs(3);
            while !ready(&rt.state) {
                assert!(Instant::now() < deadline, "fixture link operation did not settle");
                thread::sleep(Duration::from_millis(5));
                rt.update(|s, _| { s.poll(-1.); });
                rt.frame(1. / 60.);
            }
        };
        assert_eq!(attempts.load(Ordering::SeqCst), 0);
        click(&mut rt, "host-link-input");
        rt.key(rune::KeyEvent { key: rune::Key::Enter, mods: rune::Mods::default() });
        settle(&mut rt, &|s| s.settings_error.is_some());
        assert_eq!(rt.state.settings_error.as_deref(), Some("Fixture rejected the link."));
        assert_eq!(rt.state.host_link_input.text, "fixture-sensitive-pairing-link");
        click(&mut rt, "host-link-connect");
        settle(&mut rt, &|s| s.host_link_input.text.is_empty());
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("New fixture host")));
        reqwest::blocking::get(format!("{origin}/__shutdown")).unwrap();
        server.join().unwrap();

    }

    #[test]
    fn fleet_review_names_versions_and_blocks_a_stale_plan_before_restart() {
        use crate::desktop_surfaces::fleet::{Plan, Target};

        let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
        let mut state = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
        state.fleet.coordinates_local_host_override = Some(false);
        let pending = Plan {
            desktop: Some("1.14.0".into()),
            hosts: vec![Target {
                peer: Some("peer".into()),
                instance: "fixture-host".into(),
                name: "Fixture host".into(),
                version: "1.13.0".into(),
                from_version: Some("1.12.0".into()),
                snapshot: None,
            }],
            ..Default::default()
        };
        state.fleet.confirm = Some(pending.clone());
        let mut rt = Runtime::new(
            state,
            |s: &DesktopSurfacesState, cx| {
                let c = s.colors(cx.system_dark());
                settings_updates_body(s, |s| s, &c, col().w_full().gap(10.))
            },
            (319., 740.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let elements = rt.elements();
        for label in ["Review updates and restarts", "Fixture host", "v1.13.0", "v1.14.0", "Restarts last"] {
            assert!(elements.iter().any(|el| el.text.as_deref() == Some(label)), "missing {label}");
        }
        let click = |rt: &mut Runtime<DesktopSurfacesState>, key: &str| {
            let [x, y, w, h] = rt.elements().into_iter().find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
            assert!(x >= -1. && x + w <= 320., "{key} overflows at {x}+{w}");
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            rt.frame(1. / 60.);
        };
        click(&mut rt, "updates-install-cancel");
        assert!(rt.state.fleet.confirm.is_none());
        assert!(rt.state.fleet.run.is_none());

        rt.update(|s, _| s.fleet.confirm = Some(pending));
        rt.frame(1. / 60.);
        click(&mut rt, "updates-install-confirm");
        assert!(rt.state.fleet.feedback.is_some(), "a stale version must require a fresh review");
        assert!(rt.state.fleet.run.is_none());
        assert!(!rt.state.pending_quit);
    }

    #[test]
    fn latest_settings_show_exact_version_and_notes_without_feed_metadata() {
        use crate::desktop_surfaces::{
            self_update::{ClientUpdateOffer, ClientUpdatePhase, SanitizedNotes},
            update_notes::{NoteSection, UpdateHistory},
        };
        let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
        let mut state = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
        state.fleet.coordinates_local_host_override = Some(false);
        let asset = serde_json::json!({ "name": "fixture", "size": 1, "sha256": "a".repeat(64) });
        let snapshot = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1, "channel": "snapshot", "sourceRepository": "hapwi/tot",
            "sourceBranch": "main", "sourceCommit": "ea02cf44e6b8b55f0e8958fac8cd6d605c7b010a",
            "version": "2.30.2", "sequence": 2111, "target": "linux-x64",
            "issuedAt": 1797513456_u64, "expiresAt": 1798118256_u64,
            "assets": { "manifest": asset, "archive": asset }
        })).unwrap();
        state.client_update_env.app_version = "2.30.2".into();
        state.client_update_phase = ClientUpdatePhase::Available {
            offer: ClientUpdateOffer {
                version: "2.30.2".into(),
                release_url: String::new(),
                history: UpdateHistory::default(),
                snapshot: Some(snapshot),
                returning_to_stable: false,
            },
            checked_at_ms: 0,
        };
        let snapshot = state.desktop_offer_for_notes().unwrap().snapshot.clone().unwrap();
        let mut rt = Runtime::new(
            state,
            |s: &DesktopSurfacesState, cx| client_self_update_section(s, |s| s, &s.colors(cx.system_dark()), true),
            (319., 740.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let elements = rt.elements();
        let by_key = |key| elements.iter().find(|el| el.key.as_deref() == Some(key)).unwrap();
        let version = by_key("client-updates-target-version");
        assert_eq!(version.text.as_deref(), Some("v2.30.2-latest.20261217.131736"));
        assert!(!elements.iter().any(|el| el.text.as_deref()
            .is_some_and(|text| text.contains("Feed signed"))));
        assert!(elements.iter().any(|el| el.text.as_deref() == Some("What’s new")));
        assert!(elements.iter().any(|el| el.label.as_deref() == Some("Retry notes")));
        assert!(elements.iter().filter(|el| el.role == "button")
            .all(|el| el.rect[0] >= -1. && el.rect[0] + el.rect[2] <= 320.));

        rt.update(|s, _| s.latest_notes = Some((snapshot, UpdateHistory {
            sections: vec![NoteSection {
                title: "v2.30.2-latest.20261217.131736".into(),
                date_label: None,
                notes: Some(SanitizedNotes {
                    bold_prefixes: Vec::new(),
                    items: vec!["The context window now separates provider usage from visible messages.".into()],
                    more: 0, shortened: false,
                }),
                shortened: false,
                full_notes_url: None,
            }],
            ..Default::default()
        })));
        rt.frame(1. / 60.);
        let elements = rt.elements();
        assert!(elements.iter().any(|el| el.role == "listitem"
            && el.label.as_deref() == Some("The context window now separates provider usage from visible messages.")));
        assert!(!elements.iter().any(|el| !el.exiting && el.label.as_deref() == Some("Retry notes")));
    }

    #[test]
    fn latest_host_status_never_substitutes_the_connected_stable_release() {
        use crate::desktop_surfaces::models::{DesktopReleaseCheck, HostSnapshotTarget};
        let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
        let mut state = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
        state.fleet.coordinates_local_host_override = Some(false);
        state.updates_data = Some(UpdatesSnapshot {
            host_update: Some(HostUpdateView {
                host_name: Some("Fixture Linux host".into()),
                backend_version: "2.30.2".into(),
                channel: Some("latest".into()),
                app_version: Some("2.30.2".into()),
                latest_error: Some("Latest verification failed.".into()),
                ..Default::default()
            }),
            release_check: Some(Ok(DesktopReleaseCheck {
                available: true,
                version: Some("3.0.0".into()),
                notes: Some("- Stable-only notes".into()),
                ..Default::default()
            })),
        });
        let mut rt = Runtime::new(
            state,
            |s: &DesktopSurfacesState, cx| {
                settings_updates_body(s, |s| s, &s.colors(cx.system_dark()), col().w_full().gap(10.))
            },
            (319., 740.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let elements = rt.elements();
        assert!(elements.iter().any(|el| el.role == "alert" && el.label.as_deref() == Some("Couldn’t check")));
        assert!(!elements.iter().any(|el| el.text.as_deref()
            .is_some_and(|text| text.contains("3.0.0") || text.contains("Stable-only notes"))));

        rt.update(|s, _| {
            let host = s.updates_data.as_mut().unwrap().host_update.as_mut().unwrap();
            host.latest_error = None;
            host.latest_checked = true;
            host.latest_offer = Some(HostSnapshotTarget {
                version: "2.30.2".into(),
                sequence: 2111,
                source_commit: "ea02cf44e6b8b55f0e8958fac8cd6d605c7b010a".into(),
            });
        });
        rt.frame(1. / 60.);
        let elements = rt.elements();
        assert!(elements.iter().any(|el| !el.exiting && el.text.as_deref() == Some("v2.30.2-latest.2111.ea02cf4")));
        assert!(!elements.iter().any(|el| !el.exiting && el.text.as_deref()
            .is_some_and(|text| text.contains("3.0.0") || text.contains("Stable-only notes"))));
    }

    #[test]
    fn local_desktop_and_host_keep_independent_release_status_at_compact_width() {
        use crate::desktop_surfaces::self_update::ClientUpdatePhase;

        let client = DesktopClient::new("http://127.0.0.1:1", "", "", None, None).unwrap();
        let mut state = DesktopSurfacesState::with_appearance_store(client, AppearanceStore::new(None));
        state.active = Some(DesktopSurface::Settings);
        state.settings_tab = SettingsTab::Updates;
        state.fleet.coordinates_local_host_override = Some(false);
        state.client_update_phase = ClientUpdatePhase::Current { checked_at_ms: 0 };
        state.client_update_last_notice = Some("Updated to Tot desktop v1.12.0.".into());
        state.updates_data = Some(UpdatesSnapshot {
            host_update: Some(HostUpdateView {
                host_name: Some("Fixture host".into()),
                backend_version: "1.12.0".into(),
                ..Default::default()
            }),
            release_check: None,
        });
        let mut rt = Runtime::new(
            state,
            |s: &DesktopSurfacesState, cx| {
                let c = s.colors(cx.system_dark());
                settings_updates_body(s, |s| s, &c, col().w_full().gap(10.))
            },
            (319., 740.),
            Env::new(false, 1.),
        );
        rt.frame(0.);
        let elements = rt.elements();
        assert!(elements.iter().any(|el| el.label.as_deref() == Some("Not checked")));
        assert_eq!(elements.iter().filter(|el| el.label.as_deref() == Some("Up to date")).count(), 1);
        assert!(!elements.iter().any(|el| el.text.as_deref() == Some("Updated to Tot desktop v1.12.0.")));

        rt.update(|s, _| {
            let data = s.updates_data.as_mut().unwrap();
            data.release_check = Some(Err("Could not fetch the release".into()));
        });
        rt.frame(1. / 60.);
        assert!(rt.elements().iter().any(|el| el.role == "alert" && el.label.as_deref() == Some("Couldn’t check")));

        rt.update(|s, _| {
            s.updates_data.as_mut().unwrap().host_update.as_mut().unwrap().request = Some(HostUpdateRequestState {
                phase: "installing".into(),
                version: "1.13.0".into(),
                ..Default::default()
            });
        });
        rt.frame(1. / 60.);
        let elements = rt.elements();
        assert!(elements.iter().any(|el| el.label.as_deref() == Some("Update in progress")));
        assert!(elements.iter().all(|el| el.label.as_deref() != Some("Update available")));
        assert!(elements.iter().filter(|el| el.role == "button").all(|el| el.rect[0] >= -1. && el.rect[0] + el.rect[2] <= 320.));
    }
}
