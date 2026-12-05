use gtk::{gio, glib, prelude::*};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::{cell::Cell, ffi::OsStr, rc::Rc, time::Duration};
use webkit2gtk::{
    SettingsExt, UserContentInjectedFrames, UserContentManagerExt, UserScript,
    UserScriptInjectionTime, WebInspectorExt, WebView, WebViewExt,
};

#[derive(Clone, Copy)]
pub(crate) enum PasswordAction {
    Fill,
    Save,
    Forget,
}

#[derive(Deserialize, Serialize)]
struct Credential {
    username: String,
    password: String,
}

impl Credential {
    fn valid(&self) -> bool {
        !self.username.is_empty()
            && self.username.len() <= 1280
            && !self.password.is_empty()
            && self.password.len() <= 16384
    }
}

pub(crate) fn https_origin(url: &Url) -> Option<String> {
    (url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

const PAGE_CHANGED: &str = "The page changed. Open Browser controls to try again.";
const NO_FORM: &str = "Use a sign-in form on this page with a username and one password field.";
const NO_KEYRING: &str =
    "The desktop keyring is unavailable. Check Secret Service and secret-tool.";
const NO_PASSWORD: &str =
    "No saved password was returned. Check that the desktop keyring is unlocked.";
const CANNOT_SAVE: &str = "Couldn't save the password. Check that the desktop keyring is unlocked.";
const CANNOT_FORGET: &str =
    "Couldn't remove a password. It may already be gone or the keyring may be locked.";

const WORLD: &str = "TotPrivatePassword";

pub(super) fn bind_world(view: &WebView) {
    if let Some(manager) = view.user_content_manager() {
        // WebKitGTK discards an unregistered world after evaluation, including the form ticket.
        manager.add_script(&UserScript::for_world(
            "void 0",
            UserContentInjectedFrames::TopFrame,
            UserScriptInjectionTime::Start,
            WORLD,
            &[],
            &[],
        ));
    }
}

fn current_page(view: &WebView, expected: &Url) -> bool {
    !view.is_loading()
        && view.uri().and_then(|uri| Url::parse(&uri).ok()).as_ref() == Some(expected)
        && view.tls_info().is_some_and(|(_, errors)| errors.is_empty())
}

async fn form(
    view: &WebView,
    origin: &str,
    page: &Url,
    operation: &str,
    ticket: &str,
    credential: Option<&Credential>,
) -> Option<String> {
    let arguments = serde_json::json!({
        "origin": origin, "href": page.as_str(), "operation": operation,
        "ticket": ticket, "credential": credential,
    });
    let script = format!("({})({arguments})", include_str!("password_form.js"));
    // Do not return a WebKit error. It may include the evaluated source.
    #[allow(deprecated)]
    let result = view
        .run_javascript_in_world_future(&script, WORLD)
        .await
        .ok()?;
    use javascriptcore::ValueExt;
    let value = result.js_value()?;
    value.is_string().then(|| value.to_str().to_string())
}

async fn keyring(
    origin: &str,
    action: PasswordAction,
    credential: Option<Credential>,
) -> Result<Option<Credential>, &'static str> {
    use gio::SubprocessFlags as Flags;
    let (mut args, input, failed) = match action {
        PasswordAction::Fill => (vec!["lookup"], None, NO_PASSWORD),
        PasswordAction::Save => (
            vec!["store", "--label=Tot Work browser password"],
            Some(serde_json::to_string(&credential).map_err(|_| CANNOT_SAVE)?),
            CANNOT_SAVE,
        ),
        PasswordAction::Forget => (vec!["clear"], None, CANNOT_FORGET),
    };
    args.extend(["application", "tot-rune-work-password-v1", "origin", origin]);
    let mut command = vec![OsStr::new("secret-tool")];
    command.extend(args.into_iter().map(OsStr::new));
    let flags = Flags::STDERR_SILENCE
        | match action {
            PasswordAction::Fill => Flags::STDOUT_PIPE,
            PasswordAction::Save => Flags::STDIN_PIPE | Flags::STDOUT_SILENCE,
            PasswordAction::Forget => Flags::STDOUT_SILENCE,
        };
    let process = gio::Subprocess::newv(&command, flags).map_err(|_| NO_KEYRING)?;
    let timeout = Rc::new(Cell::new(None));
    timeout.set(Some(glib::timeout_add_local_once(
        Duration::from_secs(45),
        {
            let process = process.clone();
            let timeout = timeout.clone();
            move || {
                timeout.take();
                process.force_exit();
            }
        },
    )));
    let output = process.communicate_utf8_future(input).await;
    if let Some(timer) = timeout.take() {
        timer.remove();
    }
    let (output, _) = output.map_err(|_| failed)?;
    if !process.is_successful() {
        return Err(failed);
    }
    if !matches!(action, PasswordAction::Fill) {
        return Ok(None);
    }
    let credential = output
        .filter(|value| value.len() < 106_000)
        .and_then(|value| serde_json::from_str::<Credential>(&value).ok())
        .filter(Credential::valid)
        .ok_or(NO_PASSWORD)?;
    Ok(Some(credential))
}

pub(super) async fn operate(
    view: &WebView,
    action: PasswordAction,
    page: Url,
    visible: impl Fn() -> bool,
) -> &'static str {
    let Some(origin) = https_origin(&page) else {
        return PAGE_CHANGED;
    };
    if !visible() || !current_page(view, &page) {
        return "Open a trusted HTTPS page in the active Work tab to use a password.";
    }
    if let Some(inspector) = view.inspector() {
        inspector.close();
    }
    if let Some(settings) = WebViewExt::settings(view) {
        settings.set_enable_developer_extras(false);
    }
    let navigated = Rc::new(Cell::new(false));
    let handler = view.connect_load_changed({
        let navigated = navigated.clone();
        move |_, _| navigated.set(true)
    });
    let current = || !navigated.get() && visible() && current_page(view, &page);
    let result = operate_on_page(view, action, &page, &origin, current).await;
    view.disconnect(handler);
    result.unwrap_or_else(|message| message)
}

async fn operate_on_page(
    view: &WebView,
    action: PasswordAction,
    page: &Url,
    origin: &str,
    current: impl Fn() -> bool,
) -> Result<&'static str, &'static str> {
    let ticket = uuid::Uuid::new_v4().to_string();
    match action {
        PasswordAction::Save => {
            let credential = form(view, origin, page, "read", &ticket, None)
                .await
                .and_then(|value| serde_json::from_str::<Credential>(&value).ok())
                .filter(Credential::valid)
                .ok_or("Enter the username and password on a supported form before saving.");
            if !current() {
                return Err(PAGE_CHANGED);
            }
            keyring(origin, action, Some(credential?)).await?;
            Ok("Password saved in this desktop’s keyring.")
        }
        PasswordAction::Fill => {
            let ready = form(view, origin, page, "arm", &ticket, None).await;
            if !current() {
                return Err(PAGE_CHANGED);
            }
            if ready.as_deref() != Some("ready") {
                return Err(NO_FORM);
            }
            let credential = keyring(origin, action, None).await?;
            if !current() {
                return Err(PAGE_CHANGED);
            }
            match form(view, origin, page, "fill", &ticket, credential.as_ref())
                .await
                .as_deref()
            {
                Some("filled") => Ok("Password filled. Submit the form when you’re ready."),
                _ => Err("The form changed or has a different username. Nothing was filled."),
            }
        }
        PasswordAction::Forget => {
            keyring(origin, action, None).await?;
            Ok("Saved password removed from this desktop’s keyring.")
        }
    }
}

#[cfg(test)]
#[path = "passwords/tests.rs"]
mod tests;
