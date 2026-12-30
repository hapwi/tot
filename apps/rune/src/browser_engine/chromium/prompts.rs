//! Native requests stay on the local side of the managed browser boundary.
use super::*;
use browser_pane::{AuthChallenge, BlockedGuardReason, PageDialog, PermissionDecision, PermissionPrompt};

#[derive(Clone, PartialEq)]
pub(crate) enum Request {
    Dialog(PageDialog),
    Permission(PermissionPrompt),
    Auth(AuthChallenge),
    Popup { url: String, count: u32 },
    Blocked(Step),
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Step {
    SignIn,
    File,
    Passkey,
    Permission,
    Dialog,
}

impl Step {
    pub(crate) fn description(self) -> &'static str {
        match self {
            Self::SignIn => "This site requires sign-in. Reload under your control to sign in.",
            Self::File => "This site needs a file. Choose it under your control.",
            Self::Passkey => {
                "This site requested a passkey. Choose another sign-in method or use your default browser."
            }
            Self::Permission => "This site needs a permission decision.",
            Self::Dialog => "This site needs an answer.",
        }
    }
}

#[derive(Clone, PartialEq)]
pub(crate) struct Prompt {
    pub tab: TabId,
    pub request: Request,
    pub armed: bool,
}

impl Engine {
    pub(crate) fn prompt(&self, tab: TabId) -> Option<Prompt> {
        let state = self.state.borrow();
        let prompts = &state.host.tab(state.tabs.get(&tab)?.native)?.prompts;
        let (request, armed) = if let Some(dialog) = prompts.dialog.open() {
            (Request::Dialog(dialog.clone()), prompts.dialog.armed())
        } else if let Some(auth) = prompts.auth.active() {
            (Request::Auth(auth.challenge.clone()), prompts.auth.armed())
        } else if let Some(permission) = prompts.permission.active() {
            (
                Request::Permission(permission.request.clone()),
                prompts.permission.armed(),
            )
        } else if let Some(reason) = prompts.blocked_guard.reason() {
            let step = match reason {
                BlockedGuardReason::Passkey { .. } => Step::Passkey,
                BlockedGuardReason::InheritedPermission { .. } => Step::Permission,
                BlockedGuardReason::Action if prompts.agent_auth_required.is_some() => Step::SignIn,
                BlockedGuardReason::Action => Step::File,
            };
            (Request::Blocked(step), prompts.blocked_guard_armed())
        } else {
            let (url, count, armed) = prompts.popup.blocked()?;
            (Request::Popup { url: url.into(), count }, armed)
        };
        Some(Prompt { tab, request, armed })
    }

    // No prompt text, password, URL or page-specific metadata crosses this boundary.
    pub(crate) fn human_step(&self, tab: TabId) -> Option<Step> {
        match self.prompt(tab)?.request {
            Request::Auth(_) => Some(Step::SignIn),
            Request::Permission(_) => Some(Step::Permission),
            Request::Dialog(_) => Some(Step::Dialog),
            Request::Blocked(step) => Some(step),
            Request::Popup { .. } => None,
        }
    }

    pub(crate) fn answer_prompt(
        &self,
        prompt: &Prompt,
        accept: bool,
        text: String,
        password: Option<String>,
    ) -> bool {
        let tab = prompt.tab;
        if !prompt.armed
            || self.shown.get() != Some(tab)
            || super::super::bot_input(tab)
            || self.prompt(tab).as_ref() != Some(prompt)
        {
            return false;
        }
        let mut state = self.state.borrow_mut();
        let native = state.tabs[&tab].native;
        match &prompt.request {
            Request::Dialog(d) => state.host.answer_dialog(native, d.id, accept, text, false),
            Request::Auth(challenge) => {
                let credentials = if accept {
                    if !browser_pane::prompts::trustworthy_origin(&challenge.origin) {
                        return false;
                    }
                    let Some(password) = password else { return false };
                    Some((text, password))
                } else {
                    None
                };
                state.host.answer_auth(native, challenge.id, credentials)
            }
            Request::Popup { url, .. } => {
                if !accept {
                    return state.host.dismiss_blocked_popup(native);
                }
                if popup_origin(url).is_none() {
                    return false;
                }
                let Some(destination) = state.host.take_blocked_popup_url(native) else {
                    return false;
                };
                drop(state);
                self.open_child(tab, destination, false);
                true
            }
            Request::Blocked(_) => {
                state.host.dismiss_blocked_guard_notice(native);
                true
            }
            Request::Permission(p) => {
                let decision = if accept {
                    PermissionDecision::AllowOnce
                } else {
                    PermissionDecision::BlockOnce
                };
                state.host.answer_permission(native, p.id, decision)
            }
        }
    }
}

/// Show only a parsed destination origin, never a callback parameter or token.
pub(crate) fn popup_origin(url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

#[test]
fn popup_destination_only_displays_safe_origins() {
    assert_eq!(
        popup_origin("https://login.example:8443/callback?code=secret#data").as_deref(),
        Some("https://login.example:8443")
    );
    for url in [
        "javascript:alert()",
        "https://user:pass@example.org",
        "file:///tmp/test",
        "chrome-extension://app/",
    ] {
        assert!(popup_origin(url).is_none());
    }
}

// The managed surface never receives the message, default text, realm, or
// origin. Even an exact ID cannot grant a permission or submit credentials.
impl Engine {
    pub(crate) fn managed_prompt(&self, tab: TabId) -> Option<(&'static str, Value)> {
        if !super::super::bot_input(tab) { return None; }
        let prompt = self.prompt(tab)?;
        let ready = prompt.armed;
        let auth_id = match prompt.request {
            Request::Dialog(d) => return Some(("dialog", json!({
                "dialogId":d.id.to_string(), "kind":d.kind.as_str(), "ready":ready
            }))),
            Request::Blocked(Step::File) => return Some(("fileChooser", json!({"pending":true}))),
            Request::Auth(a) => a.id.to_string(),
            Request::Blocked(Step::SignIn) => {
                let s = self.state.borrow();
                format!("notice-{}", s.host.tab(s.tabs.get(&tab)?.native)?.prompts.agent_auth_id)
            }
            _ => return None,
        };
        Some(("authChallenge", json!({"authChallengeId":auth_id, "ready":ready, "dismissOnly":true})))
    }

    pub(crate) fn consume_blocked_picker(&self, tab: TabId) -> bool {
        if !super::super::bot_input(tab) || self.human_step(tab) != Some(Step::File) { return false; }
        let mut s = self.state.borrow_mut();
        let native = s.tabs[&tab].native;
        s.host.dismiss_blocked_guard_notice(native);
        true
    }

    pub(crate) fn answer_managed_prompt(&self, tab: TabId, args: &Value) -> bool {
        let Some(input) = args.as_object() else { return false };
        let Some(accept) = args["accept"].as_bool() else { return false };
        let Some(prompt) = self.prompt(tab).filter(|p| p.armed && super::super::bot_input(tab)) else {
            return false;
        };
        let mut s = self.state.borrow_mut();
        let native = s.tabs[&tab].native;
        match prompt.request {
            Request::Dialog(d) if args["dialogId"] == d.id.to_string() => {
                let text = match input.get("promptText") {
                    None if input.len() == 2 => String::new(),
                    Some(Value::String(value)) if input.len() == 3 && accept && d.kind.as_str() == "prompt"
                        && value.len() <= 4096 && !value.contains('\0') => value.clone(),
                    _ => return false,
                };
                s.host.answer_dialog(native, d.id, accept, text, false)
            }
            Request::Auth(a) if input.len() == 2 && !accept && args["authChallengeId"] == a.id.to_string() =>
                s.host.answer_auth(native, a.id, None),
            // Chromium has already declined HTTP authentication on a managed
            // tab. Dismiss only the corresponding local sign-in notice.
            Request::Blocked(Step::SignIn) if input.len() == 2 && !accept
                && s.host.tab(native).is_some_and(|t| args["authChallengeId"] == format!("notice-{}", t.prompts.agent_auth_id)) => {
                s.host.dismiss_blocked_guard_notice(native);
                true
            }
            _ => false,
        }
    }
}
