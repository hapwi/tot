//! The extension worker owns the profile. Chromium sees verified startup specs only.
use super::*;
use crate::browser_extensions::{Command, Snapshot, Store};
use browser_pane::{ExtensionActionSnapshot, StartupExtensionSpec};

pub(crate) struct Runtime {
    commands: Sender<Command>,
    updates: Receiver<(Snapshot, Option<String>)>,
    pub(super) filters: Vec<StartupExtensionSpec>,
    snapshot: Snapshot,
    actions: Vec<ExtensionActionSnapshot>,
    popup: Option<(u64, (u32, u32))>,
    click: Option<(u64, String, Instant)>,
    starting: bool,
    busy: bool,
    error: Option<String>,
    dirty: bool,
}

impl Runtime {
    pub(super) fn installed(&self, id: &str) -> bool {
        self.snapshot.installed.iter().any(|ext| ext.id == id)
    }

    pub(super) fn start(path: std::path::PathBuf, wake: rune::Waker) -> Self {
        let (commands, rx) = mpsc::channel();
        let (tx, updates) = mpsc::channel();
        std::thread::spawn(move || {
            let mut store = match Store::open(&path) {
                Ok(store) => store,
                Err(error) => {
                    let _ = tx.send((Snapshot::default(), Some(error)));
                    wake();
                    return;
                }
            };
            let mut error = None;
            while tx.send((store.snapshot(), error)).is_ok() {
                wake();
                let Ok(command) = rx.recv() else { break };
                error = store.execute(command).err();
            }
        });
        Self {
            commands,
            updates,
            starting: true,
            busy: true,
            snapshot: Snapshot::default(),
            error: None,
            dirty: true,
            filters: vec![],
            actions: vec![],
            popup: None,
            click: None,
        }
    }

    pub(super) fn sync(&self, host: &mut BrowserHost) {
        let mut specs = self.filters.clone();
        specs.extend(self.snapshot.specs.iter().cloned());
        let dnr = !self.filters.is_empty()
            || self.snapshot.installed.iter().any(|ext| {
                ext.enabled
                    && ext.grants.as_ref().is_some_and(|g| {
                        g.permissions
                            .iter()
                            .any(|p| p.starts_with("declarativeNetRequest"))
                    })
            });
        if host.set_startup_extensions(specs, dnr) {
            host.restart_engine_for_extensions();
        }
    }
}

pub(crate) struct Update {
    pub snapshot: Snapshot,
    pub actions: Vec<ExtensionActionSnapshot>,
    pub busy: bool,
    pub error: Option<String>,
}

impl Engine {
    pub(crate) fn starting_extensions(&self) -> bool {
        self.state.borrow().extensions.starting
    }

    pub(crate) fn extension_command(&self, cmd: Command) -> Result<(), String> {
        let mut state = self.state.borrow_mut();
        let ext = &mut state.extensions;
        if ext.busy {
            return Err("Wait for the current extension operation to finish.".into());
        }
        ext.commands
            .send(cmd)
            .map_err(|_| "The extension manager is unavailable.")?;
        ext.busy = true;
        ext.error = None;
        ext.dirty = true;
        Ok(())
    }

    pub(super) fn poll_extension_store(&self, state: &mut State) {
        let State {
            extensions: ext,
            host,
            ..
        } = state;
        match ext.updates.try_recv() {
            Ok((snapshot, error)) => {
                ext.snapshot = snapshot;
                ext.error = error;
                ext.starting = false;
                ext.busy = false;
                ext.dirty = true;
                ext.sync(host);
            }
            Err(mpsc::TryRecvError::Disconnected) if ext.busy => {
                ext.error =
                    Some("The extension manager stopped before finishing this operation.".into());
                ext.starting = false;
                ext.busy = false;
                ext.dirty = true;
            }
            _ => {}
        }
        // tabs.create needs a real tab. A toolbar popup has no extension
        // tab identity and cannot follow a sign-in redirect off its origin.
        let mut setup = None;
        let requests: Vec<_> = host.drain_extension_open_requests().collect();
        for request in requests {
            if request.active && host.extension_popup().is_none()
                && let Some((tab, id, when)) = &ext.click
                && request.ext_id == *id && host.focused_tab_id() == Some(*tab)
                && when.elapsed() < Duration::from_secs(10)
                && request.url.starts_with(&format!("chrome-extension://{id}/"))
                && let Some(opener) = self.shown.get().filter(|t| !super::super::bot_input(*t))
                && state.tabs.get(&opener).is_some_and(|t| t.native == *tab)
            {
                let native = host.answer_extension_open_tab(request.request_id, &request.url, vec![]);
                setup = Some((native, opener, request.url));
                ext.click = None;
            } else {
                host.cancel_extension_open_tab(request.request_id);
            }
        }
        host.drain_extension_focus_tabs().for_each(drop);
        host.drain_extension_lifecycle_events().for_each(drop);
        for id in host.drain_extension_integrity_failures() {
            let message = if ext.filters.iter().any(|s| s.id == id) {
                "Chromium could not verify its content filter.".to_owned()
            } else {
                format!("Chromium refused to load extension {id} because its files changed.")
            };
            ext.error = Some(message.clone());
            ext.dirty = true;
            self.out.post(Event::Notice(message));
        }
        if ext.actions != host.extension_actions() {
            ext.actions = host.extension_actions().to_vec();
            ext.dirty = true;
        }
        // Only a local toolbar click may open a popup. A late reply must not land
        // over another page, or replace an already approved popup surface.
        if let Some(p) = host.extension_popup() {
            let authorized = ext.popup.is_some_and(|(tab, _)| tab == p.tab_id)
                || ext.click.take().is_some_and(|(native, id, when)| {
                    p.ext_id == id
                        && p.about_tab == Some(native)
                        && host.focused_tab_id() == Some(native)
                        && when.elapsed() < Duration::from_secs(10)
                });
            if !authorized {
                host.close_extension_popup_without_engine_focus();
            }
        }
        let popup = host.extension_popup().map(|p| (p.tab_id, p.size));
        if popup != ext.popup {
            ext.popup = popup;
            ext.dirty = true;
        }
        if let Some((native, opener, url)) = setup {
            let id = super::super::next_tab_id();
            self.register(state, id, native, url.clone());
            self.out.post(Event::OpenTab { id, opener, url, disposition: super::super::Disposition::Extension });
        }
    }

    pub(crate) fn extension_update(&self) -> Option<Update> {
        let mut state = self.state.borrow_mut();
        let ext = &mut state.extensions;
        std::mem::take(&mut ext.dirty).then(|| Update {
            snapshot: ext.snapshot.clone(),
            actions: ext.actions.clone(),
            busy: ext.busy,
            error: ext.error.clone(),
        })
    }

    pub(crate) fn click_extension(&self, id: TabId, ext_id: &str) -> bool {
        let mut state = self.state.borrow_mut();
        let Some(tab) = state.tabs.get(&id) else {
            return false;
        };
        let native = tab.native;
        if self.shown.get() != Some(id)
            || super::super::bot_input(id)
            || !state
                .extensions
                .snapshot
                .specs
                .iter()
                .any(|s| s.id == ext_id)
            || !state
                .host
                .extension_actions()
                .iter()
                .any(|a| a.ext_id == ext_id && a.enabled)
            || !state.host.engine_extensions()
        {
            return false;
        }
        state.extensions.click = Some((native, ext_id.to_owned(), Instant::now()));
        state.host.focus_tab(native);
        state
            .host
            .click_extension(ext_id, Default::default(), Some(native));
        true
    }

    pub(crate) fn popup_host(&mut self, popup: u64) -> Option<&mut BrowserHost> {
        let host = &mut self.state.get_mut().host;
        (host.popup_tab_id() == Some(popup)).then_some(host)
    }

    pub(crate) fn take_popup_focus(&self) -> bool {
        self.state.borrow_mut().host.take_popup_needs_focus()
    }

    pub(crate) fn dismiss_popup(&self) {
        let mut state = self.state.borrow_mut();
        state.extensions.click = None;
        state.host.close_extension_popup();
    }

    pub(crate) fn popup_view<S: 'static>(
        &self,
        scale: f32,
        size: [f32; 2],
        access: impl Fn(&mut S, u64) -> Option<&mut BrowserHost> + Copy + 'static,
    ) -> Option<rune::El> {
        let mut state = self.state.borrow_mut();
        let host = &mut state.host;
        let id = host.popup_tab_id()?;
        host.set_pane_size(size[0], size[1]);
        host.popup_surface_el("browser-extension-content", scale, 1., move |s| {
            access(s, id)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser_engine::next_tab_id;
    use std::io::{Read, Write};

    const DARK_READER: &str = "eimadpbcbfnmbkopoojfekhnkhdbieeh";
    const LISTING: &str =
        "https://chromewebstore.google.com/detail/dark-reader/eimadpbcbfnmbkopoojfekhnkhdbieeh";

    #[test]
    fn ext_runtime_sync() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let mut ext = Runtime::start(root.clone(), Arc::new(|| {}));
        let (snapshot, error) = ext.updates.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(error, None);
        assert!(snapshot.installed.is_empty());
        let spec = |id: &str| StartupExtensionSpec {
            id: id.repeat(32),
            digest: "1".repeat(64),
            directory: "/fixture".into(),
        };
        let mut host = BrowserHost::new();
        ext.filters = vec![spec("a")];
        ext.snapshot.specs = vec![spec("b")];
        ext.sync(&mut host);
        assert!(!host.set_startup_extensions(vec![spec("a"), spec("b")], true));
        ext.filters.clear();
        ext.sync(&mut host);
        assert!(!host.set_startup_extensions(vec![spec("b")], false));
        ext.snapshot.specs.clear();
        ext.sync(&mut host);
        assert!(!host.set_startup_extensions(vec![], false));
        drop(ext);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "contacts the Chrome Web Store using a temporary profile"]
    fn ext_live_store() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let mut store = Store::open(&path).unwrap();
        store.execute(Command::Review(LISTING.into())).unwrap();
        let review = store.snapshot().review.unwrap();
        eprintln!(
            "Reviewed {} {} {:?}",
            review.name, review.version, review.compatibility
        );
        assert_eq!(review.id, DARK_READER);
        assert!(!review.grants.hosts.is_empty());
        assert!(store.snapshot().specs.is_empty());
        store.execute(Command::Approve(review.token)).unwrap();
        drop(store);
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.snapshot().specs[0].id, DARK_READER);
        store.execute(Command::Remove(DARK_READER.into())).unwrap();
        assert!(store.snapshot().specs.is_empty());
        drop(store);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    #[ignore = "runs the real Chromium sidecar and a store extension in an isolated test profile"]
    fn ext_action_popup() {
        exercise_action(DARK_READER, LISTING, false);
    }

    #[test]
    #[ignore = "runs 1Password onboarding in an isolated Chromium profile"]
    fn ext_onboarding_tab() {
        exercise_action(
            crate::browser_extensions::ONE_PASSWORD,
            "https://chromewebstore.google.com/detail/1password/aeblfdkhhhdcdjpifhhbdiojplfjncoa",
            true,
        );
    }

    fn exercise_action(extension: &str, listing: &str, onboarding: bool) {
        let root =
            std::env::var_os("TOT_BROWSER_TEST_ROOT").expect("provide a disposable engine root");
        let dirs = rune::dirs::AppDirs::rooted(root, "tot.smoke");
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let _ = stream.read(&mut [0; 2048]);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/html\r\n\r\n<title>Extensions fixture</title>Local page");
            }
        });
        let (send, _rx) = mpsc::channel();
        let engine = Engine::new(
            None,
            Outbox {
                send,
                wake: Arc::new(|| {}),
            },
            dirs,
        )
        .unwrap();
        let id = next_tab_id();
        let until = |condition: &dyn Fn(&State) -> bool| {
            let start = Instant::now();
            loop {
                engine.poll();
                let state = engine.state.borrow();
                assert_eq!(state.extensions.error, None);
                if condition(&state) {
                    break;
                }
                assert!(
                    start.elapsed() < Duration::from_secs(40)
                        && !matches!(
                            state.status,
                            EngineStatus::Failed(_) | EngineStatus::Unsupported
                        ),
                    "status {:?}, installed {}, loaded {:?}, popup {:?}",
                    state.status,
                    state.extensions.snapshot.installed.len(),
                    state
                        .host
                        .extension_actions()
                        .iter()
                        .map(|a| &a.name)
                        .collect::<Vec<_>>(),
                    state.extensions.popup
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        until(&|s| !s.extensions.busy);
        let command = |cmd| {
            engine.extension_command(cmd).unwrap();
            until(&|s| !s.extensions.busy);
        };
        if !engine
            .state
            .borrow()
            .extensions
            .snapshot
            .installed
            .is_empty()
        {
            command(Command::Remove(extension.into()));
        }
        engine.blocker(true, vec![], None);
        engine.open(id, if onboarding { listing.into() } else { url }, false, None);
        engine.send(Cmd::Show {
            id: Some(id),
            rect: [0, 0, 800, 600],
            cuts: [None; 5],
            viewport: None,
        });
        let ready = |s: &State| {
            s.pages
                .get(&id)
                .is_some_and(|p| !p.loading && if onboarding {
                    p.url.starts_with("https://chromewebstore.google.com/detail/") && p.url.contains(extension)
                } else {
                    p.title == "Extensions fixture"
                })
        };
        until(&ready);
        command(Command::Review(listing.into()));
        let token = engine
            .state
            .borrow()
            .extensions
            .snapshot
            .review
            .as_ref()
            .unwrap()
            .token
            .clone();
        command(Command::Approve(token));
        let loaded = |s: &State| {
            ready(s)
                && s.host
                    .extension_actions()
                    .iter()
                    .any(|a| a.ext_id == extension && a.enabled)
        };
        until(&loaded);
        if onboarding {
            // The service worker replaces the manifest popup with an action
            // that requests a tab once startup completes.
            until(&|s| s.host.extension_actions().iter()
                .any(|a| a.ext_id == extension && a.popup.is_none()));
        }
        assert!(engine.click_extension(id, extension));
        if onboarding {
            until(&|s| s.tabs.values().any(|t| t.id != id && s.host.tab(t.native)
                .is_some_and(|p| !p.loading && p.url.starts_with(&format!("chrome-extension://{extension}/")))));
            assert!(engine.state.borrow().host.extension_popup().is_none());
            let setup_id = *engine.state.borrow().tabs.keys().find(|t| **t != id).unwrap();
            engine.send(Cmd::Close { id: setup_id });
        } else {
            until(&|s| {
                s.host
                    .extension_popup()
                    .is_some_and(|p| p.ext_id == extension && p.about_tab == Some(s.tabs[&id].native))
            });
            assert!(
                engine
                    .popup_view::<()>(1., [600., 480.], |_, _| None)
                    .is_some()
            );
            until(&|s| s.host.popup_has_frame());
            engine.dismiss_popup();
            assert!(engine.state.borrow().host.extension_popup().is_none());
        }
        command(Command::Enable(extension.into(), false));
        assert!(!engine.click_extension(id, extension));
        command(Command::Enable(extension.into(), true));
        until(&|s| (onboarding || ready(s)) && s.host.extension_actions().iter().any(|a| a.ext_id == extension && a.enabled));
        command(Command::Remove(extension.into()));
        assert!(!engine.click_extension(id, extension));
        assert_eq!(engine.state.borrow().extensions.filters.len(), 1);
        engine.send(Cmd::Shutdown);
    }
}
