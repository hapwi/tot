use crate::{State, desktop_surfaces::ui::secondary_button};
use rune::{AppHandle, Cx, El, TextStyle, Tx, col, row, text};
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
    let check = Arc::clone(&quit.check);
    start(quit, move || check());
}

/// Stops active work too. An update being applied still has to finish.
fn quit_anyway(state: &mut State) {
    if let Some(quit) = &mut state.host_quit {
        start(quit, || Ok(()));
    }
}

fn start(quit: &mut HostQuit, check: impl FnOnce() -> Result<(), String> + Send + 'static) {
    quit.phase = Phase::Checking;
    let window = quit.window.clone();
    std::thread::spawn(move || {
        match crate::desktop_surfaces::hosting::quit_when_idle(check) {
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
            row()
                .gap(8.)
                .child(secondary_button(
                    "host-quit-dismiss".into(), "Dismiss", false, false, &c,
                    |s: &mut State| {
                        if let Some(quit) = &mut s.host_quit {
                            quit.phase = Phase::Idle;
                        }
                    },
                ))
                .child(secondary_button(
                    "host-quit-anyway".into(), "Quit anyway", false, false, &c, quit_anyway,
                ).help("Stops the work that’s still running.")),
        );
    }
    root.child(notice)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{press, settle, state};
    use rune::{Env, Runtime};

    fn refused() -> Runtime<State> {
        let mut s = state("http://127.0.0.1:9", false);
        let window = rune::App::new(rune::AppSpec::new("Tot", (900., 700.), || state("http://127.0.0.1:9", false), view)).handle();
        s.host_quit = Some(HostQuit::new(window, Arc::new(|| Err("A worker is running.".into()))));
        s.host_quit.as_mut().unwrap().phase = Phase::Refused("A worker is running.".into());
        let mut rt = Runtime::new(s, view, (900., 700.), Env::new(true, 1.));
        settle(&mut rt);
        rt
    }

    #[test]
    fn a_refused_quit_can_be_dismissed_or_forced() {
        let mut rt = refused();
        press(&mut rt, "host-quit-dismiss");
        assert!(matches!(rt.state.host_quit.as_ref().unwrap().phase, Phase::Idle));
        let mut rt = refused();
        press(&mut rt, "host-quit-anyway");
        assert!(matches!(rt.state.host_quit.as_ref().unwrap().phase, Phase::Checking));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn closing_the_host_window_quits_unless_a_tray_can_bring_it_back() {
        let mut rt = refused();
        for keep in [false, true] {
            rt.update(move |s, tx| {
                s.host_quit.as_mut().unwrap().phase = Phase::Idle;
                s.surfaces.appearance = crate::appearance::AppearanceStore::new(None);
                s.surfaces.appearance.set_keep_in_tray(keep).unwrap();
                assert!(matches!(crate::on_host_close(s, tx), rune::CloseResponse::Defer));
                assert!(matches!(s.host_quit.as_ref().unwrap().phase, Phase::Checking));
            });
        }
    }
}
