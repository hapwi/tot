//! Closed browser operation vocabulary. Arguments are JSON data in an isolated
//! script world, never remote source, CDP commands, or credentials.
use serde_json::{Map, Value, json};

fn aria_ref(value: &str) -> bool {
    value.strip_prefix("aria-ref=").is_some_and(|id|
        !id.is_empty() && id.len() <= 32 && id.bytes().all(|c| c.is_ascii_alphanumeric()))
}

// A single page key, never an OS shortcut, clipboard read or arbitrary chord.
fn safe_key(input: &Map<String, Value>) -> bool {
    let Some(key) = input.get("key").and_then(Value::as_str) else { return false };
    let valid = matches!(key, "Enter" | "Escape" | "Space" | "Tab" | "ArrowUp" | "ArrowDown"
        | "ArrowLeft" | "ArrowRight" | "Home" | "End" | "PageUp" | "PageDown" | "Backspace" | "Delete")
        || key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric();
    if !valid { return false; }
    let Some(modifiers) = input.get("modifiers") else { return true };
    let Some(list) = modifiers.as_array().filter(|v| v.len() <= 4) else { return false };
    let mut command = false;
    for (i, modifier) in list.iter().enumerate() {
        if list[..i].contains(modifier) { return false; }
        match modifier.as_str() {
            Some("Shift") => {}
            Some("Alt" | "Control" | "Meta" | "ControlOrMeta") if !command => command = true,
            _ => return false,
        }
    }
    !command || matches!(key, "Enter" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home"
        | "End" | "Backspace" | "Delete" | "a" | "A" | "z" | "Z" | "y" | "Y" | "k" | "K")
}

#[derive(Clone)]
pub(crate) struct PageAction { kind: &'static str, input: Value, scope: Option<uuid::Uuid> }
impl PageAction {
    #[cfg(all(feature = "chromium", any(target_os = "macos", target_os = "linux")))]
    pub(super) fn is_read(&self) -> bool {
        matches!(self.kind, "snapshot" | "wait_for")
    }
    pub(crate) fn decode(kind: &str, input: &Map<String, Value>) -> Option<Self> {
        let (kind, fields): (&'static str, &[&str]) = match kind {
            "set_appearance" => ("set_appearance", &["colorScheme"]),
            "snapshot" => ("snapshot", &["includeImage", "confirm"]),
            "wait_for" => ("wait_for", &["locator", "selector", "text", "urlIncludes", "timeoutMs"]),
            "click" => ("click", &["locator", "selector", "x", "y", "button", "clickCount", "timeoutMs"]),
            "hover" => ("hover", &["locator", "selector", "x", "y", "timeoutMs"]),
            "drag" => ("drag", &["source", "target", "timeoutMs"]),
            "upload" => ("upload", &["locator", "paths", "timeoutMs"]),
            "type" => ("type", &["locator", "selector", "text", "clear", "timeoutMs"]),
            "press" => ("press", &["key", "modifiers", "timeoutMs"]),
            "scroll" => ("scroll", &["locator", "selector", "x", "y", "deltaX", "deltaY", "timeoutMs"]),
            "select" => ("select", &["locator", "selector", "values", "timeoutMs"]),
            _ => return None,
        };
        if input.keys().any(|key| !fields.contains(&key.as_str())) { return None; }
        let optional_string = |key, limit| input.get(key).is_none_or(|v| {
            v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= limit)
        });
        let optional_number = |key, min, max| input.get(key).is_none_or(|v| {
            v.as_f64().is_some_and(|n| n >= min && n <= max)
        });
        let locator = input.get("locator").or_else(|| input.get("selector"));
        if input.contains_key("locator") && input.contains_key("selector") { return None; }
        if let Some(locator) = locator {
            let locator = locator.as_str()?.strip_prefix("css=").unwrap_or(locator.as_str()?);
            // Disallow attribute probes, pseudo-selectors, paths into embedded private frames,
            // and general Playwright selector engines. Use the latest aria-ref or simple CSS.
            let valid = if let Some(id) = locator.strip_prefix("aria-ref=") {
                !id.is_empty() && id.len() <= 32 && id.bytes().all(|c| c.is_ascii_alphanumeric())
            } else {
                !locator.is_empty() && locator.len() <= 256 && locator.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-#. >".contains(&c))
            };
            if !valid && !allows_named_selector(locator) { return None; }
        }
        let point = input.contains_key("x") && input.contains_key("y");
        if input.contains_key("x") != input.contains_key("y") || (point && locator.is_some())
            || !optional_number("x", 0., 3840.) || !optional_number("y", 0., 3840.) {
            return None;
        }
        if input.get("timeoutMs").is_some_and(|v| !matches!(v.as_u64(), Some(1..=30000))) { return None; }
        let valid = match kind {
            "set_appearance" => input.get("colorScheme").is_some_and(|v| matches!(v.as_str(), Some("system" | "dark" | "light"))),
            "snapshot" => input.get("includeImage").is_none_or(Value::is_boolean),
            "wait_for" => (locator.is_some() || input.contains_key("text") || input.contains_key("urlIncludes"))
                && optional_string("text", 1024) && optional_string("urlIncludes", 1024)
                && input.get("timeoutMs").is_none_or(|v| v.as_u64().is_some_and(|n| (1..=30000).contains(&n)))
                && ["text", "urlIncludes"].iter().all(|k| input.get(*k).is_none_or(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))),
            "click" => (point || locator.is_some())
                && input.get("button").is_none_or(|v| matches!(v.as_str(), Some("left" | "middle" | "right")))
                && input.get("clickCount").is_none_or(|v| matches!(v.as_u64(), Some(1..=3))),
            "hover" => point || locator.is_some(),
            "drag" => input.get("source") != input.get("target") && ["source", "target"].iter()
                .all(|key| input.get(*key).and_then(Value::as_str).is_some_and(aria_ref)),
            "upload" => locator.is_none_or(|v| v.as_str().is_some_and(aria_ref))
                && input.get("paths").and_then(Value::as_array).is_some_and(|paths|
                    paths.len() <= 8 && paths.iter().all(|path| path.as_str().is_some_and(|path| {
                        let p = std::path::Path::new(path);
                        p.is_absolute() && path.len() <= 4096 && !path.chars().any(char::is_control)
                            && !p.components().any(|c| matches!(c, std::path::Component::ParentDir))
                    }))),
            "type" => input.get("text").and_then(Value::as_str).is_some_and(|text| text.len() <= 8192
                && !text.contains('\0') && (!text.is_empty() || input.get("clear") == Some(&Value::Bool(true))))
                && input.get("clear").is_none_or(Value::is_boolean),
            "press" => safe_key(input),
            "scroll" => (input.contains_key("deltaX") || input.contains_key("deltaY"))
                && optional_number("deltaX", -10_000., 10_000.) && optional_number("deltaY", -10_000., 10_000.),
            "select" => locator.is_some() && input.get("values").and_then(Value::as_array)
                .is_some_and(|v| v.len() <= 100 && v.iter().all(|item| item.as_str().is_some_and(|s| s.len() <= 256))),
            _ => false,
        };
        if !valid { return None; }
        if let Some(confirm) = input.get("confirm")
            && !confirm.as_array().is_some_and(|v| v.len() <= 16
                && v.iter().all(|s| s.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 256))) { return None; }
        Some(Self { kind, input: Value::Object(input.clone()), scope: None })
    }

    #[cfg(all(feature = "chromium", any(target_os = "macos", target_os = "linux")))]
    pub(super) fn budget(&self) -> u64 {
        if self.kind == "upload" { 120_000 }
        else { self.input["timeoutMs"].as_u64().unwrap_or(15_000) }
    }

    pub(crate) fn probe_timeout(&mut self, ms: u64) {
        self.input["timeoutMs"] = json!(ms);
    }

    pub(crate) fn in_scope(mut self, scope: uuid::Uuid) -> Self {
        self.scope = Some(scope);
        self
    }

    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    pub(super) fn browse_input(self) -> (&'static str, Value, Option<uuid::Uuid>) {
        (self.kind, self.input, self.scope)
    }

    pub(super) fn appearance(&self) -> Option<super::PageAppearance> {
        if self.kind != "set_appearance" { return None; }
        serde_json::from_value(self.input["colorScheme"].clone()).ok()
    }

    pub(super) fn script(&self, url: &str, request: u64) -> String {
        if let Some(scheme) = self.appearance() { return appearance_script(scheme); }
        // The script itself is compiled in. Serialize data once at the call boundary.
        let data = json!({ "kind": self.kind, "input": self.input, "url": url,
            "scope": self.scope.map(|scope| scope.to_string()), "refPrefix": format!("r{request}x") });
        format!("({})({data})", include_str!("safe_action.js"))
    }

    pub(super) fn result(text: &str) -> Option<Value> {
        if text.len() > 48 * 1024 { return None; }
        match serde_json::from_str(text).ok()? {
            value @ Value::Object(_) => Some(value),
            _ => None,
        }
    }
}

pub(super) fn appearance_script(scheme: super::PageAppearance) -> String {
    format!("({})({})", include_str!("preview_appearance.js"), json!(scheme))
}

fn allows_named_selector(locator: &str) -> bool {
    #[cfg(all(any(target_os = "macos", target_os = "linux"), feature = "chromium"))]
    { super::chromium_requested() && named_selector(locator).is_some() }
    #[cfg(not(all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
    { let _ = locator; false }
}

/// A literal label or an exact ARIA name. No selector chaining, cross-frame
/// traversal, arbitrary expressions, or special selector engine supplied by agents.
#[cfg(any(test, all(any(target_os = "macos", target_os = "linux"), feature = "chromium")))]
pub(super) fn named_selector(locator: &str) -> Option<String> {
    let (engine, name) = if let Some(text) = locator.strip_prefix("text=") {
        ("internal:text".to_owned(), text)
    } else {
        let (role, name) = locator.strip_prefix("role=")?.split_once("[name=")?;
        if !matches!(role, "link" | "button" | "tab" | "menuitem" | "heading" | "listitem" | "row") { return None; }
        (format!("internal:role={role}"), name.strip_suffix(']')?)
    };
    let name = name.trim();
    let name = name.strip_prefix('\'').and_then(|s| s.strip_suffix('\''))
        .or_else(|| name.strip_prefix('"').and_then(|s| s.strip_suffix('"'))).unwrap_or(name);
    if name.is_empty() || name.len() > 160 || name.contains(">>") || name.contains(['[', ']']) ||
        name.chars().any(char::is_control) { return None; }
    let json_name = serde_json::to_string(name).ok()?;
    if engine == "internal:text" { Some(format!("{engine}={json_name}s")) }
    else { Some(format!("{engine}[name={json_name}s]")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chromium_named_targets_are_exact_safe_literals() {
        assert_eq!(named_selector("text=Box Score").as_deref(), Some("internal:text=\"Box Score\"s"));
        assert_eq!(named_selector("role=link[name='Box Score']").as_deref(),
            Some("internal:role=link[name=\"Box Score\"s]"));
        assert!(named_selector("text=Box Score >> frame >> input").is_none());
        assert!(named_selector("role=link[name='Box Score'][name='Other']").is_none());
    }

    #[test]
    fn cannot_request_cdp_or_evaluate_or_smuggle_an_expression() {
        for (kind, input) in [
            ("evaluate", json!({"expression":"document.cookie"})),
            ("click", json!({"selector":"input[value^=secret]"})),
            ("click", json!({"locator":"aria-ref=r1x2", "script":"document.cookie"})),
            ("snapshot", json!({"save":true, "path":"/tmp/a.png"})),
            ("press", json!({"key":"Control+V"})),
            ("press", json!({"key":"v", "modifiers":["Meta"]})),
            ("drag", json!({"source":"aria-ref=e2", "target":"#unseen"})),
            ("click", json!({"x":10, "y":20, "clickCount":4})),
            ("upload", json!({"paths":["/tmp/../private"]})),
            ("upload", json!({"paths":["relative"]})),
            ("press", json!({"key":"Enter", "locator":"#background"})),
        ] {
            assert!(PageAction::decode(kind, input.as_object().unwrap()).is_none());
        }
        let input = json!({"locator":"aria-ref=r2x4", "text":"\\\"), evil() //"});
        assert!(PageAction::decode("type", input.as_object().unwrap()).is_some());
        for (kind, input) in [
            ("click", json!({"locator":"aria-ref=r1x2","button":"right","clickCount":2})),
            ("press", json!({"key":"Tab","modifiers":["Shift"]})),
            ("press", json!({"key":"Enter","modifiers":["Control"]})),
            ("type", json!({"clear":true,"text":""})),
            ("hover", json!({"x":0,"y":20})),
            ("drag", json!({"source":"aria-ref=e1","target":"aria-ref=e2"})),
            ("upload", json!({"paths":[]})),
        ] {
            assert!(PageAction::decode(kind, input.as_object().unwrap()).is_some());
        }
    }
}
