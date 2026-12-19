//! UI-only commands. Extension grants and popup surfaces never enter the agent page protocol.
use super::*;
use crate::browser_extensions::{Command, Snapshot};

#[derive(Default)]
pub(super) struct Client {
    pub snapshot: Snapshot,
    pub actions: Vec<browser_pane::ExtensionActionSnapshot>,
    pub busy: bool,
    pub error: Option<String>,
}

impl Browser {
    fn extension_engine(&self) -> Option<&crate::browser_engine::chromium::Engine> {
        self.engine.as_ref()?.chromium.as_ref()
    }

    pub(super) fn poll_extensions(&mut self) -> bool {
        let Some(engine) = self.extension_engine() else {
            return false;
        };
        if self.panel.is_some()
            || !self.route_visible
            || self
                .tab()
                .is_none_or(|t| !t.shareable() || t.bot_controlled())
        {
            engine.dismiss_popup();
        }
        let Some(update) = engine.extension_update() else {
            return false;
        };
        let stale_review = update.snapshot.review.is_some() && !update.busy
            && self.panel != Some(Panel::Extensions);
        let installed = !update.busy && update.error.is_none() && update.snapshot.review.is_none()
            && self.extension_runtime.snapshot.review.as_ref().is_some_and(|review| {
                review.replaces.is_none() && update.snapshot.installed.iter().any(|ext| ext.id == review.id)
            });
        self.extension_runtime = Client {
            snapshot: update.snapshot,
            actions: update.actions,
            busy: update.busy,
            error: update.error,
        };
        if stale_review {
            self.extension_command(Command::Cancel);
        } else if installed && self.panel == Some(Panel::Extensions) {
            self.dismiss_panel();
        }
        true
    }

    pub(super) fn extension_command(&mut self, command: Command) {
        let result = self
            .extension_engine()
            .ok_or_else(|| "Open the Chromium browser to manage extensions.".to_string())
            .and_then(|e| e.extension_command(command));
        self.extension_runtime.busy = result.is_ok();
        self.extension_runtime.error = result.err();
    }

    pub(super) fn click_extension(&mut self, id: &str) {
        if self.tab().is_none_or(|t| !t.shareable() || t.blank()) || !self.user_input(self.active) {
            self.notice = Some("Take control of a regular webpage to use this extension.".into());
            return;
        }
        self.dismiss_panel();
        if !self
            .extension_engine()
            .is_some_and(|e| e.click_extension(self.tabs[self.active].id, id))
        {
            self.notice = Some("This extension isn’t available on this tab.".into());
        }
    }
}

pub(super) fn popup<S: 'static>(
    b: &Browser,
    get: fn(&mut S) -> &mut Browser,
    c: &ThemeColors,
) -> Option<El> {
    let tab = b.tab()?;
    if !tab.shareable() || tab.bot_controlled() || tab.blank() {
        return None;
    }
    let [_, _, w, h] = b.panel_rect?;
    let surface = b
        .extension_engine()?
        .popup_view::<S>(b.scale, [w, h], move |s, id| {
            get(s).engine.as_mut()?.chromium.as_mut()?.popup_host(id)
        })?;
    Some(
        col()
            .key("browser-extension-popup")
            .role("dialog")
            .label("Extension")
            .pin(None, Some(5.), Some(7.), None)
            .raise()
            .radius(10.)
            .padding(1.)
            .fill(c.card)
            .border(1., c.edge)
            .clip_rounded(10.)
            .on_layout_tx(move |s: &mut S, _, tx| {
                if get(s).extension_engine().is_some_and(|engine| engine.take_popup_focus()) {
                    tx.focus_when_shown("browser-extension-content", true);
                }
            })
            .child(surface)
            .focus_return("browser-extensions")
            .modal_tx(true, move |s: &mut S, tx| {
                if let Some(engine) = get(s).extension_engine() {
                    engine.dismiss_popup();
                }
                tx.instant();
            }),
    )
}
