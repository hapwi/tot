//! System settings pages: Host & devices and Updates.

use super::DesktopSurfacesState;
use super::models::{HostMachineInfo, NetworkMode, PairingAccessLevel, PrivateNetworkStatus};
use super::ui::{
    BODY, LABEL, META, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar,
    external_url_button, input_field, primary_button, secondary_button, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use rune::{Cursor, El, SurfaceFit, col, el, row};
use std::time::Duration;

// ---------------------------------------------------------------------------
// Host & devices
// ---------------------------------------------------------------------------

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
        body = body.child(banner(
            "Managing paired devices, worker environments, and linked Tot hosts requires full control access.",
            false,
            c,
        ));
    }

    body = body.child(
        row()
            .w_full()
            .items_center()
            .child(txt("THIS HOST & PAIRED DEVICES", SECTION_TITLE, c.muted))
            .child(el().grow(1.))
            .child(secondary_button(
                "host-devices-refresh".into(),
                if loading { "Loading…" } else { "Refresh" },
                false,
                loading || busy,
                c,
                move |root: &mut S| write(root).request_host_devices_load(),
            ).min_w(78.)),
    );

    if let Some(data) = &s.host_devices_data {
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
                    can_manage_host,
                    remote_ready,
                    host_label,
                    busy,
                ));
            }

            // 1b. Own-device pairing & paired devices card (single-user, no human invitations)
            let mut devices_header = row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(txt("YOUR DEVICES", SECTION_TITLE, c.muted))
                .child(el().grow(1.));
            if can_manage_devices {
                devices_header = devices_header.child(secondary_button(
                    "pair-device-toggle".into(),
                    if s.pairing_panel_open {
                        "Close pairing"
                    } else {
                        "Pair device"
                    },
                    s.pairing_panel_open,
                    busy,
                    c,
                    move |root: &mut S| write(root).toggle_pairing_panel(),
                ));
            }
            body = body.child(devices_header);

            let mut card = col().w_full().padding(12.).gap(10.);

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

            let active_devices: Vec<_> = machines
                .devices
                .iter()
                .filter(|d| d.revoked_at.is_none())
                .collect();

            if active_devices.is_empty() {
                card = card.child(
                    txt(
                        if remote_ready {
                            "No paired devices. Pair your Mac or iPhone on your tailnet."
                        } else {
                            "No paired devices. Turn on Tailscale HTTPS above, then pair your Mac or iPhone."
                        },
                        META,
                        c.secondary,
                    )
                    .w_full()
                    .wrap(),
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
                    let scope_summary = if expired_device {
                        "Access expired. Pair it again.".to_owned()
                    } else {
                        let role = if device.scopes.len() <= 1 {
                            "Read only"
                        } else {
                            "Chat and control"
                        };
                        if device.expires_at.is_none() {
                            format!("{role} · Trusted until revoked")
                        } else {
                            role.to_owned()
                        }
                    };
                    let mut name_row = row()
                        .gap(6.)
                        .items_center()
                        .child(txt(display_name, LABEL, c.text));
                    if is_mine {
                        name_row = name_row.child(badge_pill("This device", c.pill, c.secondary));
                    }
                    card = card.child(
                        row()
                            .key(format!("device-row-{}", device.device_id))
                            .w_full()
                            .gap(8.)
                            .items_center()
                            .child(
                                col()
                                    .grow(1.)
                                    .shrink()
                                    .min_w(0.)
                                    .gap(2.)
                                    .child(name_row)
                                    .child(txt(&scope_summary, META, c.muted)),
                            )
                            .child(secondary_button(
                                format!("device-revoke-{}", device.device_id),
                                if is_mine { "Unpair device" } else { "Revoke" },
                                confirming,
                                !can_manage_devices || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).device_confirm_revoke_id = Some(did_btn.clone());
                                },
                            )),
                    );
                    if confirming {
                        let did_go = device.device_id.clone();
                        let prompt = if is_mine {
                            format!(
                                "Unpair this device? This device will lose access to {host_label}. You will need a new pairing link to reconnect."
                            )
                        } else {
                            format!("Revoke access for \"{display_name}\"?")
                        };
                        card = card.child(confirm_bar(
                            &format!("device-revoke-confirm-{}", device.device_id),
                            &prompt,
                            if is_mine {
                                "Unpair device"
                            } else {
                                "Revoke device"
                            },
                            if is_mine { "Keep paired" } else { "Cancel" },
                            true,
                            busy,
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

            body = body.child(card_box(card, c, 10.));
        }

        // 2. Worker environments
        if let Some(envs) = &data.environments {
            let mut env_section = col().w_full().gap(8.).child(
                row()
                    .w_full()
                    .items_center()
                    .child(txt("WORKER ENVIRONMENTS", SECTION_TITLE, c.muted))
                    .child(el().grow(1.))
                    .child(secondary_button(
                        "envs-discover".into(),
                        "Rediscover",
                        false,
                        !can_manage || busy,
                        c,
                        move |root: &mut S| write(root).trigger_discover_environments(),
                    )),
            );

            if let Some(local) = &envs.local {
                let enabled = local.enabled;
                env_section = env_section.child(card_box(
                    row()
                        .w_full()
                        .padding(12.)
                        .gap(10.)
                        .items_center()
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
                                        .child(txt("This computer (local worker)", LABEL, c.text))
                                        .child(badge_pill(
                                            if local.connected {
                                                "Connected"
                                            } else {
                                                "Offline"
                                            },
                                            if local.connected {
                                                c.working_bg
                                            } else {
                                                c.pill
                                            },
                                            if local.connected {
                                                c.working
                                            } else {
                                                c.muted
                                            },
                                        )),
                                )
                                .child(txt(
                                    "Allow new project work to run on this host.",
                                    META,
                                    c.secondary,
                                )),
                        )
                        .child(toggle_pill(
                            "env-local-toggle",
                            "Local worker",
                            enabled,
                            !can_manage || busy,
                            c,
                            move |root: &mut S| write(root).toggle_local_environment(!enabled),
                        )),
                    c,
                    10.,
                ));
            }

            for env in &envs.environments {
                if env.kind == "local" || env.historical || env.label == "Previous T3 work" {
                    continue;
                }
                let slot = env.key.clone();
                let slot_toggle = slot.clone();
                let slot_remove = slot.clone();
                let enabled = env.enabled;
                let confirming = s.env_confirm_remove_key.as_deref() == Some(slot.as_str());
                let mut card = col()
                    .key(format!("env-row-{}", env.key))
                    .w_full()
                    .padding(12.)
                    .gap(8.)
                    .child(
                        row()
                            .w_full()
                            .gap(8.)
                            .items_center()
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
                                            .child(txt(&env.label, LABEL, c.text))
                                            .child(badge_pill(
                                                if env.connected {
                                                    "Connected"
                                                } else {
                                                    "Disconnected"
                                                },
                                                if env.connected {
                                                    c.working_bg
                                                } else {
                                                    c.pill
                                                },
                                                if env.connected {
                                                    c.working
                                                } else {
                                                    c.muted
                                                },
                                            )),
                                    )
                                    .child(txt(
                                        env.endpoint.as_deref().unwrap_or(""),
                                        META,
                                        c.muted,
                                    )),
                            )
                            .child(toggle_pill(
                                format!("env-enable-{}", env.key),
                                &env.label,
                                enabled,
                                !can_manage || busy || env.historical,
                                c,
                                move |root: &mut S| {
                                    write(root).toggle_remote_environment(slot_toggle.clone(), !enabled);
                                },
                            ))
                            .child(secondary_button(
                                format!("env-remove-{}", env.key),
                                "Remove",
                                confirming,
                                !can_manage || busy || env.work_count > 0,
                                c,
                                move |root: &mut S| {
                                    write(root).env_confirm_remove_key = Some(slot_remove.clone());
                                },
                            )),
                    );

                if confirming {
                    let slot_go = env.key.clone();
                    card = card.child(confirm_bar(
                        &format!("env-remove-confirm-{}", env.key),
                        &format!("Remove remote environment \"{}\"?", env.label),
                        "Remove",
                        "Cancel",
                        true,
                        busy,
                        c,
                        move |root: &mut S| write(root).env_confirm_remove_key = None,
                        move |root: &mut S| write(root).confirm_remove_environment(slot_go.clone()),
                    ));
                }
                env_section = env_section.child(card_box(card, c, 10.));
            }

            body = body.child(env_section);
        }

        // 3. Linked Tot hosts
        if let Some(links) = &data.host_links {
            let mut links_card = col().w_full().padding(12.).gap(10.);
            if links.hosts.is_empty() {
                links_card = links_card.child(txt(
                    "No linked Tot hosts. Link another Tot to view its projects and answer questions here.",
                    META,
                    c.secondary,
                ).w_full().wrap());
            } else {
                for host in &links.hosts {
                    let hid = host.id.clone();
                    let confirming = s.host_link_confirm_remove_id.as_deref() == Some(hid.as_str());
                    let hid_btn = hid.clone();
                    let status_text = if !host.available {
                        "Pair again"
                    } else if host.control {
                        "Control"
                    } else {
                        "Read only"
                    };
                    links_card = links_card.child(
                        row()
                            .key(format!("host-link-row-{}", host.id))
                            .w_full()
                            .gap(8.)
                            .items_center()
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
                                            .child(txt(&host.label, LABEL, c.text))
                                            .child(badge_pill(status_text, c.pill, c.secondary)),
                                    )
                                    .child(txt(&host.endpoint, META, c.muted)),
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
                            )),
                    );
                    if confirming {
                        let hid_go = host.id.clone();
                        links_card = links_card.child(confirm_bar(
                            &format!("host-link-remove-confirm-{}", host.id),
                            &format!("Remove linked Tot host \"{}\"?", host.label),
                            "Remove",
                            "Keep",
                            true,
                            busy,
                            c,
                            move |root: &mut S| write(root).host_link_confirm_remove_id = None,
                            move |root: &mut S| write(root).confirm_remove_host_link(hid_go.clone()),
                        ));
                    }
                }
            }

            links_card = links_card.child(el().w_full().h(1.).fill(c.edge_soft)).child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .child(input_field(
                        "host-link-input",
                        &s.host_link_input,
                        "Tot pairing link",
                        "Paste pairing link from another Tot host…",
                        c,
                        move |root: &mut S| &mut write(root).host_link_input,
                    ))
                    .child(primary_button(
                        "host-link-connect",
                        "Link host",
                        !can_manage || busy || s.host_link_input.text.trim().is_empty(),
                        c,
                        move |root: &mut S| write(root).submit_connect_host_link(),
                    )),
            );

            body = body.child(
                col()
                    .w_full()
                    .gap(8.)
                    .child(txt("LINKED TOT HOSTS", SECTION_TITLE, c.muted))
                    .child(card_box(links_card, c, 10.)),
            );
        }
    } else if loading || busy {
        body = body.child(txt("Loading host and device status…", BODY, c.secondary));
    }

    body
}

#[allow(clippy::too_many_arguments)]
fn host_network_card<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    host: &HostMachineInfo,
    can_manage_host: bool,
    remote_ready: bool,
    host_label: &str,
    busy: bool,
) -> El {
    let mut card = col()
        .key("host-network-card")
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .gap(8.)
                .items_center()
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
                                .child(txt(&host.name, LABEL, c.text))
                                .child(badge_pill(&host.platform, c.pill, c.secondary)),
                        )
                        .child(txt(&host.endpoint, META, c.muted)),
                ),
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
        return card_box(card, c, 10.);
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
                "Give Tot its own private address. No Tailscale installation is needed on this host."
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
                "Managed by this host’s existing network configuration.".to_owned()
            } else if !net_available {
                net.and_then(|n| n.error.clone()).unwrap_or_else(|| {
                    "Install Tailscale and sign in on this host to pair devices.".into()
                })
            } else {
                "Private HTTPS for your other Tailscale devices. Signing in to Tailscale alone does not expose Tot."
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
                    .child(txt("Private connection", LABEL, c.text))
                    .child(txt(&description, META, c.secondary).w_full().wrap()),
            )
            .child(toggle_pill(
                "network-tailscale-toggle",
                "Enable Tailscale HTTPS",
                net_enabled,
                busy || (!net_available && !net_enabled) || host.network_managed,
                c,
                move |root: &mut S| write(root).toggle_private_network(!net_enabled),
            )),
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
                                "Appears as a separate device on your tailnet (port 443). Changing the address requires pairing devices again.",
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
                            row()
                                .w_full()
                                .gap(8.)
                                .items_center()
                                .child(txt("HTTPS port", META, c.secondary))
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
                                    c.muted,
                                )),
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

    card_box(card, c, 10.)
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
                .child(txt("Turn on Tailscale HTTPS first", LABEL, c.text))
                .child(
                    txt(
                        "Pairing links work only over your tailnet. Once it’s on, pair your own Mac or iPhone with a one-time QR code or link.",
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
        .padding(10.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .gap(10.)
                .items_center()
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(4.)
                        .child(txt("Device name", META, c.secondary))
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
                        .child(txt("Access", META, c.secondary))
                        .child(
                            row()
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
                                ))
                                .child(secondary_button(
                                    "pairing-access-read".into(),
                                    "Read only",
                                    s.pairing_access == PairingAccessLevel::Read,
                                    busy,
                                    c,
                                    move |root: &mut S| {
                                        write(root).set_pairing_access(PairingAccessLevel::Read);
                                    },
                                )),
                        ),
                ),
        )
        .child(
            row()
                .w_full()
                .child(secondary_button(
                    "pairing-client-origin-toggle".into(),
                    if s.pairing_client_origin_open {
                        "Hide separate web client"
                    } else {
                        "Pairing a separate web client"
                    },
                    s.pairing_client_origin_open,
                    false,
                    c,
                    move |root: &mut S| {
                        let st = write(root);
                        st.pairing_client_origin_open = !st.pairing_client_origin_open;
                    },
                )),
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
                        "Leave blank for the Tot Mac/iPhone app or a browser opening this host.",
                        META,
                        c.muted,
                    )
                    .w_full()
                    .wrap(),
                ),
        );
    }

    let can_create = !busy && !s.pairing_label.text.trim().is_empty();

    if let Some(active) = &s.active_pairing {
        let expired = active.is_expired(now_ms);
        let mut details = col().grow(1.).shrink().min_w(0.).gap(8.).child(txt(
            if expired {
                "This pairing code expired"
            } else {
                "Scan or open this on your other device"
            },
            LABEL,
            c.text,
        ));

        if !expired {
            let link_to_copy = active.link.clone();
            let ttl_secs = active
                .payload
                .expires_at
                .saturating_sub(now_ms)
                .div_ceil(1000)
                .clamp(30, 600);
            let copy_btn = row()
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
                .focusable(true)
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
                    .gap(8.)
                    .items_center()
                    .child(
                        txt(&active.link, META, c.secondary)
                            .grow(1.)
                            .shrink()
                            .min_w(0.),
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
                            "Point your iPhone’s camera at the code, use Scan QR code in Tot on your Mac or iPhone, or paste the link there. Works once, over Tailscale, with no other approval; expires in {rem_min} min."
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
                        "New code",
                        !can_create,
                        c,
                        move |root: &mut S| write(root).create_or_replace_pairing_code(),
                    ))
                    .child(secondary_button(
                        "pairing-cancel-active".into(),
                        if expired { "Dismiss" } else { "Cancel" },
                        false,
                        busy,
                        c,
                        move |root: &mut S| write(root).cancel_active_pairing(),
                    )),
            );

        let mut body_row = row().key("pairing-active-display").w_full().gap(12.);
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
        panel = panel.child(body_row);
    } else {
        panel = panel.child(
            row().w_full().child(primary_button(
                "pairing-create-code",
                "Create pairing code",
                !can_create,
                c,
                move |root: &mut S| write(root).create_or_replace_pairing_code(),
            )),
        );
    }

    well_box(panel, c, 8.)
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------

fn client_self_update_section<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    use super::self_update::{ClientUpdatePhase, ErrorContext};

    let env = &s.client_update_env;
    let phase = &s.client_update_phase;
    let can_read = s.client.scopes().can_read;
    // Cached results stay visible during a re-check, but nothing acts on them until it lands.
    let checking = s.update_check_pending();
    let mut section = col().w_full().gap(8.);
    let heading = if s.coordinates_local_host() {
        format!("{} · v{}", s.host_display_name(), env.app_version)
    } else {
        format!("This desktop · v{}", env.app_version)
    };
    let (status_line, is_error) = match phase {
        ClientUpdatePhase::Idle => {
            if let Some(notice) = &s.client_update_last_notice {
                (notice.clone(), false)
            } else {
                (
                    "Check for updates through your connected Tot host.".to_owned(),
                    false,
                )
            }
        }
        ClientUpdatePhase::Checking => (
            "Checking your Tot host for desktop updates…".to_owned(),
            false,
        ),
        ClientUpdatePhase::Current { .. } => (
            "Up to date".into(),
            false,
        ),
        ClientUpdatePhase::Available { offer, .. } => {
            if let Some(reason) = &env.manual_reason {
                (
                    format!("Version v{} is available. {reason}", offer.version),
                    false,
                )
            } else {
                (
                    format!(
                        "Version {} is available.",
                        offer.version
                    ),
                    false,
                )
            }
        }
        ClientUpdatePhase::Downloading {
            offer,
            progress,
            stage,
        } => (
            format!(
                "Version {} · {} · {}%",
                offer.version,
                stage.label(),
                progress
            ),
            false,
        ),
        ClientUpdatePhase::Ready { offer, .. } => (
            format!("Version {} is ready to install.", offer.version),
            false,
        ),
        ClientUpdatePhase::Installing { version } => (
            format!("Applying v{version} and relaunching Tot…"),
            false,
        ),
        ClientUpdatePhase::Error {
            context, message, ..
        } if super::fleet::disconnected(message) => (s.reconnect_message().to_owned(), false),
        ClientUpdatePhase::Error { context, message, .. } => (format!("{}: {message}", context.prefix()), true),
    };

    let mut header_row = row()
        .w_full()
        .gap(10.)
        .items_center()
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
                        .child(txt(&heading, LABEL, c.text)),
                )
                .child(
                    txt(&status_line, META, if is_error { c.error } else { c.secondary })
                        .w_full()
                        .wrap(),
                ),
        );

    // Explicit primary action control: never auto-downloads or auto-installs.
    match phase {
        ClientUpdatePhase::Available { offer, .. } if !s.fleet_busy() && s.fleet.confirm.is_none() => {
            if env.manual_reason.is_some() {
                header_row = header_row.child(external_url_button(
                    "client-updates-open-release".into(),
                    "Open release",
                    &offer.release_url,
                    c,
                    move |root: &mut S, res| write(root).record_settings_url_open(res),
                ));
            } else {
                header_row = header_row.child(primary_button(
                    "client-updates-download",
                    "Download update",
                    !can_read || checking,
                    c,
                    move |root: &mut S| write(root).request_client_update_download(),
                ));
            }
        }
        ClientUpdatePhase::Ready { .. } if !s.client_update_confirm_install && s.fleet.confirm.is_none() && !s.fleet_busy() => {
            header_row = header_row.child(primary_button("client-updates-install", "Install & relaunch", checking, c,
                move |root: &mut S| { let s = write(root); s.client_update_confirm_install = !s.update_check_pending(); }));
        }
        ClientUpdatePhase::Error {
            context: ErrorContext::Download,
            retained_offer: Some(_),
            ..
        } if env.manual_reason.is_none() => {
            header_row = header_row.child(primary_button(
                "client-updates-retry-download",
                "Retry download",
                !can_read || checking,
                c,
                move |root: &mut S| write(root).request_client_update_download(),
            ));
        }
        ClientUpdatePhase::Error {
            context: ErrorContext::Install,
            retained_staged: Some(_),
            ..
        } if !s.client_update_confirm_install => {
            header_row = header_row.child(primary_button(
                "client-updates-retry-install", "Retry install", checking,
                c,
                move |root: &mut S| {
                    let s = write(root);
                    s.client_update_confirm_install = !s.update_check_pending();
                },
            ));
        }
        _ => {}
    }

    let mut card = col()
        .key("client-updates-card")
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(header_row);

    // Visual progress bar while downloading/verifying/unpacking.
    if let ClientUpdatePhase::Downloading { progress, .. } = phase {
        let pct = (*progress as f32).clamp(0., 100.);
        card = card.child(
            row()
                .key("client-updates-progress-track")
                .w_full()
                .h(6.)
                .radius(3.)
                .fill(c.pill)
                .child(
                    el().key("client-updates-progress-bar")
                        .h(6.)
                        .radius(3.)
                        .fill(c.accent)
                        .grow(pct)
                        .shrink(),
                )
                .child(el().grow((100. - pct).max(0.)).shrink()),
        );
    }

    // Explicit install confirmation bar (preserves user control before quit & swap).
    let confirm_version = match phase {
        ClientUpdatePhase::Ready { staged, .. } => Some(staged.version.as_str()),
        ClientUpdatePhase::Error {
            context: ErrorContext::Install,
            retained_staged: Some(staged),
            ..
        } => Some(staged.version.as_str()),
        _ => None,
    };
    if s.client_update_confirm_install
        && let Some(ver) = confirm_version
    {
        card = card.child(confirm_bar(
            "client-updates-install-confirm",
            &format!(
                "Install version {ver} and reopen Tot on this computer?"
            ),
            "Install & relaunch",
            "Cancel",
            false,
            false,
            c,
            move |root: &mut S| write(root).client_update_confirm_install = false,
            move |root: &mut S| write(root).confirm_client_update_install(),
        ));
    }

    // Release notes when an offer is active.
    let offer_for_notes = match phase {
        ClientUpdatePhase::Available { offer, .. }
        | ClientUpdatePhase::Downloading { offer, .. }
        | ClientUpdatePhase::Ready { offer, .. } => Some(offer),
        ClientUpdatePhase::Error {
            retained_offer: Some(offer),
            ..
        } => Some(offer),
        _ => None,
    };
    if let Some(offer) = offer_for_notes
        && let Some(notes) = &offer.notes
    {
        card = card.child(secondary_button("client-updates-notes".into(),
            &format!("What’s new in {}", offer.version), s.fleet.notes_open, false, c,
            move |root: &mut S| { let state = write(root); state.fleet.notes_open = !state.fleet.notes_open; }));
        if s.fleet.notes_open {
            let mut items = col().w_full().gap(5.).padding(10.);
            for item in &notes.items {
                items = items.child(txt(item, META, c.secondary).w_full().wrap());
            }
            card = card.child(well_box(items, c, 8.));
        }
    }

    section = section.child(card_box(card, c, 10.));
    section
}

pub fn settings_updates_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_manage = s.client.scopes().can_manage_limits;
    let checking = s.update_check_pending();
    let mutating = s.mutation.is_pending();
    let busy = checking || mutating;

    let plan = s.update_plan();
    let confirming = s.fleet.confirm.is_some() || s.client_update_confirm_install;
    let working = s.fleet_busy();
    let mut actions = row().w_full().gap(8.).items_center().child(el().grow(1.))
        .child(secondary_button("client-updates-check".into(), if busy { "Checking…" } else { "Check for updates" },
            false, busy || working || confirming || !s.scopes().can_read, c, move |root: &mut S| write(root).refresh_update_page())
            .min_w(128.));
    if plan.count() > 1 && !confirming {
        let all = plan.clone();
        actions = actions.child(primary_button("updates-all", "Update all", working || checking, c,
            move |root: &mut S| { let s = write(root); if !s.update_check_pending() { s.fleet.confirm = Some(all.clone()); } }));
    }
    body = body.child(actions);
    if let Some(pending) = &s.fleet.confirm {
        let local_hosted = s.coordinates_local_host();
        let mut lines = Vec::new();
        if local_hosted && let Some(v) = &pending.desktop {
            lines.push(format!("This desktop & host · v{v} (restarts first)"));
        }
        for target in &pending.hosts {
            let suffix = if target.peer.is_none() && (pending.hosts.len() > 1 || pending.desktop.is_some()) {
                " (updates first)"
            } else if target.peer.is_some() && (pending.hosts.iter().any(|h| h.peer.is_none()) || (local_hosted && pending.desktop.is_some())) {
                " (after host recovers)"
            } else {
                ""
            };
            lines.push(format!("{} · v{}{suffix}", target.name, target.version));
        }
        if !local_hosted && let Some(v) = &pending.desktop {
            let suffix = if !pending.hosts.is_empty() { " (restarts last)" } else { "" };
            lines.push(format!("This desktop · v{v}{suffix}"));
        }
        let targets = lines.join("\n");
        let prompt = format!(
            "Update and restart these devices?\n{targets}\n{}",
            super::fleet::NO_REMOTE_CLIENT_CONTROLLER_NOTE
        );
        body = body.child(confirm_bar("updates-install", &prompt,
            "Update and restart", "Cancel", false, working, c,
            move |root: &mut S| write(root).fleet.confirm = None, move |root: &mut S| write(root).confirm_plan()));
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
        run_box = run_box.child(txt(heading, LABEL, c.text));
        if let Some(host) = &run.connected_host {
            let line = match &host.status {
                super::fleet::StepStatus::Waiting => format!("{} · Waiting", host.target.name),
                super::fleet::StepStatus::Starting => format!("{} · Starting…", host.target.name),
                super::fleet::StepStatus::Running { detail, .. } => format!("{} · {detail}", host.target.name),
                super::fleet::StepStatus::Done => format!("{} · Updated to v{}", host.target.name, host.target.version),
                super::fleet::StepStatus::Failed(err) => format!("{} · Failed: {err}", host.target.name),
            };
            run_box = run_box.child(
                txt(&line, META, if host.status.is_failed() { c.error } else { c.secondary })
                    .w_full()
                    .wrap(),
            );
        }
        for peer in &run.peers {
            let line = match &peer.status {
                super::fleet::StepStatus::Waiting => format!("{} · Waiting for hosting computer", peer.target.name),
                super::fleet::StepStatus::Starting => format!("{} · Starting…", peer.target.name),
                super::fleet::StepStatus::Running { detail, .. } => format!("{} · {detail}", peer.target.name),
                super::fleet::StepStatus::Done => format!("{} · Updated to v{}", peer.target.name, peer.target.version),
                super::fleet::StepStatus::Failed(err) => format!("{} · Failed: {err}", peer.target.name),
            };
            run_box = run_box.child(
                txt(&line, META, if peer.status.is_failed() { c.error } else { c.secondary })
                    .w_full()
                    .wrap(),
            );
        }
        if let Some(desktop) = &run.desktop {
            let name = if desktop.coordinates_local_host { "This desktop & host" } else { "This desktop" };
            let line = match &desktop.status {
                super::fleet::StepStatus::Waiting => format!("{name} · Waiting"),
                super::fleet::StepStatus::Starting => format!("{name} · Starting…"),
                super::fleet::StepStatus::Running { detail, .. } => format!("{name} · {detail}"),
                super::fleet::StepStatus::Done => format!("{name} · Updated to v{}", desktop.version),
                super::fleet::StepStatus::Failed(err) => format!("{name} · Failed: {err}"),
            };
            run_box = run_box.child(
                txt(&line, META, if desktop.status.is_failed() { c.error } else { c.secondary })
                    .w_full()
                    .wrap(),
            );
        }
        if !run.is_active() {
            let mut run_actions = row().w_full().gap(8.).justify_end();
            if run.has_failures() {
                run_actions = run_actions.child(primary_button(
                    "updates-fleet-retry",
                    "Retry failed",
                    false,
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
        body = body.child(card_box(run_box, c, 10.));
    }
    let delegated_local = s.delegated_to_local_host();
    let local_hosted = s.coordinates_local_host();
    let host_name = s.host_display_name();
    if let Some(msg) = &s.fleet.feedback { body = body.child(banner(msg, true, c)); }
    // When a background hosting desktop on this exact computer owns the updater, do not show
    // a duplicate "This desktop" card that would race it; show one unified card for this computer.
    if !delegated_local {
        body = body.child(client_self_update_section(s, write, c));
    }
    let local = s.updates_data.as_ref().and_then(|d| d.host_update.as_ref());
    let next = s.updates_data.as_ref().and_then(|d| d.release_check.as_ref()).filter(|r| r.available).and_then(|r| r.version.as_deref());
    let render_host = |name: &str, key: &str, status: Option<&super::models::HostUpdateView>, next: Option<&str>, error: Option<&str>, target: Option<&super::fleet::Target>, read_only: bool| {
        let heading = status.map_or_else(|| name.to_owned(), |v| format!("{name} · v{}", v.backend_version));
        let app_ver = s.client_update_env.app_version.as_str();
        let message = if let Some(err) = error {
            if super::fleet::disconnected(err) && key == "updates-start-host" { s.reconnect_message().to_owned() }
            else { err.to_owned() }
        } else if let Some(view) = status {
            if let Some(r) = view.request.as_ref().filter(|_| view.updating()) {
                format!("Updating to {} · {}{}", r.version, r.phase,
                    r.progress.map(|p| format!(" · {p:.0}%")).unwrap_or_default())
            } else if let Some(r) = view.request.as_ref().filter(|r| r.phase == "error") {
                r.error.clone().unwrap_or_else(|| "Update failed. Try again.".into())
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
                else { format!("Version {v} is available.") }
            } else if key == "updates-start-host" && delegated_local && !view.backend_version.is_empty() && view.backend_version != app_ver {
                format!("Host updated to v{}. Reopen Tot to switch this window from v{app_ver}.", view.backend_version)
            } else if key == "updates-start-host" && s.updates_data.as_ref().is_none_or(|d| d.release_check.is_none()) {
                "Couldn’t check for a newer version.".into()
            } else { "Up to date".into() }
        } else { "Checking…".into() };
        let mut top = row().w_full().gap(10.).items_center()
            .child(col().grow(1.).min_w(0.).gap(3.).child(txt(&heading, LABEL, c.text)).child(txt(&message, META, c.secondary).w_full().wrap()));
        if let Some(t) = target && !confirming {
            let one = super::fleet::Plan { desktop: None, hosts: vec![t.clone()], ..Default::default() };
            top = top.child(primary_button(key, "Update", working || checking, c,
                move |root: &mut S| { let s = write(root); if !s.update_check_pending() { s.fleet.confirm = Some(one.clone()); } }));
        }
        let mut card = col().w_full().padding(12.).gap(10.).child(top);
        if key == "updates-start-host" && delegated_local {
            let offer_for_notes = match &s.client_update_phase {
                super::self_update::ClientUpdatePhase::Available { offer, .. }
                | super::self_update::ClientUpdatePhase::Downloading { offer, .. }
                | super::self_update::ClientUpdatePhase::Ready { offer, .. } => Some(offer),
                super::self_update::ClientUpdatePhase::Error { retained_offer: Some(offer), .. } => Some(offer),
                _ => None,
            };
            if let Some(offer) = offer_for_notes && let Some(notes) = &offer.notes {
                card = card.child(secondary_button("client-updates-notes".into(),
                    &format!("What’s new in {}", offer.version), s.fleet.notes_open, false, c,
                    move |root: &mut S| { let state = write(root); state.fleet.notes_open = !state.fleet.notes_open; }));
                if s.fleet.notes_open {
                    let mut items = col().w_full().gap(5.).padding(10.);
                    for item in &notes.items {
                        items = items.child(txt(item, META, c.secondary).w_full().wrap());
                    }
                    card = card.child(well_box(items, c, 8.));
                }
            }
        }
        card_box(card, c, 10.)
    };
    let host_target = plan.hosts.iter().find(|t| t.peer.is_none());
    // This desktop runs the host itself: the desktop card above already names this computer and
    // its version, so a second identical card appears only when the host has its own news.
    let host_news = s.fleet.host_read_error.is_some()
        || host_target.is_some()
        || local.is_some_and(|v| v.updating() || v.request.as_ref().is_some_and(|r| r.phase == "error"));
    if delegated_local || !local_hosted || host_news {
        body = body.child(render_host(&host_name, "updates-start-host", local, next, s.fleet.host_read_error.as_deref(), host_target, !can_manage).key("updates-host-card"));
    }
    if let Some(err) = &s.fleet.peers_error { body = body.child(txt(err, META, c.secondary)); }
    for peer in &s.fleet.peers {
        let target = plan.hosts.iter().find(|t| t.peer.as_ref() == Some(&peer.id));
        body = body.child(render_host(&peer.label, &format!("update-peer-{}", peer.id), peer.status.as_ref(), peer.version.as_deref(), peer.error.as_deref(), target, !peer.control));
    }
    if let Some(data) = &s.updates_data {
        if let Some(policy) = &data.policy {
            let enabled = policy.enabled;
            let inst_id = policy.instance_id.clone();
            let desc = policy.reason.as_deref().unwrap_or(
                "Automatically resume active threads after the hosting computer finishes an update.",
            );
            body = body.child(
                col()
                    .w_full()
                    .gap(8.)
                    .child(txt("UPDATE RECOVERY", SECTION_TITLE, c.muted))
                    .child(card_box(
                        row()
                            .w_full()
                            .padding(12.)
                            .gap(10.)
                            .items_center()
                            .child(
                                col()
                                    .grow(1.)
                                    .shrink()
                                    .min_w(0.)
                                    .gap(2.)
                                    .child(txt("Continue threads after host update", LABEL, c.text))
                                    .child(txt(desc, META, c.secondary).w_full().wrap()),
                            )
                            .child(toggle_pill(
                                "updates-recovery-toggle",
                                "Continue threads after host update",
                                enabled,
                                !can_manage || mutating || !policy.available,
                                c,
                                move |root: &mut S| {
                                    write(root).toggle_host_update_policy(inst_id.clone(), !enabled);
                                },
                            )),
                        c,
                        10.,
                    )),
            );
        }
    } else if busy {
        body = body.child(txt("Reading host update status…", BODY, c.secondary));
    }

    body
}
