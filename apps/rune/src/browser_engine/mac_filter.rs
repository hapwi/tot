use super::filter;
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKWebView};
use std::{cell::RefCell, rc::Rc};

pub(super) type Rule = Retained<WKContentRuleList>;
type Complete = Box<dyn FnOnce(Result<Rule, String>)>;

pub(super) fn bind(web: &WKWebView, rule: Option<Rule>) {
    // Tot is the sole owner of native content rules in its own, isolated browser.
    unsafe {
        let manager = web.configuration().userContentController();
        manager.removeAllContentRuleLists();
        if let Some(rule) = rule { manager.addContentRuleList(&rule); }
    }
}

pub(super) fn load(sites: Rc<Vec<String>>, complete: Complete) {
    let Some(mtm) = MainThreadMarker::new() else { return complete(Err("WebKit filters must compile on the main thread.".into())) };
    let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(mtm) }) else {
        return complete(Err("Couldn’t open the WebKit filter store.".into()));
    };
    let identifier = NSString::from_str(&filter::identifier(&sites));
    let compile_id = identifier.clone();
    let done = RefCell::new(Some(complete));
    let compiler = store.clone();
    let lookup = RcBlock::new(move |rule: *mut WKContentRuleList, _: *mut NSError| {
        let Some(complete) = done.borrow_mut().take() else { return };
        if let Some(rule) = unsafe { Retained::retain(rule) } { return complete(Ok(rule)); }
        let json = match filter::packaged_rules(&sites) { Ok(json) => json, Err(err) => return complete(Err(err)) };
        let done = RefCell::new(Some(complete));
        let callback = RcBlock::new(move |rule: *mut WKContentRuleList, error: *mut NSError| {
            let Some(complete) = done.borrow_mut().take() else { return };
            let result = unsafe { Retained::retain(rule) }.ok_or_else(|| {
                unsafe { error.as_ref() }.map(|error| error.localizedDescription().to_string())
                    .unwrap_or_else(|| "No compiled WebKit rule was returned.".into())
            });
            complete(result);
        });
        // The Swift/Objective-C API copies the completion block and takes owned strings.
        unsafe { compiler.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&compile_id), Some(&NSString::from_str(&json)), Some(&callback),
        ); }
    });
    unsafe { store.lookUpContentRuleListForIdentifier_completionHandler(Some(&identifier), Some(&lookup)); }
}
