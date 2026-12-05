use super::{Event, Outbox, TabId};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::{Retained, Weak},
    runtime::{AnyObject, NSObject, ProtocolObject, Sel},
};
use objc2_foundation::NSObjectProtocol;
use objc2_web_kit::{WKUIDelegate, WKWebView};

pub(super) struct Popup {
    wry: Weak<ProtocolObject<dyn WKUIDelegate>>,
    id: TabId,
    out: Outbox,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Popup]
    struct RunePopupCloseDelegate;

    impl RunePopupCloseDelegate {
        #[unsafe(method(respondsToSelector:))]
        fn responds_to_selector(&self, selector: Sel) -> bool {
            let own: bool = unsafe { msg_send![super(self), respondsToSelector: selector] };
            own || self.ivars().wry.load().is_some_and(|wry| wry.respondsToSelector(selector))
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn forwarding_target_for_selector(&self, selector: Sel) -> *mut AnyObject {
            match self.ivars().wry.load() {
                Some(wry) if wry.respondsToSelector(selector) => Retained::as_ptr(&wry).cast_mut().cast(),
                _ => std::ptr::null_mut(),
            }
        }
    }

    unsafe impl NSObjectProtocol for RunePopupCloseDelegate {}

    unsafe impl WKUIDelegate for RunePopupCloseDelegate {
        #[unsafe(method(webViewDidClose:))]
        fn did_close(&self, _view: &WKWebView) {
            self.ivars().out.post(Event::CloseTab { id: self.ivars().id });
        }
    }
);

pub(super) fn observe_close(view: &WKWebView, id: TabId, out: &Outbox) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let Some(wry) = (unsafe { view.UIDelegate() }) else { return };
    let delegate = RunePopupCloseDelegate::alloc(mtm)
        .set_ivars(Popup { wry: Weak::from_retained(&wry), id, out: out.clone() });
    let delegate: Retained<RunePopupCloseDelegate> = unsafe { msg_send![super(delegate), init] };
    static KEY: u8 = 0;
    unsafe {
        // WKWebView's UI delegate is weak, so tie this wrapper to the popup's lifetime.
        objc2::ffi::objc_setAssociatedObject(
            (view as *const WKWebView).cast_mut().cast(),
            (&KEY as *const u8).cast(),
            Retained::as_ptr(&delegate).cast_mut().cast(),
            objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
        );
        view.setUIDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    }
}
