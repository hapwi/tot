//! The setup and recovery window a normal launch shows when it has no usable connection.
//!
//! It offers this computer's host (or setting one up from the host files the app carries) and
//! pairing with another computer's host through a one-time link. A choice is saved by
//! `connection`, then the app relaunches (`Tx::relaunch`) and opens the workspace window: a
//! process gets one event loop, so the workspace starts in a fresh one. The pairing link is a
//! masked field that is cleared once used, and neither it nor the device credential it yields is
//! shown or written to logs.
use crate::{connection, local_host};
use rune::{
    Align, App, AppSpec, Color, Cursor, El, ScrollSpec, Shadow, TextEdit, TextStyle, Tx, col, el,
    row, text, text_input,
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tot_rune::{SetupOrb, ThemeColors};

const TITLE: TextStyle = TextStyle::new(20., 600.).lh(26.);
const HEADING: TextStyle = TextStyle::new(13., 600.).lh(18.);
const BODY: TextStyle = TextStyle::new(13., 400.).lh(19.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);

/// What this computer offers when the window opens.
#[derive(Clone, Debug, PartialEq)]
pub enum Local {
    /// A host is installed for this user.
    Installed,
    /// No host is installed, and this copy of Tot carries host program files to set one up.
    Bundled(PathBuf),
    Upgrade { bundle: PathBuf, instance: String, receipt: String },
    /// Neither: pairing is the way forward here.
    Unavailable,
    /// The install record exists but could not be read; it is left as it is.
    Unreadable(String),
}
impl Local {
    pub fn detect() -> Self {
        match local_host::receipt() {
            Ok(Some(receipt)) if receipt.is_blood => Local::Installed,
            Ok(Some(receipt)) => match local_host::bundled_host() {
                Some(bundle) => Local::Upgrade {
                    bundle, instance: receipt.instance_id, receipt: receipt.digest,
                },
                None => Local::Unreadable("Open a copy of Tot that includes the Blood host to upgrade this computer.".into()),
            },
            Ok(None) => local_host::bundled_host().map_or(Local::Unavailable, Local::Bundled),
            Err(error) => Local::Unreadable(error.into()),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Task {
    UseHost,
    SetUp,
    Upgrade,
    Pair,
}
impl Task {
    fn progress(self) -> &'static str {
        match self {
            Task::UseHost => "Opening this computer’s host…",
            Task::SetUp => "Setting up Tot on this computer. This can take a few minutes…",
            Task::Upgrade => "Copying and verifying your Tot data…",
            Task::Pair => "Pairing with the host…",
        }
    }
}

type Outcome = Arc<Mutex<Option<Result<(), String>>>>;

pub struct Setup {
    reason: Option<String>,
    local: Local,
    link: TextEdit,
    busy: Option<Task>,
    error: Option<String>,
    outcome: Outcome,
    wake: Option<rune::Waker>,
    orb: SetupOrb,
}

impl Setup {
    pub fn new(reason: Option<String>, local: Local) -> Self {
        Self {
            reason,
            local,
            link: TextEdit::new("").secure(),
            busy: None,
            error: None,
            outcome: Arc::default(),
            wake: None,
            orb: SetupOrb::default(),
        }
    }

    fn begin(&mut self, task: Task) {
        if self.busy.is_some() {
            return;
        }
        let work: Box<dyn FnOnce() -> Result<(), String> + Send> = match task {
            Task::UseHost => Box::new(|| {
                connection::select_local_host()
                    .map(drop)
                    .map_err(String::from)
            }),
            Task::SetUp => {
                let Local::Bundled(bundle) = self.local.clone() else {
                    return;
                };
                Box::new(move || {
                    local_host::set_up(&bundle)?;
                    connection::select_local_host()
                        .map(drop)
                        .map_err(String::from)
                })
            }
            Task::Upgrade => {
                let Local::Upgrade { bundle, instance, receipt } = self.local.clone() else {
                    return;
                };
                Box::new(move || {
                    local_host::migrate(&bundle, instance, receipt)?;
                    connection::select_local_host().map(drop).map_err(String::from)
                })
            }
            Task::Pair => {
                let link = std::mem::take(&mut self.link.text).trim().to_owned();
                self.link.clear();
                if link.is_empty() {
                    self.error = Some("Paste the pairing link from your Tot host.".into());
                    return;
                }
                Box::new(move || connection::pair(&link).and_then(|saved| connection::save(&saved)))
            }
        };
        self.busy = Some(task);
        self.error = None;
        let outcome = Arc::clone(&self.outcome);
        let wake = self.wake.clone();
        std::thread::spawn(move || {
            let result = work();
            *outcome.lock().unwrap_or_else(|e| e.into_inner()) = Some(result);
            if let Some(wake) = wake {
                wake();
            }
        });
    }

    /// Applies a finished task. True when the workspace should open.
    fn settle(&mut self) -> Option<bool> {
        let result = self
            .outcome
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()?;
        self.busy = None;
        match result {
            Ok(()) => Some(true),
            Err(error) => {
                self.error = Some(error);
                self.local = Local::detect();
                Some(false)
            }
        }
    }
}

fn poll(s: &mut Setup, now: f64, tx: &mut Tx) -> bool {
    let changed = match s.settle() {
        Some(true) => {
            relaunch(tx);
            return true;
        }
        Some(false) => true,
        None => false,
    };
    // The orb moves while a choice is being opened, set up or paired, and rests otherwise.
    if let Some(wait) = s.orb.poll(now, s.busy.is_some(), tx.scale()) {
        tx.wake_after(wait);
    }
    changed
}

/// Starts the app again so it opens the workspace. An AppImage runs from a mount that goes away
/// when this process ends, so it starts the AppImage file itself, which waits for this process
/// as Rune's relaunch does.
fn relaunch(tx: &mut Tx) {
    if let Some(image) =
        std::env::var_os("APPIMAGE").filter(|path| std::path::Path::new(path).is_file())
    {
        let started = std::process::Command::new(image)
            .env("RUNE_RELAUNCH_AFTER", std::process::id().to_string())
            .stdin(std::process::Stdio::null())
            .spawn();
        if started.is_ok() {
            tx.quit();
            return;
        }
    }
    tx.relaunch();
}

/// The workspace's outer gap between the window chrome and its inset panel.
const INSET: f32 = 8.;
/// Room for the macOS traffic lights (14pt buttons at y 6) above the inset panel.
const LIGHTS_BAND: f32 = 30.;
const PANEL_RADIUS: f32 = 12.;
const ORB: f32 = 72.;

fn words(value: &str, font: TextStyle, color: Color) -> El {
    text(value.to_owned()).font(font).color(color).wrap()
}

fn centered(value: &str, font: TextStyle, color: Color) -> El {
    words(value, font, color).w_full().align(Align::Center)
}

/// The workspace's primary action: lit top edge on a raised fill.
fn button(key: &str, label: &str, enabled: bool, c: &ThemeColors, task: Task) -> El {
    row()
        .key(key.to_owned())
        .h(32.)
        .px(14.)
        .items_center()
        .justify_center()
        .radius(8.)
        .continuous_corners()
        .fill(if enabled { c.action } else { c.pill })
        .border_gradient(
            1.,
            if enabled { c.action_top } else { c.edge_soft },
            if enabled { c.action } else { c.edge },
        )
        .role("button")
        .label(label)
        .focusable(true)
        .disabled(!enabled)
        .cursor(if enabled {
            Cursor::Pointer
        } else {
            Cursor::Default
        })
        .child(text(label.to_owned()).font(LABEL).color(if enabled {
            c.on_action
        } else {
            c.muted
        }))
        .on_press(move |s: &mut Setup| s.begin(task))
}

/// A raised card inside the inset panel, as Settings draws its groups.
fn card(key: &str, c: &ThemeColors, children: Vec<El>) -> El {
    col()
        .key(key.to_owned())
        .w_full()
        .gap(10.)
        .px(16.)
        .py(16.)
        .radius(10.)
        .continuous_corners()
        .fill(c.card)
        .border_gradient(1., c.edge_top, c.edge)
        .children(children)
}

/// A recessed well, as the workspace draws its fields.
fn well(node: El, c: &ThemeColors) -> El {
    node.fill(c.well)
        .radius(8.)
        .continuous_corners()
        .border_gradient(1., c.well_top, c.well_rim)
        .box_shadow(Shadow {
            x: 0.,
            y: 1.5,
            blur: 3.,
            spread: 0.,
            color: c.well_shade,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 0.,
            y: 0.,
            blur: 2.,
            spread: 0.,
            color: c.well_side,
            inset: true,
        })
}

pub fn view(s: &Setup, cx: &mut rune::Cx<Setup>) -> El {
    s.orb.begin_view(cx.system_reduced_motion());
    let c = tot_rune::device_theme_colors(cx.system_dark());
    let idle = s.busy.is_none();

    let mut body = vec![
        col()
            .key("intro")
            .w_full()
            .gap(10.)
            .items_center()
            .child(s.orb.view(ORB).key("orb").role("img").label("Tot"))
            .child(centered("Set up Tot", TITLE, c.text).pt(4.))
            .child(centered(
                "Choose where Tot runs. Your conversations, projects and settings stay on that host.",
                BODY,
                c.secondary,
            )),
    ];
    if let Some(reason) = &s.reason {
        body.push(
            row()
                .key("reason")
                .w_full()
                .gap(10.)
                .items_start()
                .px(14.)
                .py(12.)
                .radius(10.)
                .continuous_corners()
                .fill(c.waiting_bg)
                .role("status")
                .child(el().size(6., 6.).mt(7.).radius(3.).fill(c.waiting))
                .child(words(reason, BODY, c.text).grow(1.).min_w(0.)),
        );
    }

    let mut here = vec![words("This computer", HEADING, c.text)];
    match &s.local {
        Local::Installed => {
            here.push(words("Use the Tot host installed for you on this computer.", BODY, c.secondary));
            here.push(row().child(button("use-host", "Use this computer", idle, &c, Task::UseHost)));
        }
        Local::Upgrade { .. } => {
            here.push(words(
                "Finish work and quit the old host first. Tot will copy your chats, projects and settings, keep your original data for recovery and use the same workspace. Unfinished tasks won’t be resent.",
                BODY, c.secondary,
            ));
            here.push(row().child(button("upgrade-host", "Upgrade this computer", idle, &c, Task::Upgrade)));
        }
        Local::Bundled(_) => {
            here.push(words(
                "Set up Tot’s host for you on this computer. It runs while Tot is open. Existing Tot data here is kept.",
                BODY,
                c.secondary,
            ));
            here.push(row().child(button("set-up-host", "Set up this computer", idle, &c, Task::SetUp)));
        }
        Local::Unavailable => here.push(words(
            "No Tot host is installed here. Install Tot with its host on this computer, or pair with a computer that runs one.",
            BODY,
            c.secondary,
        )),
        Local::Unreadable(error) => here.push(words(error, BODY, c.error)),
    }
    body.push(card("this-computer", &c, here));

    let can_pair = idle && !s.link.text.trim().is_empty();
    body.push(card(
        "another-computer",
        &c,
        vec![
            words("Another computer", HEADING, c.text),
            words(
                "On the computer that runs Tot, open Settings › Host & devices and create a pairing link. Each link works once and expires after five minutes.",
                BODY,
                c.secondary,
            ),
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(well(
                    row().grow(1.).min_w(0.).h(32.).px(10.).items_center(),
                    &c,
                )
                .child(
                    text_input(&s.link, BODY)
                        .key("pairing-link")
                        .w_full()
                        .color(c.text)
                        .label("Pairing link")
                        .placeholder("Paste the pairing link", c.muted)
                        .secure()
                        .on_edit(|s: &mut Setup| &mut s.link)
                        .on_submit(|s: &mut Setup, _tx| s.begin(Task::Pair)),
                ))
                .child(button("pair", "Pair", can_pair, &c, Task::Pair)),
        ],
    ));

    if let Some(task) = s.busy {
        body.push(
            centered(task.progress(), BODY, c.secondary)
                .key("progress")
                .role("status"),
        );
    }
    if let Some(error) = &s.error {
        body.push(centered(error, BODY, c.error).key("error").role("alert"));
    }

    // The workspace's frame: window chrome, and one lit inset panel inside it. On macOS the
    // traffic lights sit over the content, so a draggable band keeps the panel below them.
    let (_, height) = cx.window_size();
    let [top, right, bottom, left] = cx.safe_area();
    let lights = cx.titlebar_inset().max(cx.chrome_insets().leading);
    let band = top + cx.chrome_insets().top + if lights > 0. { LIGHTS_BAND } else { INSET };
    let panel_h = (height - band - bottom - INSET).max(0.);
    // The content fills the panel's height so it centers when it fits and scrolls whole
    // when the window is shorter than it.
    let content = col()
        .key("setup-content")
        .w_full()
        .min_h((panel_h - 2.).max(0.))
        .items_center()
        .justify_center()
        .px(24.)
        .py(32.)
        .child(col().w_full().max_w(460.).gap(18.).children(body));
    let panel = col()
        .key("setup-panel")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .fill(c.panel)
        .radius(PANEL_RADIUS)
        .continuous_corners()
        .clip_rounded(PANEL_RADIUS)
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(1., 3., c.shadow)
        .child(
            col()
                .w_full()
                .grow(1.)
                .min_h(0.)
                .clip_fade_linear(0., 8., 0., 8.)
                .scroll(ScrollSpec::default())
                .child(content),
        );
    col()
        .w_full()
        .h_full()
        .fill(c.chrome)
        .pt(band)
        .pl(left + INSET)
        .pr(right + INSET)
        .pb(bottom + INSET)
        .child(panel)
        // Drawn last so the band stays window chrome over content scrolled beneath it.
        .child(
            el().key("setup-titlebar")
                .pin(Some(0.), Some(0.), Some(0.), None)
                .h(band)
                .fill(c.chrome)
                .window_drag(),
        )
}

/// Rune's capture and replay flags for this window, in debug builds only: the app's own command
/// line belongs to `entry`, and workspace previews keep their fixture path.
fn tooling_args() -> Vec<String> {
    if !cfg!(debug_assertions) {
        return Vec::new();
    }
    std::env::var("TOT_RUNE_SETUP_TOOLING")
        .map(|value| value.split_whitespace().map(str::to_owned).collect())
        .unwrap_or_default()
}

/// Opens the setup window. It relaunches the app once a choice is saved.
pub fn run(reason: Option<String>) -> Result<(), String> {
    let local = Local::detect();
    let spec = AppSpec {
        setup: Some(|s: &mut Setup, w| s.wake = Some(w)),
        poll: Some(poll),
        min_size: Some((420., 460.)),
        fonts: tot_rune::APP_FONTS,
        families: tot_rune::device_families(),
        ..AppSpec::new("Tot", (600., 680.), || unreachable!(), view)
    };
    App::new(spec)
        .args(tooling_args())
        .init(move || Setup::new(reason, local))
        .on_focus(|s, focused, tx| s.orb.set_focused(focused, tx))
        .on_visibility(|s, visible, tx| s.orb.set_visible(visible, tx))
        .run();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn settled(s: &mut Setup) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(open) = s.settle() {
                return open;
            }
            assert!(Instant::now() < deadline, "the task finishes");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn an_empty_link_never_starts_pairing() {
        let mut s = Setup::new(None, Local::Unavailable);
        s.begin(Task::Pair);
        assert!(s.busy.is_none());
        assert!(
            s.error
                .as_deref()
                .is_some_and(|e| e.contains("Paste the pairing link"))
        );
    }

    #[test]
    fn a_used_link_leaves_the_field_and_a_failure_is_shown_without_it() {
        let mut s = Setup::new(None, Local::Unavailable);
        let link = "https://host.example.ts.net/#tot-pair=%7B%22code%22%3A%22secret-code%22%7D";
        s.link.text = link.into();
        s.begin(Task::Pair);
        assert_eq!(s.busy, Some(Task::Pair));
        assert!(
            s.link.text.is_empty(),
            "the one-time link is cleared once used"
        );
        s.begin(Task::Pair);
        assert!(
            !settled(&mut s),
            "an invalid link never opens the workspace"
        );
        let error = s.error.clone().unwrap();
        assert!(!error.contains("secret-code") && !error.contains("tot-pair"));
        assert!(s.busy.is_none());
    }

    #[test]
    fn set_up_needs_bundled_host_files() {
        let mut s = Setup::new(Some("No host.".into()), Local::Unavailable);
        s.begin(Task::SetUp);
        assert!(
            s.busy.is_none(),
            "nothing to set up without host program files"
        );
    }
}
