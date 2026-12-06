use crate::State;
use rune::{AppHandle, Cx, El, TextStyle, Tx, col, text};
use std::sync::Arc;

pub(super) struct HostQuit {
    window: AppHandle<State>,
    check: Arc<dyn Fn() -> Result<(), String> + Send + Sync>,
    phase: Phase,
}

enum Phase {
    Idle,
    Checking,
    Refused(String),
}

impl HostQuit {
    pub(super) fn new(
        window: AppHandle<State>,
        check: Arc<dyn Fn() -> Result<(), String> + Send + Sync>,
    ) -> Self {
        Self {
            window,
            check,
            phase: Phase::Idle,
        }
    }
}

pub(super) fn request(state: &mut State, tx: &mut Tx) {
    let Some(quit) = &mut state.host_quit else {
        tx.quit();
        return;
    };
    if matches!(quit.phase, Phase::Checking) {
        return;
    }
    quit.phase = Phase::Checking;
    let window = quit.window.clone();
    let check = Arc::clone(&quit.check);
    std::thread::spawn(move || {
        match crate::desktop_surfaces::hosting::quit_when_idle(|| check()) {
            Ok(()) => window.quit(),
            Err(error) => {
                window.update(move |state, _| {
                    if let Some(quit) = &mut state.host_quit {
                        quit.phase = Phase::Refused(error);
                    }
                });
                window.open();
            }
        }
    });
}

pub(super) fn view(state: &State, cx: &mut Cx<State>) -> El {
    let root = crate::local_startup::view(state, cx);
    let Some(quit) = &state.host_quit else {
        return root;
    };
    let (message, role) = match &quit.phase {
        Phase::Idle => return root,
        Phase::Checking => ("Checking whether Tot can quit…", "status"),
        Phase::Refused(error) => (error.as_str(), "alert"),
    };
    let c = state.surfaces.colors(cx.system_dark());
    let mut notice = col()
        .pin(None, Some(16.), Some(16.), Some(16.))
        .max_w(420.)
        .padding(12.)
        .gap(8.)
        .radius(8.)
        .fill(c.panel)
        .border_gradient(1., c.edge_top, c.edge)
        .child(
            text(message.to_owned())
                .font(TextStyle::new(13., 500.))
                .color(c.text)
                .wrap()
                .role(role),
        );
    if matches!(quit.phase, Phase::Refused(_)) {
        notice = notice.child(
            text("Dismiss")
                .color(c.text)
                .role("button")
                .focusable(true)
                .on_press(|s: &mut State| {
                    if let Some(quit) = &mut s.host_quit {
                        quit.phase = Phase::Idle;
                    }
                }),
        );
    }
    root.child(notice)
}
