//! Wry's WKNavigationDelegate leaves out WebKit's failure callbacks, so a page that never
//! commits (a refused connection, DNS, TLS or App Transport Security) would stay blank. This
//! delegate reports those failures as `Event::Failed` and forwards every other message to wry's.
use super::{Event, Outbox, TabId};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::{Retained, Weak},
    runtime::{AnyObject, NSObject, ProtocolObject, Sel},
};
use objc2_foundation::{NSError, NSObjectProtocol};
use objc2_web_kit::{WKNavigation, WKNavigationDelegate, WKWebView};
use std::ffi::c_void;

pub(super) struct Failures {
    /// Wry owns its delegate for the life of its web view; holding it weakly avoids a cycle
    /// through the web view, which retains this object.
    wry: Weak<ProtocolObject<dyn WKNavigationDelegate>>,
    id: TabId,
    out: Outbox,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Failures]
    struct RuneNavigationFailures;

    impl RuneNavigationFailures {
        #[unsafe(method(respondsToSelector:))]
        fn responds_to_selector(&self, selector: Sel) -> bool {
            let own: bool = unsafe { msg_send![super(self), respondsToSelector: selector] };
            own || self.ivars().wry.load().is_some_and(|wry| wry.respondsToSelector(selector))
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn forwarding_target_for_selector(&self, selector: Sel) -> *mut AnyObject {
            match self.ivars().wry.load() {
                // Wry keeps its delegate alive, so the pointer outlives this temporary.
                Some(wry) if wry.respondsToSelector(selector) => Retained::as_ptr(&wry) as *mut AnyObject,
                _ => std::ptr::null_mut(),
            }
        }
    }

    unsafe impl NSObjectProtocol for RuneNavigationFailures {}

    unsafe impl WKNavigationDelegate for RuneNavigationFailures {
        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional_navigation(&self, _view: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
            self.failed(error);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail_navigation(&self, _view: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
            self.failed(error);
        }
    }
);

impl RuneNavigationFailures {
    fn failed(&self, error: &NSError) {
        let domain = error.domain().to_string();
        let code = error.code();
        if ignored(&domain, code) {
            return;
        }
        let reason = error.localizedDescription().to_string();
        let Failures { id, out, .. } = self.ivars();
        out.post(Event::Failed { id: *id, error: message(&reason) });
    }
}

/// A load that was replaced or stopped, or that the navigation policy turned into a download
/// or refused, is not a failure the page should show.
pub(super) fn ignored(domain: &str, code: isize) -> bool {
    (domain == "NSURLErrorDomain" && code == -999) || (domain == "WebKitErrorDomain" && matches!(code, 102 | 204))
}

pub(super) fn message(reason: &str) -> String {
    let reason = reason.trim();
    if reason.is_empty() { "Couldn’t load this page.".into() } else { format!("Couldn’t load this page. {reason}") }
}

static KEY: u8 = 0;

/// Reports this web view's navigation failures for tab `id`. Call once, after wry built it.
pub(super) fn observe(view: &WKWebView, id: TabId, out: &Outbox) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let Some(wry) = (unsafe { view.navigationDelegate() }) else { return };
    let this = RuneNavigationFailures::alloc(mtm).set_ivars(Failures { wry: Weak::from_retained(&wry), id, out: out.clone() });
    let this: Retained<RuneNavigationFailures> = unsafe { msg_send![super(this), init] };
    unsafe {
        // WKWebView holds its navigation delegate weakly; the view keeps this one alive.
        objc2::ffi::objc_setAssociatedObject(
            view as *const WKWebView as *mut AnyObject,
            &KEY as *const u8 as *const c_void,
            Retained::as_ptr(&this) as *mut AnyObject,
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*this)));
    }
}
