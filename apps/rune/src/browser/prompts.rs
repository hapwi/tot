//! Page questions are answered by the user in Rune, outside the web surface.
use super::*;
use crate::browser_engine::chromium::prompts::{Prompt, Request, popup_origin};
use browser_pane::{DialogKind, PermissionKind};

#[derive(Default)]
pub(super) struct Ui {
    current: Option<Prompt>,
    input: Option<TextEdit>,
    password: Option<TextEdit>,
}

impl Browser {
    pub(super) fn poll_prompt(&mut self) -> bool {
        let next = self.tab().filter(|t| !t.blank() && !t.floating)
            .and_then(|t| self.engine.as_ref()?.chromium.as_ref()?.prompt(t.id));
        let ui = &mut self.site_prompt;
        if next == ui.current { return false; }
        // Arming a button must not overwrite an edit already in progress.
        if ui.current.as_ref().map(|p| (p.tab, &p.request)) != next.as_ref().map(|p| (p.tab, &p.request)) {
            ui.password = None;
            ui.input = match next.as_ref().map(|p| &p.request) {
                Some(Request::Dialog(d)) if d.kind == DialogKind::Prompt => Some(TextEdit::new(&d.default_text)),
                Some(Request::Auth(a)) if browser_pane::prompts::trustworthy_origin(&a.origin) => {
                    ui.password = Some(TextEdit::new("").secure());
                    Some(TextEdit::new(""))
                }
                _ => None,
            };
        }
        ui.current = next;
        true
    }

    pub(super) fn cancel_site_prompt(&mut self) -> bool {
        let Some(prompt) = self.site_prompt.current.clone() else { return false };
        if self.tab().is_none_or(|tab| tab.id != prompt.tab || tab.bot_controlled()) { return false; }
        self.answer_site_prompt(&prompt, false);
        true
    }

    fn answer_site_prompt(&mut self, prompt: &Prompt, accept: bool) {
        if self.tab().is_none_or(|t| t.id != prompt.tab || t.bot_controlled()) || !self.user_input(self.active) {
            return;
        }
        if self.site_prompt.current.as_ref() != Some(prompt) { return; }
        let value = self.site_prompt.input.as_ref().map(|v| v.text.clone()).unwrap_or_default();
        let password = self.site_prompt.password.as_ref().filter(|_| accept).map(|p| p.text.clone());
        if let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref())
            && engine.answer_prompt(prompt, accept, value, password)
        {
            self.site_prompt = Ui::default();
        }
    }
}

pub(super) fn bar<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    let tab = b.tab()?;
    let prompt = b.site_prompt.current.as_ref().filter(|p| p.tab == tab.id)?;
    let mut body = col().key("browser-site-request").w_full().px(12.).py(8.).gap(6.).fill(c.card);
    if tab.bot_controlled() {
        let step = b.engine.as_ref()?.chromium.as_ref()?.human_step(tab.id)?;
        return Some(body.child(text(format!("{} Take control to continue.", step.description()))
            .font(NOTE).color(c.text).wrap().role("status")));
    }
    let destination;
    let (origin, message, cancel, confirm) = match &prompt.request {
        Request::Dialog(d) => {
            let (cancel, confirm) = match d.kind {
                DialogKind::Alert => (None, "OK"),
                DialogKind::Leave => (Some("Stay"), "Leave page"),
                _ => (Some("Cancel"), "OK"),
            };
            let message = if d.kind == DialogKind::Leave { "Leave this page? Your changes may be lost.".into() } else { d.message.clone() };
            (&d.origin, message, cancel, confirm)
        }
        Request::Blocked(step) => {
            let answer = prompt.clone();
            return Some(row().w_full().items_center().px(10.).py(6.).gap(6.).fill(c.card)
                .child(text(step.description()).font(NOTE).color(c.text).grow(1.).min_w(0.).wrap().role("status"))
                .child(controls::button("browser-site-dismiss", "Dismiss", prompt.armed, c,
                    move |s: &mut S, _| get(s).answer_site_prompt(&answer, false))));
        }
        Request::Auth(a) => {
            let message = if b.site_prompt.password.is_some() { "Sign in to this site" }
                else { "Tot can’t send a password over this connection." };
            (&a.origin, message.into(), Some("Cancel"), "Sign in")
        }
        Request::Popup { url, count } => {
            destination = popup_origin(url).unwrap_or_default();
            let message = if destination.is_empty() { "This pop-up address can’t be opened.".into() }
                else if *count > 1 { format!("{count} pop-ups blocked. Open the most recent one?") }
                else { "Pop-up blocked. Open in a new tab?".into() };
            (&destination, message, Some("Dismiss"), "Open tab")
        }
        Request::Permission(p) => {
            let kinds = p.kinds.iter().map(|kind| match kind {
                PermissionKind::Camera => "use your camera",
                PermissionKind::Microphone => "use your microphone",
                PermissionKind::Location => "see your location",
                PermissionKind::Notifications => "send notifications",
                PermissionKind::ClipboardRead => "read your clipboard",
            }).collect::<Vec<_>>().join(" and ");
            (&p.origin, format!("Allow this site to {kinds}?"), Some("Block"), "Allow this visit")
        }
    };
    let trusted = browser_pane::prompts::trustworthy_origin(origin);
    let enabled = prompt.armed && match &prompt.request {
        Request::Dialog(_) => true,
        Request::Popup { .. } => !origin.is_empty(),
        _ => trusted,
    };
    let yes = prompt.clone();
    let no = prompt.clone();
    body = body.child(text(if origin.is_empty() { "This page" } else { origin }).font(HEADING).color(c.text).wrap_anywhere())
        .child(col().w_full().max_h(96.).scroll(ScrollSpec::default())
            .child(text(&message).font(ROW).color(c.secondary).wrap_anywhere()));
    if let Some(input) = &b.site_prompt.input {
        let auth = b.site_prompt.password.is_some();
        let label = if auth { "Username" } else { "Response" };
        let submit = prompt.clone();
        body = body.child(controls::inset_field(text_input(input, FIELD).key("browser-prompt-input").single_line()
            .grow(1.).min_w(0.).color(c.text).label(label).placeholder(label, c.muted)
            .on_submit(move |s: &mut S, tx| {
                if auth { tx.focus("browser-auth-password", false); }
                else { get(s).answer_site_prompt(&submit, true); }
            })
            .on_edit(move |s: &mut S| get(s).site_prompt.input.get_or_insert_with(|| TextEdit::new(""))), c));
    }
    if let Some(password) = &b.site_prompt.password {
        let submit = prompt.clone();
        body = body.child(controls::inset_field(text_input(password, FIELD).key("browser-auth-password")
            .single_line().secure().grow(1.).min_w(0.).color(c.text).label("Password").placeholder("Password", c.muted)
            .on_submit(move |s: &mut S, _| get(s).answer_site_prompt(&submit, true))
            .on_edit(move |s: &mut S| get(s).site_prompt.password.get_or_insert_with(|| TextEdit::new("").secure())), c));
    }
    Some(body.child(row().w_full().gap(6.).justify_end().flex_wrap()
        .children(cancel.map(|label| controls::button("browser-site-cancel", label, prompt.armed, c,
            move |s: &mut S, _| get(s).answer_site_prompt(&no, false))))
        .child(controls::primary("browser-site-accept", confirm, enabled, c,
            move |s: &mut S, _| get(s).answer_site_prompt(&yes, true)))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use browser_pane::PermissionPrompt;
    use rune::{Env, Runtime};

    #[test]
    fn permission_controls_belong_to_the_requesting_tab() {
        let mut b = Browser::new();
        b.new_tab("https://example.org/");
        let tab = b.tab().unwrap().id;
        b.site_prompt.current = Some(Prompt {
            tab,
            armed: true,
            request: Request::Permission(PermissionPrompt {
                id: 7,
                origin: "https://call.example.org".into(),
                top_origin: "https://example.org".into(),
                kinds: vec![PermissionKind::Camera, PermissionKind::Microphone],
                is_media: true,
            }),
        });
        let mut rt = Runtime::new(b, |b, _| view(b, |b| b, &[], &ThemeColors::new(true)),
            (320., 600.), Env::new(true, 1.));
        rt.frame(0.);
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("https://call.example.org")));
        for key in ["browser-site-cancel", "browser-site-accept"] {
            let [x, _, w, h] = rt.elements().iter().find(|e| e.key.as_deref() == Some(key)).unwrap().rect;
            assert!(x >= 0. && w > 0. && h > 0. && x + w <= 320.);
        }
        rt.state.new_tab("https://another.example/");
        assert!(bar(&rt.state, |b: &mut Browser| b, &ThemeColors::new(true)).is_none());
    }
}
