//! Native WebKit content rules from the EasyList/EasyPrivacy snapshot used by Tot 0.79.
//! The original lists and their CC BY-SA notice are in desktop/browser-filter-lists.*.
//! Translate only unqualified whole-host network rules. Unsupported syntax is not broadened.
use flate2::read::GzDecoder;
use serde_json::{Value, json};
use std::{cell::RefCell, collections::BTreeSet, io::Read, rc::Rc};

pub(super) const ID: &str = "tot-domain-filter-v1-20261122";

pub(super) fn identifier(sites: &[String]) -> String {
    use sha2::{Digest, Sha256};
    if sites.is_empty() { return ID.into() }
    use std::fmt::Write;
    let mut id = format!("{ID}-sites-v1-");
    for byte in Sha256::digest(sites.join("\n").as_bytes()) {
        let _ = write!(id, "{byte:02x}");
    }
    id
}

pub(super) fn packaged_rules(sites: &[String]) -> Result<String, String> {
    let mut lists = String::new();
    GzDecoder::new(&include_bytes!("../../../../desktop/browser-filter-lists.txt.gz")[..])
        .take(18 * 1024 * 1024).read_to_string(&mut lists).map_err(|err| err.to_string())?;
    rules(&lists, sites)
}

fn domain(text: &str) -> Option<&str> {
    (text.len() <= 253 && text.contains('.') && text.split('.').all(|label| {
        !label.is_empty() && label.len() <= 63
            && label.as_bytes()[0].is_ascii_alphanumeric()
            && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
            && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) && text.bytes().any(|b| b.is_ascii_alphabetic())).then_some(text)
}
fn beneath(child: &str, parent: &str) -> bool {
    child == parent || child.strip_suffix(parent).is_some_and(|prefix| prefix.ends_with('.'))
}
fn rules(lists: &str, sites: &[String]) -> Result<String, String> {
    let mut ads = BTreeSet::new();
    let mut trackers = BTreeSet::new();
    let mut exceptions = BTreeSet::new();
    let mut privacy = false;
    for line in lists.lines().map(str::trim) {
        if line == "! Title: EasyPrivacy" { privacy = true; }
        if let Some(host) = line.strip_prefix("||").and_then(|line| line.strip_suffix('^')).and_then(domain) {
            if privacy { trackers.insert(host.to_ascii_lowercase()); } else { ads.insert(host.to_ascii_lowercase()); }
        } else if let Some(allow) = line.strip_prefix("@@") {
            // Don't overblock a whole parent if there is even a path-specific exception.
            let target = allow.strip_prefix("||").or_else(|| allow.strip_prefix("|https://")).or_else(|| allow.strip_prefix("|http://"));
            if let Some(host) = target.and_then(|target| target.split(['^', '/', '$', ':', '?', '#']).next()).and_then(domain) {
                exceptions.insert(host.to_ascii_lowercase());
            }
        }
    }
    let preserve = |host: &String| !exceptions.iter().any(|exception| beneath(host, exception) || beneath(exception, host));
    // Keep cold-start compilation bounded and always give the privacy list its own budget.
    let mut domains: BTreeSet<_> = trackers.into_iter().filter(preserve).take(7500).collect();
    domains.extend(ads.into_iter().filter(preserve).take(7500));
    if domains.is_empty() { return Err("The packaged browser filter is empty.".into()); }
    let mut generated: Vec<Value> = domains.into_iter().map(|domain| {
        let pattern = format!("^https?://([^:/?#@]+\\.)?{}[:/]", domain.replace('.', "\\."));
        json!({"trigger": {"url-filter": pattern, "url-filter-is-case-sensitive": true,
            "load-type":["third-party"], "resource-type":["script","image","style-sheet","font","raw","svg-document","media"]},
            "action":{"type":"block"}})
    }).collect();
    // WebKit applies this only when the current top document matches, not to
    // subresources from this host on other sites. Native navigation and redirects
    // use the current top URL without rewriting requests or JS interception.
    if !sites.is_empty() {
        let patterns: Vec<_> = sites.iter().map(|site| {
            let escaped = site.replace('.', "\\.").replace('[', "\\[").replace(']', "\\]");
            format!("^https?://{escaped}\\.?[:/]")
        }).collect();
        generated.push(json!({"trigger": {"url-filter": ".*", "if-top-url": patterns},
            "action": {"type": "ignore-previous-rules"}}));
    }
    serde_json::to_string(&generated).map_err(|err| err.to_string())
}

type Handler<T> = Box<dyn FnOnce(Result<T, String>)>;
enum Status<T> { New, Compiling(Vec<Handler<T>>), Ready(Result<T, String>) }
pub(super) struct Cache<T>(Rc<RefCell<Status<T>>>);
impl<T> Clone for Cache<T> { fn clone(&self) -> Self { Self(self.0.clone()) } }
impl<T> Default for Cache<T> { fn default() -> Self { Self(Rc::new(RefCell::new(Status::New))) } }
impl<T: Clone + 'static> Cache<T> {
    pub fn resolve(&self, start: impl FnOnce(Handler<T>), complete: Handler<T>) {
        let cached = {
            let mut status = self.0.borrow_mut();
            match &mut *status {
                Status::Ready(result) => Some((result.clone(), complete)),
                Status::Compiling(waiting) => { waiting.push(complete); return; }
                Status::New => { *status = Status::Compiling(vec![complete]); None }
            }
        };
        if let Some((result, complete)) = cached {
            complete(result);
        } else {
            let state = self.0.clone();
            start(Box::new(move |result| {
                let old = state.replace(Status::Ready(result.clone()));
                if let Status::Compiling(waiting) = old {
                    for complete in waiting { complete(result.clone()); }
                }
            }));
        }
    }
}

/// The current native policy and at most one compiled variant per window. Updates
/// re-resolve outstanding navigation callbacks against the newest preferences.
pub(super) struct Preferences<T>(Rc<RefCell<(bool, Rc<Vec<String>>, Cache<T>)>>);
impl<T> Clone for Preferences<T> {
    fn clone(&self) -> Self { Self(self.0.clone()) }
}
impl<T> Default for Preferences<T> {
    fn default() -> Self { Self(Rc::new(RefCell::new((true, Rc::default(), Cache::default())))) }
}
impl<T: Clone + 'static> Preferences<T> {
    pub fn update(&self, enabled: bool, sites: Vec<String>) {
        let mut state = self.0.borrow_mut();
        state.0 = enabled;
        if *state.1 != sites {
            state.1 = Rc::new(sites);
            state.2 = Cache::default();
        }
    }
    pub fn resolve<F>(&self, load: F, done: Box<dyn FnOnce(Result<Option<T>, String>)>)
    where F: Fn(Rc<Vec<String>>, Handler<T>) + Clone + 'static {
        let (enabled, sites, cache) = self.0.borrow().clone();
        if !enabled { return done(Ok(None)); }
        let preferences = self.clone();
        let loader = load.clone();
        let requested = sites.clone();
        cache.resolve(|complete| load(sites, complete), Box::new(move |result| {
            let current = {
                let state = preferences.0.borrow();
                state.0 && Rc::ptr_eq(&state.1, &requested)
            };
            if current { done(result.map(Some)); }
            else { preferences.resolve(loader, done); }
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn site_exception_is_dispatched_on_the_top_document_only() {
        let sites = vec!["site.test".into()];
        let result: Vec<Value> = serde_json::from_str(&rules("||tracker.test^", &sites).unwrap()).unwrap();
        assert_eq!(result[0]["action"]["type"], "block");
        assert_eq!(result[1]["action"]["type"], "ignore-previous-rules");
        assert_eq!(result[1]["trigger"]["if-top-url"], json!([r"^https?://site\.test\.?[:/]"]));
        assert_ne!(identifier(&sites), identifier(&[]));
        assert_ne!(identifier(&sites), identifier(&["othersite.test".into()]));
    }

    #[test]
    fn native_rules_only_block_supported_third_party_resources_and_preserve_exceptions() {
        let input = "||tracker.test^\n||ads.test^\n||partial.test^$script\n||excepted.test^\n@@||images.excepted.test/keep.png\n||foo.test/text.js\n";
        let rules: Vec<Value> = serde_json::from_str(&rules(input, &[]).unwrap()).unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0]["trigger"]["url-filter"], r"^https?://([^:/?#@]+\.)?ads\.test[:/]");
        assert_eq!(rules[0]["trigger"]["load-type"], json!(["third-party"]));
        assert!(!rules[0]["trigger"]["resource-type"].as_array().unwrap().contains(&json!("document")));
        assert!(rules.iter().all(|rule| rule["action"]["type"] == "block"));
    }
}
