use super::{Event, Outbox, SiteData, site_matches};
use gtk::{glib, prelude::*};
use std::path::PathBuf;
use webkit2gtk::{FindControllerExt, FindOptions, SettingsExt, WebContextExt, WebInspectorExt, WebView, WebViewExt, WebsiteDataManagerExt, WebsiteDataManagerExtManual, WebsiteDataTypes};

pub(super) fn find(view: &WebView, query: &str, backwards: bool) {
    let Some(search) = view.find_controller() else { return };
    if query.is_empty() {
        search.search_finish();
    } else if search.search_text().as_deref() == Some(query) {
        if backwards { search.search_previous(); } else { search.search_next(); }
    } else {
        let mut options = FindOptions::CASE_INSENSITIVE | FindOptions::WRAP_AROUND;
        options.set(FindOptions::BACKWARDS, backwards);
        search.search(query, options.bits(), 1000);
    }
}

pub(super) fn inspector(view: &WebView) {
    if let Some(settings) = WebViewExt::settings(view) {
        settings.set_enable_developer_extras(true);
    }
    if let Some(inspector) = view.inspector() {
        inspector.show();
    }
}

pub(super) fn clear_site_data(view: &WebView, host: String, kind: SiteData, out: &Outbox) {
    let Some(manager) = view.context().and_then(|context| context.website_data_manager()) else { return };
    let types = match kind {
        SiteData::Cookies => WebsiteDataTypes::COOKIES,
        SiteData::Cache => WebsiteDataTypes::MEMORY_CACHE | WebsiteDataTypes::DISK_CACHE,
    };
    let out = out.clone();
    let data = manager.clone();
    let label = kind.label();
    manager.fetch(types, None::<&gtk::gio::Cancellable>, move |result| {
        match result {
            Ok(records) => {
                let applicable: Vec<_> = records.iter().filter(|record| {
                    record.name().is_some_and(|name| site_matches(&host, &name))
                }).collect();
                if applicable.is_empty() {
                    out.post(Event::Notice(format!("No {label} stored for {host}.")));
                    return;
                }
                data.remove(types, &applicable, None::<&gtk::gio::Cancellable>, move |result| {
                    out.post(Event::Notice(match result {
                        Ok(()) => format!("Cleared {label} for {host}."),
                        Err(error) => format!("Couldn’t clear site {label}. {error}"),
                    }));
                });
            }
            Err(error) => out.post(Event::Notice(format!("Couldn’t read site {label}. {error}"))),
        }
    });
}

fn save_dialog(title: &str, suggested: &str, parent: Option<&gtk::Window>) -> gtk::FileChooserNative {
    let dialog = gtk::FileChooserNative::new(Some(title), parent, gtk::FileChooserAction::Save, Some("Save"), Some("Cancel"));
    let dir = glib::user_special_dir(glib::UserDirectory::Downloads).filter(|dir| dir.is_dir())
        .unwrap_or_else(glib::home_dir);
    dialog.set_current_folder(dir);
    dialog.set_current_name(suggested);
    dialog.set_do_overwrite_confirmation(true);
    dialog.set_modal(true);
    dialog
}

fn window(view: &WebView) -> Option<gtk::Window> {
    view.toplevel()?.downcast().ok()
}

pub(super) fn screenshot(view: WebView, out: &Outbox, annotation: Option<(u64, String)>) {
    let (width, height) = (view.allocated_width(), view.allocated_height());
    let parent = window(&view);
    let out = out.clone();
    if let Some((request, url)) = &annotation {
        if !view.uri().is_some_and(|current| super::same_capture_origin(&current, url)) {
            return out.post(Event::AnnotationImage { request: *request, bytes: Err("The page changed before capture.".into()) });
        }
    }
    let source = view.downgrade();
    view.snapshot(webkit2gtk::SnapshotRegion::Visible, webkit2gtk::SnapshotOptions::NONE,
        None::<&gtk::gio::Cancellable>, move |result| {
            let result = result.map_err(|error| error.to_string()).and_then(|surface| {
                let image = gtk::gdk::pixbuf_get_from_surface(&surface, 0, 0, width, height);
                image.ok_or_else(|| "No visible content to capture.".to_owned())
            });
            if let Some((request, url)) = annotation {
                if !source.upgrade().and_then(|view| view.uri()).is_some_and(|current| super::same_capture_origin(&current, &url)) {
                    return out.post(Event::AnnotationImage { request, bytes: Err("The page changed during capture.".into()) });
                }
                let bytes = result.and_then(|image| image.save_to_bufferv("png", &[]).map_err(|error| error.to_string()));
                return out.post(Event::AnnotationImage { request, bytes });
            }
            match result {
                Ok(image) => {
                    glib::MainContext::ref_thread_default().spawn_local(async move {
                        let dialog = save_dialog("Save page screenshot", "Tot screenshot.png", parent.as_ref());
                        if dialog.run_future().await == gtk::ResponseType::Accept {
                            let result = dialog.filename().ok_or_else(|| "No destination was selected.".into())
                                .and_then(|path| image.savev(&path, "png", &[]).map(|_| path).map_err(|e| e.to_string()));
                            out.post(Event::Notice(match result {
                                Ok(path) => format!("Screenshot saved to {}", path.display()),
                                Err(error) => format!("Couldn’t save screenshot. {error}"),
                            }));
                        }
                    });
                }
                Err(error) => out.post(Event::Notice(format!("Couldn’t capture this page. {error}"))),
            }
        });
}

/// Wry's default would download to Downloads or the working directory without showing a
/// chooser. Override it before Wry handles WebKit's download signal so this decision wins.
pub(super) fn download_destination(destination: &mut PathBuf) -> bool {
    let suggested = destination.file_name().and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && !name.chars().any(char::is_control)).unwrap_or("Download");
    let dialog = save_dialog("Save download", suggested, None);
    if dialog.run() != gtk::ResponseType::Accept { return false; }
    let Some(path) = dialog.filename().filter(|path| path.is_absolute()) else { return false; };
    *destination = path;
    true
}
