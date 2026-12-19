/// Core Foundation fires CEF's timers, but only AppKit delivers the queued
/// mouse and keyboard events to native windows such as the passkey chooser.
/// Do not wait for events or let a busy window starve CEF and host IPC.
pub(crate) fn drain_appkit(limit: usize) -> bool {
    use objc2::{MainThreadMarker, rc::autoreleasepool};
    use objc2_app_kit::{NSApp, NSEventMask};
    use objc2_foundation::{NSDate, NSDefaultRunLoopMode};
    let mtm = MainThreadMarker::new().expect("CEF event pump must run on main thread");
    autoreleasepool(|_| {
        let app = NSApp(mtm);
        let deadline = NSDate::distantPast();
        // NSDefaultRunLoopMode is an immutable AppKit constant.
        let mode = unsafe { NSDefaultRunLoopMode };
        for _ in 0..limit {
            let Some(event) = app.nextEventMatchingMask_untilDate_inMode_dequeue(
                NSEventMask::Any,
                Some(&deadline),
                mode,
                true,
            ) else {
                return false;
            };
            app.sendEvent(&event);
        }
        true
    })
}
