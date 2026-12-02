use super::filter;
use gtk::{gio, glib, prelude::*};
use glib::translate::{ToGlibPtr, from_glib_full};
use std::{ffi::{CString, c_void}, path::Path, ptr::{self, NonNull}, rc::Rc};
use webkit2gtk::{UserContentManagerExt, WebView, WebViewExt, ffi};

pub(super) struct Rule(NonNull<ffi::WebKitUserContentFilter>);
impl Clone for Rule {
    fn clone(&self) -> Self {
        // Owned filters are reference-counted by WebKit and stay on the GTK thread.
        unsafe { ffi::webkit_user_content_filter_ref(self.0.as_ptr()); }
        Self(self.0)
    }
}
impl Drop for Rule {
    fn drop(&mut self) { unsafe { ffi::webkit_user_content_filter_unref(self.0.as_ptr()); } }
}
pub(super) fn bind(web: &WebView, rule: Option<Rule>) {
    let Some(manager) = web.user_content_manager() else { return };
    manager.remove_all_filters();
    if let Some(rule) = rule {
        // The manager retains the filter independently of this temporary Rust owner.
        unsafe { ffi::webkit_user_content_manager_add_filter(manager.to_glib_none().0, rule.0.as_ptr()); }
    }
}

type Complete = Box<dyn FnOnce(Result<Rule, String>)>;
struct Load { store: glib::Object, id: CString, sites: Rc<Vec<String>>, complete: Complete }

pub(super) fn load(cache: &Path, sites: Rc<Vec<String>>, complete: Complete) {
    let path = match CString::new(cache.as_os_str().as_encoded_bytes()) {
        Ok(path) => path,
        Err(err) => return complete(Err(err.to_string())),
    };
    // SAFETY: constructor transfers ownership of a GObject with this path.
    let store = unsafe { ffi::webkit_user_content_filter_store_new(path.as_ptr()) };
    if store.is_null() { return complete(Err("Couldn’t open the WebKit filter store.".into())); }
    let id = CString::new(filter::identifier(&sites)).unwrap();
    let raw_id = id.as_ptr();
    let pending = Box::new(Load { store: unsafe { from_glib_full(store.cast()) }, id, sites, complete });
    // The context ref and callback data live through the asynchronous lookup.
    unsafe {
        ffi::webkit_user_content_filter_store_load(store, raw_id, ptr::null_mut(), Some(loaded), Box::into_raw(pending).cast());
    }
}

unsafe extern "C" fn loaded(obj: *mut glib::gobject_ffi::GObject, result: *mut gio::ffi::GAsyncResult, data: *mut c_void) {
    let pending = unsafe { Box::from_raw(data.cast::<Load>()) };
    let mut err = ptr::null_mut();
    let rule = unsafe { ffi::webkit_user_content_filter_store_load_finish(obj.cast(), result, &mut err) };
    if !err.is_null() { drop(unsafe { from_glib_full::<_, glib::Error>(err) }); }
    if let Some(rule) = NonNull::new(rule) { return (pending.complete)(Ok(Rule(rule))); }
    let json = match filter::packaged_rules(&pending.sites) { Ok(json) => json, Err(err) => return (pending.complete)(Err(err)) };
    let source = glib::Bytes::from_owned(json.into_bytes());
    let id = pending.id.as_ptr();
    let store = pending.store.as_ptr().cast();
    // WebKit refs source before returning. The pending box also retains the store.
    unsafe {
        ffi::webkit_user_content_filter_store_save(store, id, source.to_glib_none().0, ptr::null_mut(), Some(compiled), Box::into_raw(pending).cast());
    }
}

unsafe extern "C" fn compiled(obj: *mut glib::gobject_ffi::GObject, result: *mut gio::ffi::GAsyncResult, data: *mut c_void) {
    let pending = unsafe { Box::from_raw(data.cast::<Load>()) };
    let mut err = ptr::null_mut();
    let rule = unsafe { ffi::webkit_user_content_filter_store_save_finish(obj.cast(), result, &mut err) };
    if !err.is_null() {
        let err: glib::Error = unsafe { from_glib_full(err) };
        (pending.complete)(Err(err.to_string()));
    } else {
        (pending.complete)(NonNull::new(rule).map(Rule).ok_or_else(|| "No compiled WebKit rule was returned.".into()));
    }
}
