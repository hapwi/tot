use super::{Event, Outbox, PageAppearance, SiteData, TabId, site_matches};
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained, runtime::NSObject, sel};
use objc2_app_kit::{NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSModalResponseOK, NSSavePanel};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSNumber, NSObjectNSKeyValueCoding, NSObjectProtocol, NSSet, NSString, NSURL};
use objc2_web_kit::{WKFindConfiguration, WKFindResult, WKWebView, WKWebsiteDataRecord, WKWebsiteDataTypeCookies, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache};
use std::{path::PathBuf, ptr::NonNull};
use wry::WebViewExtMacOS;

pub(super) struct Floating {
    pub id: TabId,
    window: Retained<objc2_app_kit::NSWindow>,
    home: Retained<objc2_app_kit::NSWindow>,
    observer: Retained<objc2::runtime::ProtocolObject<dyn NSObjectProtocol>>,
    autoresize: objc2_app_kit::NSAutoresizingMaskOptions,
}
impl Floating {
    pub fn start(id: TabId, view: &wry::WebView, out: Outbox) -> Result<Self, String> {
        use objc2_app_kit::{NSAutoresizingMaskOptions as Resize, NSBackingStoreType, NSFloatingWindowLevel, NSWindow, NSWindowStyleMask, NSWindowWillCloseNotification};
        use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect, NSSize};
        let mtm = MainThreadMarker::new().ok_or("A native window must be opened on the main thread.")?;
        let web = view.webview();
        let home = web.window().ok_or("The browser page is no longer attached to Tot.")?;
        let autoresize = web.autoresizingMask();
        let rect = NSRect::new(NSPoint::new(0., 0.), NSSize::new(646., 476.));
        let style = NSWindowStyleMask::Titled | NSWindowStyleMask::Closable | NSWindowStyleMask::Resizable | NSWindowStyleMask::Miniaturizable;
        let window = unsafe { NSWindow::initWithContentRect_styleMask_backing_defer(mtm.alloc(), rect, style, NSBackingStoreType::Buffered, false) };
        unsafe { window.setReleasedWhenClosed(false); }
        window.setLevel(NSFloatingWindowLevel);
        window.setTitle(&unsafe { web.title() }.unwrap_or_else(|| NSString::from_str("Tot browser")));
        window.center();
        view.reparent(Retained::as_ptr(&window).cast_mut()).map_err(|err| err.to_string())?;
        web.setFrame(rect);
        web.setAutoresizingMask(Resize::ViewWidthSizable | Resize::ViewHeightSizable);
        let _ = view.set_visible(true);
        let callback = RcBlock::new(move |_: NonNull<NSNotification>| out.post(Event::ReturnFloat { id }));
        let observer = unsafe { NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWindowWillCloseNotification), Some(&window), None, &callback
        ) };
        window.makeKeyAndOrderFront(None);
        let _ = view.focus();
        Ok(Self { id, window, home, observer, autoresize })
    }
    pub fn dock(self, view: Option<&wry::WebView>) {
        // Remove the observer first so closing from Tot doesn't request a second return.
        let observer: &objc2::runtime::ProtocolObject<dyn NSObjectProtocol> = &self.observer;
        unsafe { objc2_foundation::NSNotificationCenter::defaultCenter().removeObserver(observer.as_ref()); }
        if let Some(view) = view {
            let _ = view.reparent(Retained::as_ptr(&self.home).cast_mut());
            view.webview().setAutoresizingMask(self.autoresize);
            let _ = view.set_visible(false);
        }
        self.window.close();
    }
}

fn save_dialog(title: &str, suggested: &str) -> Option<Retained<NSURL>> {
    MainThreadMarker::new()?;
    // AppKit can return nil if the save-panel service is unavailable.
    let panel: Option<Retained<NSSavePanel>> = unsafe { objc2::msg_send![objc2::class!(NSSavePanel), savePanel] };
    let panel = panel?;
    panel.setTitle(Some(&NSString::from_str(title)));
    panel.setNameFieldStringValue(&NSString::from_str(suggested));
    panel.setCanCreateDirectories(true);
    (panel.runModal() == NSModalResponseOK).then(|| panel.URL()).flatten()
}

pub(super) fn download_destination(destination: &mut PathBuf) -> bool {
    let file_name = destination.file_name().and_then(|name| name.to_str()).unwrap_or("Download");
    if let Some(path) = save_dialog("Save download", file_name).and_then(|url| url.to_file_path()) {
        *destination = path;
        true
    } else {
        false
    }
}

pub(super) fn screenshot(web: &WKWebView, out: &Outbox, annotation: Option<(u64, String)>) {
    fn current_url(view: &WKWebView) -> Option<String> {
        unsafe { view.URL() }.and_then(|url| url.absoluteString()).map(|url| url.to_string())
    }
    if let Some((request, url)) = &annotation {
        if !current_url(web).is_some_and(|current| super::same_capture_origin(&current, url)) {
            return out.post(Event::AnnotationImage { request: *request, bytes: Err("The page changed before capture.".into()) });
        }
    }
    let source = objc2::rc::Weak::new(web);
    let out = out.clone();
    let callback = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        let fail = |message: String| {
            if let Some((request, _)) = &annotation {
                out.post(Event::AnnotationImage { request: *request, bytes: Err(message) });
            } else {
                out.post(Event::Notice(message));
            }
        };
        // WebKit owns these objects for the duration of this callback.
        let Some(image) = (unsafe { image.as_ref() }) else {
            let details = unsafe { error.as_ref() }.map(|error| error.localizedDescription().to_string()).unwrap_or_default();
            fail(format!("Couldn’t capture this page. {details}"));
            return;
        };
        let png = image.TIFFRepresentation().and_then(|data| NSBitmapImageRep::imageRepWithData(&data)).and_then(|bitmap| {
            // AppKit's property dictionary is empty so it has no mismatched keys or values.
            unsafe { bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
        });
        let Some(png) = png else {
            fail("Couldn’t encode this screenshot.".into());
            return;
        };
        if let Some((request, url)) = &annotation {
            if !source.load().and_then(|view| current_url(&view)).is_some_and(|current| super::same_capture_origin(&current, url)) {
                return fail("The page changed during capture.".into());
            }
            return out.post(Event::AnnotationImage { request: *request, bytes: Ok(png.to_vec()) });
        }
        if let Some(url) = save_dialog("Save page screenshot", "Tot screenshot.png") {
            if png.writeToURL_atomically(&url, true) {
                out.post(Event::Notice(url.to_file_path().map_or_else(|| "Screenshot saved".into(), |path| format!("Screenshot saved to {}", path.display()))));
            } else {
                out.post(Event::Notice("Couldn’t save this screenshot.".into()));
            }
        }
    });
    // The non-escaping Rust closure is copied by WebKit when it schedules the capture.
    unsafe { web.takeSnapshotWithConfiguration_completionHandler(None, &callback); }
}

pub(super) fn find(view: &wry::WebView, query: &str, backwards: bool) {
    if query.is_empty() {
        let _ = view.evaluate_script("window.getSelection()?.removeAllRanges()");
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else { return };
    let web = view.webview();
    unsafe {
        let config = WKFindConfiguration::new(mtm);
        config.setBackwards(backwards);
        config.setWraps(true);
        let complete = RcBlock::new(|_: NonNull<WKFindResult>| {});
        web.findString_withConfiguration_completionHandler(&NSString::from_str(query), Some(&config), &complete);
    }
}

pub(super) fn set_appearance(web: &WKWebView, appearance: PageAppearance) {
    let name = match appearance {
        PageAppearance::System => None,
        PageAppearance::Light => Some(unsafe { NSAppearanceNameAqua }),
        PageAppearance::Dark => Some(unsafe { NSAppearanceNameDarkAqua }),
    };
    web.setAppearance(name.and_then(NSAppearance::appearanceNamed).as_deref());
}

pub(super) fn inspector(view: &wry::WebView) {
    let web = view.webview();
    // Wry uses this WKPreferences setting to enable its inspector. Enable it only when the
    // user asks for Developer Tools, not for every web page during construction.
    unsafe {
        if NSObject::respondsToSelector(&web, sel!(setInspectable:)) {
            web.setInspectable(true);
        }
        web.configuration().preferences().setValue_forKey(Some(&NSNumber::numberWithBool(true)), &NSString::from_str("developerExtrasEnabled"));
    }
    view.open_devtools();
}

pub(super) fn clear_site_data(web: &WKWebView, host: String, kind: SiteData, out: &Outbox) {
    let data = unsafe { web.configuration().websiteDataStore() };
    let types = unsafe {
        match kind {
            SiteData::Cookies => NSSet::from_slice(&[WKWebsiteDataTypeCookies]),
            SiteData::Cache => NSSet::from_slice(&[WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeDiskCache]),
        }
    };
    let (store, selected_types, out) = (data.clone(), types.clone(), out.clone());
    let label = kind.label();
    let fetch = RcBlock::new(move |records: NonNull<NSArray<WKWebsiteDataRecord>>| unsafe {
        let applicable: Vec<_> = records.as_ref().to_vec().into_iter().filter(|record| site_matches(&host, &record.displayName().to_string())).collect();
        if applicable.is_empty() {
            out.post(Event::Notice(format!("No {label} stored for {host}.")));
            return;
        }
        let (out, host) = (out.clone(), host.clone());
        let finish = RcBlock::new(move || out.post(Event::Notice(format!("Cleared {label} for {host}."))));
        store.removeDataOfTypes_forDataRecords_completionHandler(&selected_types, &NSArray::from_retained_slice(&applicable), &finish);
    });
    // Only WebKit domain-level data records are used; cookie values are never read.
    unsafe { data.fetchDataRecordsOfTypes_completionHandler(&types, &fetch); }
}
