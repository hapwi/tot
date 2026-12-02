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
    App, AppSpec, Color, Cursor, El, TextEdit, TextStyle, Tx, col, oklch, oklcha, row, text,
    text_input,
};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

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
    /// Neither: pairing is the way forward here.
    Unavailable,
    /// The install record exists but could not be read; it is left as it is.
    Unreadable(String),
}
impl Local {
    pub fn detect() -> Self {
        match local_host::receipt() {
            Ok(Some(_)) => Local::Installed,
            Ok(None) => local_host::bundled_host().map_or(Local::Unavailable, Local::Bundled),
            Err(error) => Local::Unreadable(error.into()),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Task {
    UseHost,
    SetUp,
    Pair,
}
impl Task {
    fn progress(self) -> &'static str {
        match self {
            Task::UseHost => "Opening this computer’s host…",
            Task::SetUp => "Setting up Tot on this computer. This can take a few minutes…",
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
                    let diagnostic = connection::config_dir()?.join("host-setup.log");
                    local_host::set_up(&bundle, &diagnostic)?;
                    connection::select_local_host()
                        .map(drop)
                        .map_err(String::from)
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

fn poll(s: &mut Setup, _now: f64, tx: &mut Tx) -> bool {
    match s.settle() {
        Some(true) => {
            relaunch(tx);
            true
        }
        Some(false) => true,
        None => false,
    }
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

struct Palette {
    background: Color,
    card: Color,
    edge: Color,
    text: Color,
    muted: Color,
    action: Color,
    on_action: Color,
    disabled: Color,
    error: Color,
    notice: Color,
}
fn palette(dark: bool) -> Palette {
    if dark {
        Palette {
            background: oklch(0.21, 0.0, 0.),
            card: oklch(0.25, 0.0, 0.),
            edge: oklcha(1., 0., 0., 0.1),
            text: oklch(0.95, 0.0, 0.),
            muted: oklch(0.7, 0.0, 0.),
            action: oklch(0.93, 0.0, 0.),
            on_action: oklch(0.2, 0.0, 0.),
            disabled: oklch(0.32, 0.0, 0.),
            error: oklch(0.74, 0.14, 25.),
            notice: oklcha(0.74, 0.14, 25., 0.12),
        }
    } else {
        Palette {
            background: oklch(0.97, 0.0, 0.),
            card: oklch(1., 0.0, 0.),
            edge: oklcha(0., 0., 0., 0.1),
            text: oklch(0.2, 0.0, 0.),
            muted: oklch(0.48, 0.0, 0.),
            action: oklch(0.22, 0.0, 0.),
            on_action: oklch(0.98, 0.0, 0.),
            disabled: oklch(0.9, 0.0, 0.),
            error: oklch(0.5, 0.17, 25.),
            notice: oklcha(0.6, 0.17, 25., 0.1),
        }
    }
}

fn words(value: &str, font: TextStyle, color: Color) -> El {
    text(value.to_owned()).font(font).color(color).wrap()
}

fn button(key: &str, label: &str, enabled: bool, p: &Palette, task: Task) -> El {
    row()
        .key(key.to_owned())
        .h(32.)
        .px(14.)
        .items_center()
        .justify_center()
        .radius(8.)
        .fill(if enabled { p.action } else { p.disabled })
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
            p.on_action
        } else {
            p.muted
        }))
        .on_press(move |s: &mut Setup| s.begin(task))
}

fn card(p: &Palette, children: Vec<El>) -> El {
    col()
        .w_full()
        .gap(10.)
        .px(16.)
        .py(16.)
        .radius(12.)
        .fill(p.card)
        .border(1., p.edge)
        .children(children)
}

pub fn view(s: &Setup, cx: &mut rune::Cx<Setup>) -> El {
    let p = palette(cx.system_dark());
    let idle = s.busy.is_none();
    let mut body = vec![
        words("Set up Tot", TITLE, p.text),
        words(
            "Choose where Tot runs. Your conversations, projects and settings stay on that host.",
            BODY,
            p.muted,
        ),
    ];
    if let Some(reason) = &s.reason {
        body.push(
            col()
                .key("reason")
                .w_full()
                .px(12.)
                .py(12.)
                .radius(10.)
                .fill(p.notice)
                .role("status")
                .child(words(reason, BODY, p.text)),
        );
    }

    let mut here = vec![words("This computer", HEADING, p.text)];
    match &s.local {
        Local::Installed => {
            here.push(words("Use the Tot host installed for you on this computer.", BODY, p.muted));
            here.push(row().child(button("use-host", "Use this computer", idle, &p, Task::UseHost)));
        }
        Local::Bundled(_) => {
            here.push(words(
                "Set up Tot’s host for you on this computer. It runs while Tot is open. Existing Tot data here is kept.",
                BODY,
                p.muted,
            ));
            here.push(row().child(button("set-up-host", "Set up this computer", idle, &p, Task::SetUp)));
        }
        Local::Unavailable => here.push(words(
            "No Tot host is installed here. Install Tot with its host on this computer, or pair with a computer that runs one.",
            BODY,
            p.muted,
        )),
        Local::Unreadable(error) => here.push(words(error, BODY, p.error)),
    }
    body.push(card(&p, here));

    let can_pair = idle && !s.link.text.trim().is_empty();
    body.push(card(
        &p,
        vec![
            words("Another computer", HEADING, p.text),
            words(
                "On the computer that runs Tot, open Settings › Host & devices and create a pairing link. Each link works once and expires after five minutes.",
                BODY,
                p.muted,
            ),
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(
                    row()
                        .grow(1.)
                        .min_w(0.)
                        .h(32.)
                        .px(10.)
                        .items_center()
                        .radius(8.)
                        .border(1., p.edge)
                        .child(
                            text_input(&s.link, BODY)
                                .key("pairing-link")
                                .w_full()
                                .color(p.text)
                                .label("Pairing link")
                                .placeholder("Paste the pairing link", p.muted)
                                .secure()
                                .on_edit(|s: &mut Setup| &mut s.link)
                                .on_submit(|s: &mut Setup, _tx| s.begin(Task::Pair)),
                        ),
                )
                .child(button("pair", "Pair", can_pair, &p, Task::Pair)),
        ],
    ));

    if let Some(task) = s.busy {
        body.push(
            words(task.progress(), BODY, p.muted)
                .key("progress")
                .role("status"),
        );
    }
    if let Some(error) = &s.error {
        body.push(words(error, BODY, p.error).key("error").role("alert"));
    }

    col()
        .w_full()
        .h_full()
        .fill(p.background)
        .items_center()
        .px(28.)
        .py(28.)
        .child(col().w_full().max_w(520.).gap(16.).children(body))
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
        ..AppSpec::new("Tot", (560., 600.), || unreachable!(), view)
    };
    App::new(spec)
        .args(tooling_args())
        .init(move || Setup::new(reason, local))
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
