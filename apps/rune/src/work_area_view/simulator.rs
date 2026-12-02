use super::*;
use crate::work_area::{SimulatorTab, simulator_key};
use rune::{Key, KeyEvent};
use serde_json::json;

pub fn remote_simulator_view<S: 'static>(
    tab: u64,
    sim: &SimulatorTab,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let remote = &sim.remote;
    let Some(host) = &remote.host else {
        return el();
    };
    let live_screen = remote.session.is_some() && !remote.setup;
    let setup = !live_screen;
    let enabled = host.host_status != "disabled";
    let busy = remote.setting_up || sim.loading;
    let can_control = host.can_control && !busy;
    let title = if live_screen {
        sim.selected().map_or("iOS Simulator", |d| &d.name)
    } else {
        "iOS Simulator"
    };
    let mut bar = row()
        .w_full()
        .px(10.)
        .py(7.)
        .gap(6.)
        .items_center()
        .flex_wrap()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(icon(&ICON_PHONE, 15.).color(c.secondary))
        .child(txt(title, LABEL, c.text).grow(1.).min_w(0.));
    if remote.session.is_some() {
        bar = bar.child(chip_button(
            "simulator-native-setup",
            if setup { "Back to screen" } else { "Setup" },
            setup,
            c,
            move |s: &mut S| get_mut(s).simulator_setup(tab, !setup),
        ));
    }
    let mut body = col().w_full().grow(1.).min_h(0.).gap(8.).padding(10.);
    if let Some(error) = &sim.action_error {
        body = body.child(txt(error, META, c.error).role("alert"));
    }
    if !host.can_control {
        body = body.child(txt("This connection can see registered simulators but does not have permission to control them.", BODY, c.muted));
    }
    if setup {
        body = body.scroll(ScrollSpec::default());
        if !enabled {
            body = body
                .child(txt(
                    "Use Xcode on a Mac registered with your Tot host.",
                    BODY,
                    c.muted,
                ))
                .child(action_button(
                    "simulator-native-enable",
                    "Enable simulators",
                    can_control,
                    true,
                    c,
                    move |s: &mut S| {
                        get_mut(s).simulator_remote_action(
                            tab,
                            json!({"action":"configure","enabled":true}),
                        )
                    },
                ));
        } else {
            body = body.child(
                row()
                    .w_full()
                    .gap(6.)
                    .items_center()
                    .flex_wrap()
                    .child(action_button(
                        "simulator-native-refresh",
                        if busy {
                            "Checking Macs…"
                        } else {
                            "Refresh devices"
                        },
                        can_control,
                        false,
                        c,
                        move |s: &mut S| {
                            get_mut(s).simulator_remote_action(tab, json!({"action":"discover"}))
                        },
                    ))
                    .child(action_button(
                        "simulator-native-open",
                        "Open",
                        can_control && sim.selected().is_some() && remote.session.is_none(),
                        true,
                        c,
                        move |s: &mut S| get_mut(s).simulator_open_remote(tab),
                    )),
            );
            if let Some(notice) = &sim.notice {
                body = body.child(txt(notice, META, c.muted));
            }
            if host.hosts.is_empty() {
                body = body.child(txt(
                    "No Mac is registered with this Tot host.",
                    BODY,
                    c.muted,
                ));
            } else if sim.devices.is_empty() {
                body = body.child(txt(
                    "No iOS simulators reported by the registered Macs.",
                    BODY,
                    c.muted,
                ));
            }
            for dev in &sim.devices {
                let id = simulator_key(dev);
                let key = format!("sim-native-device-{id}");
                let selected = sim.selected_device_id.as_deref() == Some(id.as_str());
                let host_label = host
                    .hosts
                    .iter()
                    .find(|host| host.id == dev.host_id)
                    .map_or(dev.host_id.as_str(), |host| &host.label);
                body = body.child(chip_button(
                    &key,
                    &format!("{} · {} · {host_label}", dev.name, dev.runtime),
                    selected,
                    c,
                    move |s: &mut S| get_mut(s).select_simulator_device(tab, &id),
                ));
            }
            if sim.devices.is_empty() {
                for mac in &host.hosts {
                    let id = mac.id.clone();
                    let installing = host
                        .ios_runtime_setup
                        .as_ref()
                        .and_then(|setup| setup.get(&id))
                        .is_some_and(|status| status == "installing");
                    body = body.child(action_button(
                        &format!("sim-install-{id}"),
                        &format!("Install iOS runtime on {}", mac.label),
                        can_control && !installing,
                        false,
                        c,
                        move |s: &mut S| {
                            get_mut(s).simulator_remote_action(
                                tab,
                                json!({"action":"install","hostId":id}),
                            )
                        },
                    ));
                }
            }
            let enable_agents = !host.agent_access_enabled;
            body = body.child(action_button(
                "simulator-agent-access",
                if enable_agents {
                    "Allow agent access to simulators"
                } else {
                    "Turn off agent access"
                },
                can_control,
                false,
                c,
                move |s: &mut S| {
                    get_mut(s).simulator_remote_action(
                        tab,
                        json!({"action":"configure","agentAccessEnabled":enable_agents}),
                    )
                },
            ));
        }
        if host.can_control {
            let host_ready = !remote.mac_host.text.trim().is_empty();
            let user_ready = remote.mac_alias || !remote.mac_user.text.trim().is_empty();
            let field = |username| {
                let (id, text, title) = if username {
                    ("simulator-mac-user", &remote.mac_user, "Mac username")
                } else {
                    (
                        "simulator-mac-host",
                        &remote.mac_host,
                        if remote.mac_alias {
                            "SSH alias"
                        } else {
                            "Mac Tailscale hostname"
                        },
                    )
                };
                text_input(text, BODY)
                    .key(id)
                    .w_full()
                    .h(30.)
                    .px(8.)
                    .radius(6.)
                    .fill(c.search)
                    .single_line()
                    .label(title)
                    .placeholder(title, c.muted)
                    .color(c.text)
                    .on_edit(move |s: &mut S| get_mut(s).simulator_mac_input(tab, username))
            };
            let mut mac = col().key("simulator-connect-mac").w_full().max_w(420.).gap(6.).padding(10.)
                .border(1., c.edge_soft).radius(9.)
                .child(txt("Connect a Mac over Tailscale", LABEL, c.text))
                .child(txt("The Tot host must be able to reach the Mac over SSH. Enable Remote Login and set up Xcode on the Mac.", META, c.muted))
                .child(chip_button("simulator-use-alias", "Use an SSH alias", remote.mac_alias, c,
                    move |s: &mut S| get_mut(s).simulator_use_alias(tab)))
                .child(field(false));
            if !remote.mac_alias {
                mac = mac.child(field(true));
            }
            body = body.child(mac.child(action_button(
                "simulator-mac-connect",
                if busy {
                    "Checking connection…"
                } else {
                    "Test & connect"
                },
                can_control && host_ready && user_ready,
                false,
                c,
                move |s: &mut S| get_mut(s).simulator_connect_mac(tab),
            )));
        }
    } else {
        if let Some(error) = &remote.stream_error {
            body = body.child(txt(format!("{error} Reconnecting…"), META, c.muted).role("status"));
        }
        let screen = if let Some(image) = &remote.screen {
            let [w, h] = image.size().unwrap_or([390, 844]);
            let aspect = w.max(1) as f32 / h.max(1) as f32;
            let mut view = el()
                .key("simulator-live-screen")
                .w_full()
                .max_w(if aspect > 1. { 720. } else { 420. })
                .grow(1.)
                .min_h(120.)
                .radius(10.)
                .pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
                .label("Live iOS simulator screen");
            if host.can_control && remote.stream_error.is_none() {
                view = view
                    .focusable(true)
                    .cursor(Cursor::Pointer)
                    .on_drag(move |s: &mut S, drag, _| {
                        get_mut(s).simulator_touch(tab, drag, aspect)
                    })
                    .on_key(move |s: &mut S, event, _| {
                        let Some(usage) = hid_usage(event) else {
                            return false;
                        };
                        let wa = get_mut(s);
                        if event.mods.shift {
                            wa.simulator_input(
                                tab,
                                json!({ "type":"key","phase":"down","usage":225 }),
                            );
                        }
                        wa.simulator_input(
                            tab,
                            json!({ "type":"key","phase":"down","usage":usage }),
                        );
                        wa.simulator_input(tab, json!({ "type":"key","phase":"up","usage":usage }));
                        if event.mods.shift {
                            wa.simulator_input(
                                tab,
                                json!({ "type":"key","phase":"up","usage":225 }),
                            );
                        }
                        true
                    });
            }
            view
        } else {
            el().w_full()
                .grow(1.)
                .min_h(120.)
                .center()
                .child(txt("Connecting to the Mac screen…", BODY, c.muted).role("status"))
        };
        body = body.child(
            col()
                .w_full()
                .grow(1.)
                .min_h(0.)
                .items_center()
                .child(screen),
        );
        body = body.child(
            row()
                .w_full()
                .gap(6.)
                .items_center()
                .flex_wrap()
                .child(action_button(
                    "simulator-home",
                    "Home",
                    can_control && remote.screen.is_some(),
                    false,
                    c,
                    move |s: &mut S| get_mut(s).simulator_input(tab, json!({"type":"home"})),
                ))
                .child(action_button(
                    "simulator-rotate",
                    "Rotate",
                    can_control && remote.screen.is_some(),
                    false,
                    c,
                    move |s: &mut S| get_mut(s).simulator_input(tab, json!({"type":"rotate"})),
                ))
                .child(action_button(
                    "sim-screenshot",
                    if sim.screenshot_loading {
                        "Capturing…"
                    } else {
                        "Screenshot"
                    },
                    !sim.screenshot_loading,
                    false,
                    c,
                    move |s: &mut S| get_mut(s).capture_simulator_screenshot(tab),
                ))
                .child(action_button(
                    "simulator-native-close",
                    "Close session",
                    can_control,
                    false,
                    c,
                    move |s: &mut S| get_mut(s).simulator_close_remote(tab),
                )),
        );
        if let Some(notice) = &sim.action_status {
            body = body.child(txt(notice, META, c.muted).role("status"));
        }
        if let Some(pixels) = &sim.screenshot {
            body = body.child(
                row()
                    .w_full()
                    .gap(8.)
                    .items_center()
                    .child(
                        el().size(52., 80.)
                            .pixels_fit(pixels, rune::SurfaceFit::Fit)
                            .label("Latest capture"),
                    )
                    .child(chip_button(
                        "simulator-attach-capture",
                        "Attach screenshot to chat",
                        false,
                        c,
                        move |s: &mut S| get_mut(s).attach_simulator_capture(tab),
                    )),
            );
        }
    }
    col()
        .key("simulator-surface")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(bar)
        .child(body)
}

fn hid_usage(event: &KeyEvent) -> Option<u8> {
    if event.mods.cmd || event.mods.ctrl || event.mods.alt {
        return None;
    }
    match &event.key {
        Key::Text(text) if text.len() == 1 => {
            let character = text.as_bytes()[0].to_ascii_lowercase();
            Some(match character {
                b'a'..=b'z' => character - b'a' + 4,
                b'1'..=b'9' => character - b'1' + 30,
                b'0' | b')' => 39,
                b'!' => 30,
                b'@' => 31,
                b'#' => 32,
                b'$' => 33,
                b'%' => 34,
                b'^' => 35,
                b'&' => 36,
                b'*' => 37,
                b'(' => 38,
                b' ' => 44,
                b'-' | b'_' => 45,
                b'=' | b'+' => 46,
                b'[' | b'{' => 47,
                b']' | b'}' => 48,
                b'\\' | b'|' => 49,
                b';' | b':' => 51,
                b'\'' | b'"' => 52,
                b'`' | b'~' => 53,
                b',' | b'<' => 54,
                b'.' | b'>' => 55,
                b'/' | b'?' => 56,
                _ => return None,
            })
        }
        Key::Enter => Some(40),
        Key::Backspace => Some(42),
        Key::Delete => Some(76),
        Key::Right => Some(79),
        Key::Left => Some(80),
        Key::Down => Some(81),
        Key::Up => Some(82),
        // Leave Tab and Escape to native accessibility focus and the Work area close.
        _ => None,
    }
}
