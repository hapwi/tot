//! At most one live document per window. All other cards stay as image
//! previews. The private frame never enters tab history or agent tab lists.
use super::{Browser, Cmd, El, TabId, next_tab_id};
use crate::Page;

pub(super) struct Active {
    page: Page,
    attachment: String,
    id: TabId,
    html: String,
    size: (f32, f32),
}

impl Browser {
    pub(crate) fn open_visual(&mut self, page: Page, attachment: String, html: String) {
        self.close_visual();
        self.inline = Some(Active { page, attachment, id: next_tab_id(), html, size: (728., 480.) });
    }

    pub(crate) fn close_visual(&mut self) {
        if let Some(frame) = self.inline.take() {
            self.opened.remove(&frame.id);
            self.send(Cmd::Close { id: frame.id });
        }
    }

    pub(crate) fn retain_visual(&mut self, page: &Page) -> bool {
        if self.inline.as_ref().is_some_and(|v| v.page != *page) {
            self.close_visual();
            return true;
        }
        false
    }

    pub(super) fn mount_visual(&mut self) -> bool {
        let Some(frame) = &self.inline else { return false };
        if !self.opened.insert(frame.id) { return false; }
        self.send(Cmd::OpenArtifact { id: frame.id, html: frame.html.clone() });
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        if let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref()) {
            engine.inline_size(frame.id, frame.size.0, frame.size.1);
        }
        true
    }

    pub(crate) fn visual_frame(&self, attachment: &str, key: String, size: (f32, f32), dark: bool) -> Option<El> {
        #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
        {
            use crate::{State, browser_engine::chromium::Input};
            let frame = self.inline.as_ref().filter(|v| v.attachment == attachment)?;
            let id = frame.id;
            let engine = self.engine.as_ref()?;
            let surface = engine.chromium_surface(id)?;
            engine.chromium_scheme(dark);
            let view = rune::el().key(key.clone()).size(size.0, size.1).clip_rounded(9.)
                .focusable(true).role("group").label("Interactive visual");
            let send = move |s: &mut State, input| {
                if s.browser.inline.as_ref().is_some_and(|v| v.id == id) && let Some(e) = &s.browser.engine {
                    e.chromium_input(id, input);
                }
            };
            let view = surface.draw(view).surface_unscaled(!surface.is_downscaled())
                .surface_anchor(rune::Align::Start, rune::Align::Start)
                .on_drawn_layout_tx(move |s: &mut State, [_, _, w, h], tx| {
                    if w > 0. && h > 0. && let Some(v) = &mut s.browser.inline
                        && v.id == id && v.size != (w, h)
                        && let Some(e) = s.browser.engine.as_ref().and_then(|e| e.chromium.as_ref()) {
                        v.size = (w, h);
                        e.inline_size(id, w, h);
                    }
                    tx.live_only();
                })
                .on_focus_change(move |s: &mut State, focus, _| {
                    if focus { send(s, Input::Focus); }
                })
                .on_key_preview(move |s: &mut State, ev, _| {
                    if ev.key == rune::Key::Escape {
                        s.browser.close_visual();
                        return true;
                    }
                    !ev.mods.alt && s.browser.engine.as_ref().is_some_and(|e| e.chromium_key(id, ev, true))
                })
                .on_key_up(move |s: &mut State, ev, _| {
                    s.browser.engine.as_ref().is_some_and(|e| e.chromium_key(id, ev, false))
                })
                .on_drag(move |s: &mut State, d, tx| {
                    if d.phase == rune::Phase::Down { tx.focus(&key, false); }
                    let (x, y, mods) = (d.x, d.y, tx.mods());
                    send(s, match d.phase {
                        rune::Phase::Move => Input::Move { x, y, mods, leave: false },
                        _ => Input::Button { x, y, button: tx.button(), up: d.phase == rune::Phase::Up,
                            clicks: d.clicks, mods },
                    });
                    tx.live_only();
                })
                .drag_threshold(0.)
                .on_pointer_move_local(move |s: &mut State, p, tx| {
                    if !p.pressing { send(s, Input::Move { x:p.x, y:p.y, mods:tx.mods(), leave:false }); }
                    tx.live_only();
                })
                .on_hover_change(move |s: &mut State, inside, tx| {
                    if !inside { send(s, Input::Move { x:-1., y:-1., mods:tx.mods(), leave:true }); }
                    tx.live_only();
                });
            Some(view)
        }
        #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
        {
            let _ = (attachment, key, size, dark);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inline_visual_keeps_tabs_private_and_releases_on_navigation() {
        let mut browser = Browser::new();
        let count = browser.tabs.len();
        let page = Page::default();
        browser.open_visual(page.clone(), "first".into(), "<p>A</p>".into());
        let previous = browser.inline.as_ref().unwrap().id;
        assert!(!browser.retain_visual(&page));
        browser.open_visual(page, "second".into(), "<p>B</p>".into());
        assert_ne!(previous, browser.inline.as_ref().unwrap().id);
        assert_eq!(browser.tabs.len(), count);
        assert!(browser.retain_visual(&Page::Project("other".into())));
        assert!(browser.inline.is_none());
    }
}
