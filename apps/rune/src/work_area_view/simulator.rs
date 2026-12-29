use super::*;
use crate::{
    desktop_surfaces::ui::{badge_pill, card_box, segment, segment_track, toggle_pill, well_box},
    work_area::{SimulatorTab, simulator_key},
    work_area_client::{SimulatorDevice, SimulatorHostState},
    work_area_simulator::{SetupStage, error_hint, setup_stage},
};
use rune::{Key, KeyEvent};
use serde_json::json;

/// Widest column for setup copy, so lines stay readable in a maximised Work area.
const COLUMN_W: f32 = 560.;

fn para(value: impl Into<String>, font: TextStyle, color: Color) -> El {
    txt(value, font, color).w_full().wrap()
}

fn heading(value: &str, c: &ThemeColors) -> El {
    txt(value, SECTION, c.muted).w_full()
}

/// A raised group inside the panel, as Settings draws its sections.
fn group(key: &str, c: &ThemeColors) -> El {
    card_box(col().key(key).w_full().gap(8.).padding(14.), c, 10.)
}

/// Two-step progress, as T3 shows while it opens a device and then connects video.
fn steps(stage: usize, c: &ThemeColors) -> El {
    let bar = |on: bool| el().h(3.).grow(1.).radius(2.).fill(if on { c.secondary } else { c.edge_soft });
    row()
        .w(96.)
        .gap(4.)
        .label(if stage == 1 { "Step 1 of 2: open simulator" } else { "Step 2 of 2: connect screen" })
        .child(bar(true))
        .child(bar(stage == 2))
}

/// Centered status for work the panel is waiting on. Screen readers hear it as a status.
pub(super) fn waiting(key: &str, title: &str, detail: &str, message: &str, stage: Option<usize>, c: &ThemeColors) -> El {
    let mut node = col()
        .key(key)
        .w_full()
        .max_w(360.)
        .gap(10.)
        .py(28.)
        .items_center()
        .role("status")
        .label(format!("{title}. {message}"))
        .child(
            well_box(el().size(44., 44.).center(), c, 12.)
                .child(icon(&ICON_PHONE, 20.).color(c.secondary)),
        )
        .child(
            col()
                .w_full()
                .gap(2.)
                .child(txt(title, LABEL, c.text).w_full().wrap().align(rune::Align::Center))
                .children((!detail.is_empty()).then(|| {
                    txt(detail, META, c.muted).w_full().wrap().align(rune::Align::Center)
                })),
        );
    node = node.child(txt(message, META, c.secondary).w_full().wrap().align(rune::Align::Center));
    if let Some(stage) = stage {
        node = node.child(steps(stage, c));
    }
    node
}

fn status_badge(stage: &SetupStage, live: Option<bool>, c: &ThemeColors) -> El {
    let (label, bg, fg) = match stage {
        _ if live == Some(true) => ("Live", c.working_bg, c.working),
        _ if live == Some(false) => ("Connecting", c.paused_bg, c.paused),
        SetupStage::Ready => ("Ready", c.working_bg, c.working),
        SetupStage::Busy(_) => ("Starting", c.paused_bg, c.paused),
        SetupStage::Off => ("Off", c.pill, c.secondary),
        SetupStage::Failed(_) => ("Needs attention", c.waiting_bg, c.waiting),
        SetupStage::NeedsMac(_) => ("Set up", c.pill, c.secondary),
        SetupStage::NoSimulators => ("No simulators", c.pill, c.secondary),
    };
    badge_pill(label, bg, fg).key("simulator-status").role("status").label(format!("Simulators: {label}"))
}

fn mac_label<'a>(host: &'a SimulatorHostState, device: &'a SimulatorDevice) -> &'a str {
    host.hosts
        .iter()
        .find(|mac| mac.id == device.host_id)
        .map_or(device.host_id.as_str(), |mac| &mac.label)
}

fn running(device: &SimulatorDevice) -> bool {
    device.state == "Booted"
}

/// The host's error stays word for word, with a next step when Tot recognises the cause.
fn error_notice<S: 'static>(
    tab: u64,
    error: &str,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let mut copy = col().grow(1.).min_w(0.).gap(3.).child(para(error, META, c.waiting));
    if let Some(hint) = error_hint(error) {
        copy = copy.child(para(hint, META, c.text));
    }
    row()
        .key("simulator-error")
        .w_full()
        .gap(8.)
        .padding(10.)
        .items_start()
        .radius(9.)
        .continuous_corners()
        .fill(c.waiting_bg)
        .border(1., c.waiting.alpha(0.28))
        .role("alert")
        .label(error)
        .child(copy)
        .child(header_action(
            "simulator-error-dismiss",
            "Dismiss simulator error",
            "Dismiss".into(),
            &ICON_CLOSE,
            None,
            22.,
            c,
            move |s: &mut S, _| get_mut(s).dismiss_simulator_error(tab),
        ))
}

fn device_row<S: 'static>(
    tab: u64,
    device: &SimulatorDevice,
    host: &SimulatorHostState,
    selected: bool,
    enabled: bool,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let id = simulator_key(device);
    let state = if running(device) { "Running" } else { "Stopped" };
    let meta = format!("{} · {} · {state}", mac_label(host, device), device.runtime);
    let mut item = row()
        .key(format!("sim-native-device-{id}"))
        .w_full()
        .min_h(44.)
        .px(10.)
        .py(6.)
        .gap(10.)
        .items_center()
        .radius(7.)
        .continuous_corners()
        .role("radio")
        .label(format!("{}, {meta}", device.name))
        .checked(selected)
        .focusable(enabled)
        .disabled(!enabled)
        .child(
            el().size(28., 28.)
                .center()
                .radius(7.)
                .border(1., c.edge_soft)
                .child(icon(&ICON_PHONE, 14.).color(if selected { c.text } else { c.secondary })),
        )
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .child(txt(&device.name, LABEL, c.text).single_line())
                .child(txt(meta, META, c.muted).single_line()),
        );
    if selected {
        item = crate::desktop_surfaces::ui::lifted(
            item.child(badge_pill("Default", c.pill, c.secondary))
                .child(icon(&crate::icons::CHECK, 12.).color(c.text)),
            c,
        );
    } else if enabled {
        item = item.hover_fill(c.well_hover).focus_fill(c.well_hover);
    }
    if enabled {
        item = item.cursor(Cursor::Pointer).on_press(move |s: &mut S| get_mut(s).select_simulator_device(tab, &id));
    }
    item
}

/// First-time setup and connection: turn simulators on, connect a Mac, pick a default device.
fn setup_view<S: 'static>(
    tab: u64,
    sim: &SimulatorTab,
    host: &SimulatorHostState,
    stage: &SetupStage,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let remote = &sim.remote;
    let busy = remote.setting_up || sim.loading;
    let can_control = host.can_control && !busy;
    let mut body = col().w_full().max_w(COLUMN_W).gap(12.);
    let refresh = |label: &str| {
        action_button(
            "simulator-native-refresh",
            if remote.pending == Some("discover") { "Checking Macs…" } else { label },
            can_control,
            false,
            c,
            move |s: &mut S| get_mut(s).simulator_remote_action(tab, json!({"action":"discover"})),
        )
    };
    let capable = host.hosts.iter().any(|mac| mac.ios().is_none_or(|ios| ios.available));

    if remote.pending == Some("open") && sim.selected().is_none() {
        return body.child(waiting("device-attaching", "Opening device", "", "Connecting to the screen…", Some(1), c));
    }
    if remote.pending == Some("open")
        && let Some(device) = sim.selected()
    {
        let message = if running(device) {
            "Opening the simulator…"
        } else {
            "Starting the simulator. This can take a minute."
        };
        let detail = format!("{} · {}", mac_label(host, device), device.runtime);
        return body.child(waiting("simulator-opening", &device.name, &detail, message, Some(1), c));
    }

    match stage {
        SetupStage::Off => {
            body = body.child(
                group("simulator-off", c)
                    .child(txt("Simulators are off", LABEL, c.text))
                    .child(para(
                        "Turn them on to open iOS simulators and Android emulators on a connected host. \
                         Agent access stays off until you allow it separately.",
                        BODY,
                        c.secondary,
                    ))
                    .child(
                        row().gap(6.).flex_wrap().child(action_button(
                            "simulator-native-enable",
                            if remote.pending == Some("configure") { "Turning on…" } else { "Turn on simulators" },
                            can_control,
                            true,
                            c,
                            move |s: &mut S| {
                                get_mut(s).simulator_remote_action(tab, json!({"action":"configure","enabled":true}))
                            },
                        )),
                    ),
            );
        }
        SetupStage::Busy(detail) => {
            let message = match host.host_status.as_str() {
                "installing" => "Installing simulator support…",
                _ => "Starting simulator support…",
            };
            body = body.child(waiting(
                "simulator-starting",
                "Getting simulators ready",
                detail.as_deref().unwrap_or(""),
                message,
                None,
                c,
            ));
        }
        SetupStage::Failed(detail) => {
            body = body.child(
                group("simulator-failed", c)
                    .role("alert")
                    .child(txt("Simulator support didn't start", LABEL, c.text))
                    .child(para(
                        detail.as_deref().unwrap_or("The device hub stopped before it was ready."),
                        META,
                        c.waiting,
                    ))
                    .child(row().gap(6.).child(refresh("Check again"))),
            );
        }
        SetupStage::NeedsMac(reason) => {
            let mut card = group("simulator-needs-mac", c)
                .child(txt("iOS Simulators need a Mac", LABEL, c.text))
                .child(para(
                    "iOS Simulators run in Xcode on a Mac. Run Tot on that Mac, or connect one this host can reach over SSH.",
                    BODY,
                    c.secondary,
                ));
            if let Some(reason) = reason {
                card = card.child(para(format!("This host: {reason}"), META, c.muted));
            }
            body = body.child(card);
        }
        SetupStage::NoSimulators => {
            let android = host.hosts.iter().any(|h| h.platforms.iter().any(|p| p.platform == "android" && p.available));
            let card = group("simulator-empty", c)
                .child(txt(if android { "No virtual devices yet" } else { "No iOS Simulators yet" }, LABEL, c.text))
                .child(para(
                    if android { "Create a virtual device in Android Studio’s Device Manager, then refresh devices." }
                    else { "Install an iOS runtime here or in Xcode Settings > Components, then check again." },
                    BODY,
                    c.secondary,
                ));
            let mut actions = row().w_full().gap(6.).flex_wrap();
            for mac in host.hosts.iter().filter(|mac| mac.platforms.is_empty() || mac.ios().is_some_and(|ios| ios.available)) {
                let id = mac.id.clone();
                let state = host.ios_runtime_setup.as_ref().and_then(|setup| setup.get(&id)).map(String::as_str);
                let label = match state {
                    Some("checking") => format!("Checking {}…", mac.label),
                    Some("installing") => format!("Installing on {}…", mac.label),
                    Some("verifying") => format!("Verifying {}…", mac.label),
                    _ => format!("Install iOS runtime on {}", mac.label),
                };
                actions = actions.child(action_button(
                    &format!("sim-install-{id}"),
                    &label,
                    can_control && state.is_none_or(|state| state == "ready"),
                    false,
                    c,
                    move |s: &mut S| {
                        get_mut(s).simulator_remote_action(tab, json!({"action":"install","hostId":id}))
                    },
                ));
            }
            body = body.child(card.child(actions.child(refresh("Check again"))));
        }
        SetupStage::Ready => {
            let mut list = col().w_full().gap(2.);
            for device in &sim.devices {
                let selected = sim.selected().is_some_and(|d| simulator_key(d) == simulator_key(device));
                list = list.child(device_row(tab, device, host, selected, !busy && remote.session.is_none(), c, get_mut));
            }
            let open_label = match sim.selected() {
                Some(d) if running(d) => format!("Open {}", d.name),
                Some(d) => format!("Start {}", d.name),
                None => "Open".into(),
            };
            let mut section = col()
                .key("simulator-devices")
                .w_full()
                .gap(6.)
                .child(heading("Virtual devices", c))
                .child(well_box(list.padding(3.).role("radiogroup").label("Virtual devices"), c, 10.))
                .child(
                    row()
                        .w_full()
                        .gap(6.)
                        .items_center()
                        .flex_wrap()
                        .child(action_button(
                            "simulator-native-open",
                            &open_label,
                            can_control && sim.selected().is_some() && remote.session.is_none(),
                            true,
                            c,
                            move |s: &mut S| get_mut(s).simulator_open_remote(tab),
                        ))
                        .child(refresh("Refresh devices")),
                );
            if remote.released && remote.session.is_none()
                && let Some(device) = sim.selected()
            {
                section = section.child(
                    para(
                        format!("Session closed. {} keeps running on {}.", device.name, mac_label(host, device)),
                        META,
                        c.muted,
                    )
                    .key("simulator-released")
                    .role("status"),
                );
            }
            if let Some(notice) = &sim.notice {
                section = section.child(para(notice, META, c.muted));
            }
            body = body.child(section);
        }
    }

    // Discovery warnings from a ready Mac. Its devices stay usable.
    for mac in &host.hosts {
        if let Some(status) = host.host_statuses.get(&mac.id)
            && status.status == "ready"
            && let Some(detail) = status.detail.as_deref().filter(|d| !d.trim().is_empty())
        {
            body = body.child(para(format!("{}: {detail}", mac.label), META, c.muted).role("status"));
        }
    }

    if !matches!(stage, SetupStage::Off | SetupStage::Busy(_) | SetupStage::NeedsMac(_)) {
        let enable = !host.agent_access_enabled;
        body = body.child(
            group("simulator-agent-access", c).child(
                row()
                    .w_full()
                    .gap(12.)
                    .items_center()
                    .child(
                        col()
                            .grow(1.)
                            .min_w(0.)
                            .gap(2.)
                            .child(txt("Agent access", LABEL, c.text))
                            .child(para(
                                "Allow agents with full access to open and control virtual devices.",
                                META,
                                c.secondary,
                            )),
                    )
                    .child(toggle_pill(
                        "simulator-agent-access",
                        "Allow agents to control virtual devices",
                        host.agent_access_enabled,
                        !can_control,
                        c,
                        move |s: &mut S| {
                            get_mut(s).simulator_remote_action(
                                tab,
                                json!({"action":"configure","agentAccessEnabled":enable}),
                            )
                        },
                    )),
            ),
        );
    }

    if host.can_control {
        body = body.child(connect_mac(tab, sim, host, !capable, c, get_mut));
    } else {
        body = body.child(para(
            "This device can see simulators but can't control them or connect a Mac. Pair it with full control of this Tot host.",
            META,
            c.muted,
        ));
    }
    body
}

/// Connects a Mac through the host's existing SSH trust. Shown open when no machine can run
/// Xcode, and behind a disclosure once one can.
fn connect_mac<S: 'static>(
    tab: u64,
    sim: &SimulatorTab,
    host: &SimulatorHostState,
    needed: bool,
    c: &ThemeColors,
    get_mut: fn(&mut S) -> &mut WorkAreaState,
) -> El {
    let remote = &sim.remote;
    let busy = remote.setting_up || sim.loading;
    let macs: Vec<_> = host.hosts.iter().filter(|mac| mac.kind != "local" && (mac.platforms.is_empty() || mac.ios().is_some())).collect();
    let open = needed || remote.connect_open;
    let mut card = group("simulator-connect-mac", c);
    let title = if macs.is_empty() { "Connect a Mac" } else { "Macs" };
    let mut top = row().w_full().gap(8.).items_center().child(txt(title, LABEL, c.text).grow(1.).min_w(0.));
    if !needed {
        top = top.child(chip_button(
            "simulator-connect-toggle",
            if remote.connect_open { "Cancel" } else { "Add a Mac" },
            remote.connect_open,
            c,
            move |s: &mut S| get_mut(s).simulator_toggle_connect(tab),
        ));
    }
    card = card.child(top);
    for mac in &macs {
        let detail = match mac.ios() {
            Some(ios) if !ios.available => ios.reason.clone().unwrap_or_else(|| "iOS unavailable".into()),
            _ => match host.host_statuses.get(&mac.id).map(|s| s.status.as_str()) {
                Some("ready") => "Ready".into(),
                Some("starting") => "Starting…".into(),
                Some("installing") => "Installing…".into(),
                Some("failed") => "Failed to start".into(),
                _ => "Connected".into(),
            },
        };
        card = card.child(
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(icon(&ICON_PHONE, 13.).color(c.secondary))
                .child(txt(&mac.label, BODY, c.text).single_line().grow(1.).min_w(0.))
                .child(txt(detail, META, c.muted).single_line().shrink().min_w(0.)),
        );
    }
    if !open {
        return card;
    }
    let field = |username: bool| {
        let (id, edit, title, hint) = if username {
            ("simulator-mac-user", &remote.mac_user, "Mac username", "Short username, like jamie")
        } else if remote.mac_alias {
            ("simulator-mac-host", &remote.mac_host, "SSH alias", "Host name from ~/.ssh/config")
        } else {
            ("simulator-mac-host", &remote.mac_host, "Mac Tailscale name", "studio or studio.tailnet.ts.net")
        };
        col().w_full().gap(4.).child(txt(title, META, c.secondary)).child(
            well_box(
                text_input(edit, BODY)
                    .key(id)
                    .w_full()
                    .py(8.)
                    .single_line()
                    .label(title)
                    .placeholder(hint, c.muted)
                    .color(c.text)
                    .on_edit(move |s: &mut S| get_mut(s).simulator_mac_input(tab, username)),
                c,
                8.,
            )
            .w_full()
            .px(10.),
        )
    };
    let alias = remote.mac_alias;
    card = card
        .child(para(
            "On the Mac, turn on Remote Login in System Settings > General > Sharing, then install Xcode and open it once.",
            META,
            c.secondary,
        ))
        .child(para(
            "This Tot host must already reach the Mac over SSH with a key. Tot uses that existing trust and never asks for a password.",
            META,
            c.muted,
        ))
        .child(
            segment_track("simulator-mac-mode", c)
                .label("How to reach the Mac")
                .child(segment(
                    "simulator-use-tailscale".into(),
                    "Tailscale name",
                    !alias,
                    busy,
                    c,
                    move |s: &mut S| get_mut(s).simulator_use_alias(tab, false),
                ))
                .child(segment(
                    "simulator-use-alias".into(),
                    "SSH alias",
                    alias,
                    busy,
                    c,
                    move |s: &mut S| get_mut(s).simulator_use_alias(tab, true),
                )),
        )
        .child(field(false));
    if !alias {
        card = card.child(field(true));
    }
    let host_ready = !remote.mac_host.text.trim().is_empty();
    let user_ready = alias || !remote.mac_user.text.trim().is_empty();
    card.child(
        row().gap(6.).child(action_button(
            "simulator-mac-connect",
            if remote.pending == Some("connect") { "Checking the Mac…" } else { "Test & connect" },
            host.can_control && !busy && host_ready && user_ready,
            true,
            c,
            move |s: &mut S| get_mut(s).simulator_connect_mac(tab),
        )),
    )
    .children((remote.pending == Some("connect")).then(|| {
        para("Tot checks SSH, Xcode and the simulator tools. This can take a minute.", META, c.muted)
            .role("status")
    }))
}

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
    let live = remote.session.is_some() && !remote.setup;
    let stage = setup_stage(host, &sim.devices);
    let device = sim.selected();
    let (title, subtitle) = match device {
        Some(d) if live => (d.name.clone(), format!("{} · {}", mac_label(host, d), d.runtime)),
        _ => ("Virtual devices".to_owned(), match &stage {
            SetupStage::Ready => {
                let mut macs: Vec<_> = sim.devices.iter().map(|d| d.host_id.as_str()).collect();
                macs.sort_unstable();
                macs.dedup();
                format!(
                    "{} device{} on {} host{}",
                    sim.devices.len(),
                    if sim.devices.len() == 1 { "" } else { "s" },
                    macs.len(),
                    if macs.len() == 1 { "" } else { "s" },
                )
            }
            SetupStage::Off => "Turned off on this host".into(),
            SetupStage::Busy(_) => "Getting ready".into(),
            SetupStage::Failed(_) => "Simulator support needs attention".into(),
            SetupStage::NeedsMac(_) => "No Mac with Xcode yet".into(),
            SetupStage::NoSimulators => "No virtual devices installed".into(),
        }),
    };
    let mut bar = row()
        .key("simulator-header")
        .w_full()
        .px(12.)
        .py(8.)
        .gap(10.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(icon(&ICON_PHONE, 15.).color(c.secondary))
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .child(txt(title, LABEL, c.text).single_line())
                .child(txt(subtitle, META, c.muted).single_line()),
        )
        .child(status_badge(&stage, live.then_some(remote.screen.is_some()), c));
    if remote.session.is_some() {
        bar = bar.child(chip_button(
            "simulator-native-setup",
            if live { "Devices" } else { "Back to screen" },
            !live,
            c,
            move |s: &mut S| get_mut(s).simulator_setup(tab, live),
        ));
    }
    let mut body = col()
        .key("simulator-body")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .gap(10.)
        .padding(14.)
        .items_center();
    if let Some(error) = &sim.action_error {
        body = body.child(el().w_full().max_w(COLUMN_W).child(error_notice(tab, error, c, get_mut)));
    }
    if !live {
        return col()
            .key("simulator-surface")
            .w_full()
            .h_full()
            .min_w(0.)
            .min_h(0.)
            .child(bar)
            .child(body.scroll(ScrollSpec::default()).child(setup_view(tab, sim, host, &stage, c, get_mut)));
    }

    let can_control = host.can_control && !remote.setting_up;
    if let Some(error) = &remote.stream_error {
        body = body.child(
            para(format!("{error} Reconnecting…"), META, c.muted)
                .max_w(COLUMN_W)
                .role("status"),
        );
    }
    let android = remote.android;
    let screen = if let Some(image) = &remote.screen {
        let [w, h] = image.size().unwrap_or([390, 844]);
        let aspect = w.max(1) as f32 / h.max(1) as f32;
        let mut view = el()
            .key("simulator-live-screen")
            .w_full()
            .max_w(if aspect > 1. { 720. } else { 420. })
            .grow(1.)
            .min_h(120.)
            .radius(12.)
            .pixels_fit(image.pixels(), rune::SurfaceFit::Fit)
            .label(if android { "Android emulator screen" } else { "Live iOS simulator screen" });
        if host.can_control && remote.stream_error.is_none() {
            view = view
                .focusable(true)
                .cursor(Cursor::Pointer)
                .on_drag(move |s: &mut S, drag, _| get_mut(s).simulator_touch(tab, drag, aspect))
                .on_key(move |s: &mut S, event, _| {
                    if android {
                        let Some(packet) = emulator_key(event) else { return false };
                        get_mut(s).simulator_input(tab, packet);
                        return true;
                    }
                    let Some(usage) = hid_usage(event) else {
                        return false;
                    };
                    let wa = get_mut(s);
                    if event.mods.shift {
                        wa.simulator_input(tab, json!({ "type":"key","phase":"down","usage":225 }));
                    }
                    wa.simulator_input(tab, json!({ "type":"key","phase":"down","usage":usage }));
                    wa.simulator_input(tab, json!({ "type":"key","phase":"up","usage":usage }));
                    if event.mods.shift {
                        wa.simulator_input(tab, json!({ "type":"key","phase":"up","usage":225 }));
                    }
                    true
                });
        }
        view
    } else {
        let (name, detail) = device.map_or(("Virtual device".into(), String::new()), |d| {
            (d.name.clone(), format!("{} · {}", mac_label(host, d), d.runtime))
        });
        el().w_full().grow(1.).min_h(120.).center().child(waiting(
            "simulator-connecting",
            &name,
            &detail,
            "Connecting to the screen…",
            Some(2),
            c,
        ))
    };
    body = body.child(col().w_full().grow(1.).min_h(0.).items_center().child(screen));
    let has_screen = remote.screen.is_some();
    let controls = row()
        .key("simulator-controls")
        .gap(4.)
        .padding(4.)
        .items_center()
        .flex_wrap()
        .child(action_button(
            "simulator-home",
            "Home",
            can_control && has_screen,
            false,
            c,
            move |s: &mut S| get_mut(s).simulator_input(tab, json!({"type":"home"})),
        ))
        .child(action_button(
            "simulator-rotate",
            if android { "Back" } else { "Rotate" },
            can_control && has_screen,
            false,
            c,
            move |s: &mut S| get_mut(s).simulator_input(tab, json!({"type": if android { "back" } else { "rotate" }})),
        ))
        .child(action_button(
            "sim-screenshot",
            if sim.screenshot_loading { "Capturing…" } else { "Screenshot" },
            !sim.screenshot_loading && has_screen,
            false,
            c,
            move |s: &mut S| get_mut(s).capture_simulator_screenshot(tab),
        ))
        .child(action_button(
            "simulator-native-close",
            if remote.pending == Some("close") { "Closing…" } else { "Close session" },
            can_control,
            false,
            c,
            move |s: &mut S| get_mut(s).simulator_close_remote(tab),
        ));
    body = body.child(well_box(controls, c, 10.));
    if let Some(notice) = &sim.action_status {
        body = body.child(txt(notice, META, c.muted).role("status"));
    }
    if let Some(pixels) = &sim.screenshot {
        body = body.child(
            row()
                .gap(8.)
                .items_center()
                .child(
                    el().size(36., 56.)
                        .radius(5.)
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
    col()
        .key("simulator-surface")
        .w_full()
        .h_full()
        .min_w(0.)
        .min_h(0.)
        .child(bar)
        .child(body)
}

fn emulator_key(event: &KeyEvent) -> Option<serde_json::Value> {
    if event.mods.cmd || event.mods.ctrl || event.mods.alt {
        return None;
    }
    let code = match &event.key {
        Key::Text(text) if !text.is_empty() && text.len() <= 300 => {
            return Some(json!({"type":"text", "text":text}));
        }
        Key::Enter => 66,
        Key::Backspace => 67,
        Key::Delete => 112,
        Key::Right => 22,
        Key::Left => 21,
        Key::Down => 20,
        Key::Up => 19,
        _ => return None,
    };
    Some(json!({"type":"key", "keycode":code}))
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

/// Isolated fake inventories for the native Simulator panel. Nothing here reaches a host, a
/// Mac or a device: tabs are built directly and the client points at a closed local port.
#[cfg(test)]
mod fixtures {
    use super::*;
    use crate::{
        host::{Connection, Host},
        work_area::{WorkTab, WorkTabKind},
        work_area_client::{SimulatorInventory, WorkAreaClient},
    };
    use rune::{Env, Runtime};

    pub(super) struct Fixture {
        pub wa: WorkAreaState,
        pub dark: bool,
        pub narrow: bool,
    }

    const MAC: &str = r#"{"id":"mac-studio","label":"Studio Mac","kind":"ssh","platforms":[{"platform":"ios","available":true}]}"#;
    const LINUX: &str = r#"{"id":"local","label":"This host","kind":"local","platforms":[{"platform":"ios","available":false,"reason":"Xcode requires macOS."}]}"#;

    fn devices(host: &str) -> serde_json::Value {
        json!([
            {"hostId":host,"id":"A1","platform":"ios","physical":false,"name":"iPhone 17 Pro","version":"iOS 26.1","booted":false},
            {"hostId":host,"id":"B2","platform":"ios","physical":false,"name":"iPhone 17","version":"iOS 26.1","booted":true},
            {"hostId":host,"id":"C3","platform":"ios","physical":false,"name":"iPad Air 13-inch (M3)","version":"iOS 26.1","booted":false},
        ])
    }

    pub(super) fn scenarios() -> Vec<(&'static str, Fixture)> {
        let mac: serde_json::Value = serde_json::from_str(MAC).unwrap();
        let linux: serde_json::Value = serde_json::from_str(LINUX).unwrap();
        let local_mac = json!({"id":"local","label":"This Mac","kind":"local","platforms":[{"platform":"ios","available":true}]});
        let ready = json!({"hostStatus":"idle","hostStatuses":{"mac-studio":{"status":"ready"}},
            "hosts":[linux, mac],"devices":devices("mac-studio"),"canControl":true,"agentAccessEnabled":false});
        let mut list = vec![
            ("linux-needs-mac", fixture(json!({"hostStatus":"idle","hosts":[linux],"devices":[],"canControl":true}), |_| {})),
            ("connect-error", fixture(json!({"hostStatus":"idle","hosts":[linux],"devices":[],"canControl":true}), |sim| {
                sim.remote.mac_host = rune::TextEdit::new("studio");
                sim.remote.mac_user = rune::TextEdit::new("jamie");
                sim.action_error = Some("ssh: connect to host studio port 22: Connection refused".into());
            })),
            ("off", fixture(json!({"hostStatus":"disabled","hosts":[linux],"devices":[],"canControl":true}), |_| {})),
            ("starting", fixture(json!({"hostStatus":"idle","hostStatuses":{"mac-studio":{"status":"starting","detail":"Installing the device hub on Studio Mac."}},
                "hosts":[linux, mac],"devices":[],"canControl":true}), |_| {})),
            ("no-simulators", fixture(json!({"hostStatus":"idle","hostStatuses":{"mac-studio":{"status":"ready"}},
                "hosts":[linux, mac],"devices":[],"canControl":true}), |_| {})),
            ("ready", fixture(ready.clone(), |_| {})),
            ("opening", fixture(ready.clone(), |sim| {
                sim.select_for_fixture("mac-studio:A1");
                sim.remote.pending = Some("open");
                sim.remote.setting_up = true;
            })),
            ("connecting", fixture(ready.clone(), |sim| sim.remote.session = Some("fixture".into()))),
            ("released", fixture(ready.clone(), |sim| sim.remote.released = true)),
            ("local-mac", fixture(json!({"hostStatus":"ready","hosts":[local_mac],"devices":devices("local"),
                "canControl":true,"agentAccessEnabled":true}), |_| {})),
            ("view-only", fixture(json!({"hostStatus":"idle","hostStatuses":{"mac-studio":{"status":"ready"}},
                "hosts":[mac],"devices":devices("mac-studio"),"canControl":false}), |_| {})),
        ];
        let mut light = fixture(ready.clone(), |_| {});
        light.dark = false;
        list.push(("ready-light", light));
        let mut narrow = fixture(ready, |_| {});
        narrow.narrow = true;
        list.push(("ready-narrow", narrow));
        list
    }

    fn fixture(inventory: serde_json::Value, edit: impl FnOnce(&mut SimulatorTab)) -> Fixture {
        let endpoint = "http://127.0.0.1:9";
        let client = WorkAreaClient::new(endpoint, "", "", None).unwrap();
        let host = Host::new(
            Connection { endpoint: endpoint.into(), instance_id: String::new(), access_token: String::new() },
            None,
        )
        .unwrap();
        let mut wa = WorkAreaState::new(client, host);
        let mut sim = SimulatorTab::default();
        sim.apply_inventory(SimulatorInventory::from_host(inventory));
        edit(&mut sim);
        wa.tabs.push(WorkTab { id: 1, kind: WorkTabKind::Simulator(Box::new(sim)) });
        wa.active = Some(0);
        Fixture { wa, dark: true, narrow: false }
    }

    pub(super) fn width(f: &Fixture) -> f32 {
        if f.narrow { 360. } else { 460. }
    }

    pub(super) fn render(f: &Fixture, _cx: &mut rune::Cx<Fixture>) -> El {
        let c = ThemeColors::new(f.dark);
        let tab = &f.wa.tabs[0];
        let WorkTabKind::Simulator(sim) = &tab.kind else { unreachable!() };
        el().w_full()
            .h_full()
            .fill(c.panel)
            .child(super::super::simulator_view(tab.id, sim, &c, f.narrow, |f: &mut Fixture| &mut f.wa))
    }

    impl SimulatorTab {
        fn select_for_fixture(&mut self, key: &str) {
            self.selected_device_id = Some(key.into());
        }
    }

    #[test]
    fn simulator_panel_states_fit_their_column_and_offer_the_next_step() {
        for (name, fixture) in scenarios() {
            let w = width(&fixture);
            let mut rt = Runtime::new(fixture, render, (w, 1400.), Env::default());
            let _ = rt.frame(0.);
            let elements = rt.elements();
            let has = |key: &str| elements.iter().any(|e| e.key.as_deref() == Some(key));
            for e in &elements {
                let [x, _, ew, _] = e.rect;
                assert!(x >= -0.5 && x + ew <= w + 1., "{name}: {:?} overflows {w}: {:?}", e.key, e.rect);
            }
            let expected: &[&str] = match name {
                "linux-needs-mac" => &["simulator-needs-mac", "simulator-connect-mac", "simulator-mac-user", "simulator-mac-connect"],
                "connect-error" => &["simulator-error", "simulator-error-dismiss", "simulator-mac-connect"],
                "off" => &["simulator-off", "simulator-native-enable"],
                "starting" => &["simulator-starting"],
                "no-simulators" => &["simulator-empty", "sim-install-mac-studio", "simulator-agent-access"],
                "ready" | "ready-light" | "ready-narrow" => &["simulator-devices", "simulator-native-open", "sim-native-device-mac-studio:B2", "simulator-agent-access", "simulator-connect-toggle"],
                "opening" => &["simulator-opening"],
                "connecting" => &["simulator-connecting", "simulator-controls", "simulator-native-close"],
                "released" => &["simulator-released"],
                "local-mac" => &["simulator-devices", "sim-native-device-B2"],
                "view-only" => &["simulator-devices"],
                _ => &[],
            };
            for key in expected {
                assert!(has(key), "{name}: missing {key}");
            }
            if name == "local-mac" || name == "view-only" {
                assert!(!has("simulator-mac-host"), "{name}: the SSH form stays closed when a Mac is ready");
            }
            if name == "view-only" {
                assert!(!has("simulator-connect-mac"), "a view-only device cannot register a Mac");
            }
        }
        // Running simulators sort first, so the default device opens without booting.
        let (_, ready) = scenarios().into_iter().find(|(name, _)| *name == "ready").unwrap();
        let WorkTabKind::Simulator(sim) = &ready.wa.tabs[0].kind else { unreachable!() };
        assert_eq!(sim.selected().map(|d| d.name.as_str()), Some("iPhone 17"));
    }

    /// Writes offscreen PNGs of every fixture state: `TOT_SIM_SNAP_DIR=dir cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn simulator_panel_fixture_snapshots() {
        let Ok(dir) = std::env::var("TOT_SIM_SNAP_DIR") else { return };
        let only = std::env::var("TOT_SIM_SNAP_ONLY").ok();
        for (name, fixture) in scenarios() {
            if only.as_deref().is_some_and(|only| only != name) {
                continue;
            }
            let size = format!("{}x780", width(&fixture));
            let theme = if fixture.dark { "dark" } else { "light" };
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS,
                families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Simulator fixture", (width(&fixture), 780.), || unreachable!(), render)
            };
            let out = format!("{dir}/simulator-{name}.png");
            rune::App::new(spec)
                .init(move || fixture)
                .args(["--snap", &out, "--size", &size, "--theme", theme, "--settle"].map(String::from))
                .try_run()
                .unwrap();
        }
    }
}
