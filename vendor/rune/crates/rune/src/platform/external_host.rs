use std::sync::Arc;

use crate::app::{Activation, App, Shared, WindowRequest};
use crate::{CloseResponse, Env, Runtime, Tx, Waker, WindowHandle};

#[derive(Clone, Default)]
pub struct HostAccessibility {
    #[cfg(feature = "accessibility")]
    root: accesskit_unix::EmbeddedRoot,
}

impl HostAccessibility {
    pub fn plug_id(&self) -> Option<String> {
        #[cfg(feature = "accessibility")]
        return self.root.plug_id();
        #[cfg(not(feature = "accessibility"))]
        None
    }
}

#[must_use]
pub enum HostAction {
    Present(Option<String>),
    Show,
    Hide,
    Minimize,
    Quit,
}

pub struct ExternalHost<S: 'static> {
    runtime: Runtime<S>,
    shared: Arc<Shared<S>>,
    handle: WindowHandle,
    ready: Option<crate::app::OnWindow>,
    released: Option<crate::app::OnWindow>,
    accessibility: Option<crate::a11y::Adapter>,
    announced: bool,
    shown: bool,
    keep_running: bool,
    on_close_request: Option<fn(&mut S, &mut Tx) -> CloseResponse>,
    on_close: Option<fn(&mut S, &mut Tx)>,
    on_quit: Option<fn(&mut S, &mut Tx)>,
    clipboard: crate::clipboard::Client,
    theme: Option<String>,
}

impl<S: 'static> ExternalHost<S> {
    pub fn new(
        mut app: App<S>,
        viewport: (f32, f32),
        scale: f32,
        wake: Waker,
        a11y: HostAccessibility,
    ) -> Self {
        let created = app.on_window.take();
        let ready = app.on_ready.take();
        let released = app.on_window_released.take();
        let keep_running = app.keep_running;
        let on_close_request = app.on_close_request.take();
        let on_close = app.on_close.take();
        let on_quit = app.on_quit.take();
        let mut clipboard = crate::clipboard::Client::default();
        clipboard.connect(wake.clone());
        let (spec, state, shared, config) = app.into_parts(None);
        let theme = crate::tooling::Args::parse().theme;
        let dark = crate::platform::preferences::resolved_linux_dark(theme.as_deref());
        let mut runtime = crate::tooling::runtime_for_configured(
            &spec,
            state,
            viewport,
            Env::new(dark, scale),
            wake.clone(),
            Some(config),
        );
        runtime.core_mut().wall_start = Some(crate::time::now());
        let handle = WindowHandle::new("main");
        handle.set_non_winit_scale(Some(f64::from(scale)));
        shared.connect(wake.clone());
        let mut host = Self {
            runtime,
            shared,
            handle,
            ready,
            released,
            #[cfg(feature = "accessibility")]
            accessibility: Some(crate::a11y::Adapter::embedded(
                a11y.root,
                "Rune controls".into(),
                wake,
            )),
            #[cfg(not(feature = "accessibility"))]
            accessibility: None,
            announced: true,
            shown: false,
            keep_running,
            on_close_request,
            on_close,
            on_quit,
            clipboard,
            theme,
        };
        if let Some(mut created) = created {
            created(&host.handle);
        }
        host.visible(true);
        host
    }

    pub fn runtime(&mut self) -> &mut Runtime<S> {
        &mut self.runtime
    }

    pub fn cursor_name(&self) -> &'static str {
        self.runtime.cursor().css_name()
    }

    pub fn wake_due(&self) -> bool {
        let core = self.runtime.core();
        core.wake_deadline()
            .is_some_and(|deadline| deadline <= core.now_clock())
    }

    /// A due timer can poll a resting view without submitting a frame.
    pub fn timer_needs_frame(&mut self) -> bool {
        if !self.wake_due() {
            return false;
        }
        let Some(stale) = self.runtime.resting_wake() else {
            return true;
        };
        self.clipboard.flush_core(self.runtime.core_mut());
        let needs_frame = stale || self.runtime.stale() || self.runtime.core().shell_request.is_some();
        self.runtime.resting_wake_frame(needs_frame);
        needs_frame
    }

    pub fn refresh_appearance(&mut self) -> bool {
        self.runtime
            .set_system_dark(crate::platform::preferences::resolved_linux_dark(
                self.theme.as_deref(),
            ));
        self.runtime
            .set_system_reduced_motion(crate::platform::preferences::reduced_motion());
        self.runtime.stale()
    }

    pub fn resize(&mut self, viewport: (f32, f32), scale: f32) {
        self.handle.set_non_winit_scale(Some(f64::from(scale)));
        self.runtime.set_viewport(viewport, scale);
    }

    pub fn focus(&mut self, focused: bool) {
        self.runtime.window_focus(focused);
        if let Some(adapter) = &mut self.accessibility {
            adapter.focus(focused);
        }
    }

    pub fn visible(&mut self, visible: bool) {
        self.shown = visible;
        self.runtime.set_live_visible(visible);
        self.shared.set_visible(visible);
        if !visible {
            self.focus(false);
            self.runtime.cancel_pointer();
        }
    }

    pub fn presented(&mut self) {
        self.handle.set_ready(true);
        if let Some(mut callback) = self.ready.take() {
            callback(&self.handle);
        }
    }

    pub fn replace_graphics(
        &mut self,
        renderer: &mut crate::render::Renderer,
        gpu: &crate::render::Gpu,
    ) {
        renderer.attach_gpu(gpu);
        let core = self.runtime.core_mut();
        renderer.attach_text(&mut core.text.atlas);
        core.text.atlas.invalidate();
        core.drop_images();
        self.runtime.invalidate();
    }

    pub fn accepts_ime(&self) -> bool {
        let core = self.runtime.core();
        self.shown && (core.ime_text().is_some() || core.focused_preedit().is_some())
    }

    pub fn drop_local_files(&mut self, files: Vec<std::path::PathBuf>, at: (f32, f32)) -> bool {
        self.runtime.drop_files(files, Some(at));
        self.runtime.frame(0.0);
        self.runtime.core_mut().take_last_drop_claimed()
    }

    pub fn user_close(&mut self) -> Option<HostAction> {
        let hook = self.on_close_request;
        if !self.shown {
            return None;
        }
        if let Some(hook) = hook {
            let mut response = CloseResponse::Close;
            self.runtime.update(|state, tx| {
                response = hook(state, tx);
            });
            self.clipboard.flush_core(self.runtime.core_mut());
            if response == CloseResponse::Defer {
                return None;
            }
        }
        Some(self.programmatic_close())
    }

    fn programmatic_close(&mut self) -> HostAction {
        if self.shown {
            if let Some(hook) = self.on_close {
                self.runtime.update(hook);
            }
            self.visible(false);
        }
        if self.keep_running {
            HostAction::Hide
        } else {
            self.quit()
        }
    }

    fn quit(&mut self) -> HostAction {
        if self.shown {
            if let Some(hook) = self.on_close {
                self.runtime.update(hook);
            }
            self.visible(false);
        }
        if let Some(hook) = self.on_quit.take() {
            self.runtime.update(hook);
        }
        self.clipboard.flush_core(self.runtime.core_mut());
        HostAction::Quit
    }

    fn drain(&mut self) -> Vec<HostAction> {
        self.clipboard.receive_core(self.runtime.core_mut());
        let r = self.shared.drain_window(&mut self.runtime, |_| {});
        if r.woken {
            self.runtime.invalidate();
        }
        if let Some(adapter) = &mut self.accessibility {
            adapter.receive_core(self.runtime.core_mut(), "Tot");
        }
        if r.quit.is_some() {
            return vec![self.quit()];
        }
        let mut actions = Vec::new();
        match r.window {
            Some(WindowRequest::Open(token)) => actions.push(HostAction::Present(token)),
            Some(WindowRequest::Show) => actions.push(HostAction::Show),
            Some(WindowRequest::Hide) => actions.push(HostAction::Hide),
            Some(WindowRequest::Close) => actions.push(self.programmatic_close()),
            None => {}
        }
        match r.activation {
            Some(Activation::Focus) => actions.push(HostAction::Present(None)),
            Some(Activation::Minimize) => actions.push(HostAction::Minimize),
            None => {}
        }
        actions
    }

    pub fn frame(&mut self, dt: f64) -> (Vec<HostAction>, bool) {
        let mut actions = self.drain();
        if actions.iter().any(|a| matches!(a, HostAction::Quit)) {
            return (actions, false);
        }
        let animating = if self.shown {
            self.runtime.frame(dt)
        } else {
            self.runtime.hidden_timer_frame();
            false
        };
        self.clipboard.flush_core(self.runtime.core_mut());
        if let Some(adapter) = &mut self.accessibility {
            adapter.sync_core(self.runtime.core_mut());
        }
        match self.runtime.core_mut().shell_request.take() {
            Some(crate::el::Shell::Quit | crate::el::Shell::Relaunch) => {
                return (vec![self.quit()], false);
            }
            Some(crate::el::Shell::Close) => actions.push(self.programmatic_close()),
            None if self.runtime.take_user_close_request() => actions.extend(self.user_close()),
            _ => (),
        }
        (actions, animating)
    }

    pub fn release(&mut self) {
        if self.announced {
            self.announced = false;
            self.visible(false);
            self.handle.set_ready(false);
            self.accessibility = None;
            if let Some(released) = &mut self.released {
                released(&self.handle);
            }
        }
    }
}

impl<S: 'static> Drop for ExternalHost<S> {
    fn drop(&mut self) {
        self.release();
    }
}

pub fn finish_desktop_exit() {
    if let Some(hook) = crate::quit::fast_exit_hook() {
        hook();
    }
}
