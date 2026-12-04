//! Starts an installed host without replacing the current native window.
use crate::State;
use rune::{Align, Cursor, Cx, El, Latest, TextStyle, Waker, col, row, text};
use std::sync::Arc;

pub(super) struct Startup {
    start: Arc<dyn Fn() -> Result<(), String> + Send + Sync>,
    result: Latest<Result<(), String>>,
    error: Option<String>,
}

impl Startup {
    pub(super) fn new(start: impl Fn() -> Result<(), String> + Send + Sync + 'static) -> Self {
        Self {
            start: Arc::new(start),
            result: Latest::default(),
            error: None,
        }
    }

    pub(super) fn start(&mut self) {
        self.retry();
    }

    pub(super) fn set_waker(&self, wake: Waker) {
        self.result.set_waker(wake.clone());
        // The host can answer before Rune has a window and a waker.
        if !self.result.is_pending() {
            wake();
        }
    }

    fn retry(&mut self) {
        self.error = None;
        self.result
            .request(Arc::clone(&self.start), |start| start());
    }

    pub(super) fn take(&self) -> Option<Result<(), String>> {
        self.result.take()
    }

    pub(super) fn failed(&mut self, error: String) {
        self.error = Some(error);
    }
}

pub(super) fn view(s: &State, cx: &mut Cx<State>) -> El {
    let Some(startup) = &s.local_startup else {
        return crate::workspace_view::view(s, cx);
    };
    let c = s.surfaces.colors(cx.system_dark());
    s.orb.begin_view(cx.system_reduced_motion());
    s.orb.observe_display_pt(56.);
    let title = if startup.error.is_some() {
        "Tot couldn’t start this computer’s host"
    } else {
        "Starting Tot"
    };
    let mut content = col()
        .w_full()
        .max_w(420.)
        .gap(12.)
        .items_center()
        .child(
            rune::el()
                .size(56., 56.)
                .pixels_fit(s.orb.pixels(), rune::SurfaceFit::Fit)
                .role("img")
                .label("Tot"),
        )
        .child(
            text(title)
                .key("local-host-startup")
                .font(TextStyle::new(20., 600.).lh(26.))
                .color(c.text)
                .wrap()
                .w_full()
                .align(Align::Center)
                .role("status"),
        );
    let message = startup
        .error
        .as_deref()
        .unwrap_or("Connecting to the Tot host on this computer…");
    content = content.child(
        text(message.to_owned())
            .font(TextStyle::new(13., 400.).lh(19.))
            .color(c.secondary)
            .wrap()
            .w_full()
            .align(Align::Center),
    );
    if startup.error.is_some() {
        content = content.child(
            row()
                .key("retry-local-host")
                .h(32.)
                .px(14.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .fill(c.action)
                .border_gradient(1., c.action_top, c.action)
                .role("button")
                .label("Try again")
                .focusable(true)
                .cursor(Cursor::Pointer)
                .child(text("Try again").color(c.on_action))
                .on_press(|s: &mut State| {
                    if let Some(startup) = &mut s.local_startup
                        && startup.error.is_some()
                    {
                        startup.retry();
                    }
                }),
        );
    }
    let band = cx.chrome_insets().top + if cx.titlebar_inset() > 0. { 30. } else { 0. };
    col()
        .w_full()
        .h_full()
        .fill(c.panel)
        .pt(band)
        .px(24.)
        .items_center()
        .justify_center()
        .child(content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn an_early_host_result_wakes_the_window_on_mount() {
        let mut startup = Startup::new(|| Ok(()));
        let (landed, ready) = mpsc::channel();
        startup.result.set_waker(Arc::new(move || {
            let _ = landed.send(());
        }));
        startup.start();
        ready.recv_timeout(Duration::from_secs(2)).unwrap();

        let (mounted, wake) = mpsc::channel();
        startup.set_waker(Arc::new(move || {
            let _ = mounted.send(());
        }));
        wake.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(startup.take(), Some(Ok(())));
    }
}
