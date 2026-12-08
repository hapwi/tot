//! Experimental CEF surface for Tot Dev. The child owns Chromium and every tab;
//! Rune draws its frames and exposes only the Browse fork's managed page tools.
use super::{Cmd, DeviceCommandGuard, Event, Outbox, TabId, safe_action::PageAction};
use anyhow::{Result, bail};
use async_trait::async_trait;
use browse_cdp::{Cdp, CdpError, CdpTabDriver, embedded::EmbeddedCdp};
use browse_core::{
    Arg, Browser, Content, HandoffResult, TabDriver, TabInfo, TabOptions, TabState, ToolContext,
};
use rune::native_surface::{ByteFrame, Format};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex, Weak,
        mpsc::{SyncSender, sync_channel},
    },
    time::Duration,
};

const MAX_WIRE: u64 = 1024 * 1024 + 128;


struct Tab {
    id: TabId,
    cdp: Arc<EmbeddedCdp>,
    driver: Arc<CdpTabDriver>,
    state: Mutex<(Option<uuid::Uuid>, Arc<TabState>)>,
    // The desktop binding guard stays in force on every command, including
    // all the mouse moves a single Browse click generates.
    guard: Arc<Mutex<Option<DeviceCommandGuard>>>,
    action: tokio::sync::Mutex<()>,
    url: Mutex<String>,
    surface: rune::NativeSurface,
}

#[async_trait]
impl Browser for Tab {
    async fn open_tab(&self, _: Option<&str>, _: &TabOptions) -> Result<TabInfo> {
        bail!("Tot owns browser tabs")
    }
    async fn tabs(&self) -> Result<Vec<TabInfo>> {
        Ok(vec![TabInfo::simple(self.id as i64)])
    }
    async fn close_tab(&self, _: i64) -> Result<()> {
        bail!("Tot owns browser tabs")
    }
    async fn tab_driver(&self, tab: i64) -> Result<Arc<dyn TabDriver>> {
        if tab != self.id as i64 {
            bail!("This tab is not owned by the request")
        }
        Ok(self.driver.clone())
    }
    async fn state(&self, tab: i64) -> Result<Arc<TabState>> {
        if tab != self.id as i64 {
            bail!("This tab is not owned by the request")
        }
        Ok(self.state.lock().unwrap().1.clone())
    }
    async fn handoff(&self, _: i64, _: &str) -> Result<HandoffResult> {
        bail!("Use Tot's browser handoff")
    }
    async fn read_only(&self, tab: i64) -> bool {
        tab != self.id as i64 || !super::bot_input(self.id)
    }
    async fn check_input(&self, tab: i64, _: &str) -> std::result::Result<(), String> {
        if self.read_only(tab).await {
            Err("The user controls this tab".into())
        } else {
            Ok(())
        }
    }
}

pub(super) struct Engine {
    parent: rune::WindowHandle,
    out: Outbox,
    tx: SyncSender<Value>,
    root: PathBuf,
    tabs: Arc<Mutex<HashMap<TabId, Arc<Tab>>>>,
    runtime: tokio::runtime::Runtime,
    shown: Arc<Mutex<Option<TabId>>>,
    parked: Cell<[Option<TabId>; 2]>,
    viewport: Cell<Option<(TabId, [i32; 2], u32)>>,
}

impl Engine {
    pub(super) fn start(
        parent: &rune::WindowHandle,
        out: Outbox,
    ) -> std::result::Result<Self, String> {
        let Some(root) = crate::development_directory() else {
            return Err("Chromium is only available in Tot Dev.".into());
        };
        let app = PathBuf::from(std::env::var_os("TOT_RUNE_CEF_APP").unwrap_or_default());
        if !app.is_absolute() {
            return Err("Choose an absolute path to the Tot Chromium helper.".into());
        }
        let root = root.join("chromium");
        fs::create_dir_all(&root).map_err(|error| error.to_string())?;
        #[cfg(target_os = "macos")]
        let app = app.join("Contents/MacOS/Tot Chromium");
        let mut child = Command::new(app)
            .arg(&root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Couldn’t start Tot Chromium. {error}"))?;
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = sync_channel::<Value>(96);
        std::thread::spawn(move || {
            for message in rx {
                let shutdown = message["kind"] == "shutdown";
                if serde_json::to_writer(&mut stdin, &message).is_err()
                    || stdin.write_all(b"\n").is_err()
                    || shutdown
                {
                    break;
                }
            }
        });
        let tabs = Arc::new(Mutex::new(HashMap::new()));
        let weak = Arc::downgrade(&tabs);
        let shown = Arc::new(Mutex::new(None));
        let (pipe_root, pipe_out, pipe_shown) = (root.clone(), out.clone(), shown.clone());
        std::thread::spawn(move || {
            read_broker(stdout, weak, &pipe_root, &pipe_out, &pipe_shown);
            let _ = child.wait();
        });
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            parent: parent.clone(),
            root,
            out,
            tx,
            tabs,
            runtime,
            shown,
            parked: Cell::default(),
            viewport: Cell::new(None),
        })
    }

    fn queue(&self, value: Value) {
        let _ = self.tx.try_send(value);
    }

    fn tab(&self, id: TabId) -> Option<Arc<Tab>> {
        self.tabs.lock().unwrap().get(&id).cloned()
    }

    fn open(&self, id: TabId, url: String) {
        let guard: Arc<Mutex<Option<DeviceCommandGuard>>> = Arc::new(Mutex::new(None));
        let command_guard = guard.clone();
        let tx = self.tx.clone();
        let out = self.out.clone();
        let cdp = Arc::new(EmbeddedCdp::new(move |message| {
            if !command_guard
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(DeviceCommandGuard::live)
            {
                return Err(CdpError::TargetClosed);
            }
            let pointer = (message["method"] == "Input.dispatchMouseEvent")
                .then(|| {
                    Some([
                        message["params"]["x"].as_f64()? as f32,
                        message["params"]["y"].as_f64()? as f32,
                    ])
                })
                .flatten();
            tx.try_send(json!({"kind":"cdp", "tab":id, "message":message}))
                .map_err(|_| CdpError::Disconnected)?;
            if let Some(point) = pointer {
                out.post(Event::ChromiumPointer {
                    id,
                    point: Some(point),
                });
            }
            Ok(())
        }));
        let _enter = self.runtime.enter();
        let driver = CdpTabDriver::new(cdp.clone());
        let surface = rune::NativeSurface::new();
        surface.set_waker(self.out.wake.clone());
        self.tabs.lock().unwrap().insert(
            id,
            Arc::new(Tab {
                id,
                cdp,
                driver,
                guard,
                url: Mutex::new(url.clone()),
                state: Default::default(),
                action: Default::default(),
                surface,
            }),
        );
        self.queue(json!({"kind":"open","tab":id,"url":url}));
    }

    pub(super) fn input(&self, id: TabId, mut value: Value) {
        if super::bot_input(id) || *self.shown.lock().unwrap() != Some(id) {
            return;
        }
        value["tab"] = json!(id);
        self.queue(value);
    }

    pub(super) fn surface(&self, id: TabId) -> Option<rune::NativeSurface> {
        Some(self.tab(id)?.surface.clone())
    }

    fn keep_tab_frame(&self, previous: Option<TabId>, next: Option<TabId>) {
        let parked = self.parked.get();
        let retained = retained_tabs(previous, next, parked);
        self.parked.set(retained);
        for id in previous.into_iter().chain(parked.into_iter().flatten()) {
            if Some(id) != next && !retained.contains(&Some(id))
                && let Some(tab) = self.tab(id)
                && tab.surface.latest().is_some()
            {
                tab.surface.clear();
            }
        }
    }

    pub(super) fn send(&self, cmd: Cmd) {
        let simple = |id, kind| self.queue(json!({"kind":kind,"tab":id}));
        match cmd {
            Cmd::Open { id, url } => self.open(id, url),
            Cmd::OpenArtifact { id, .. } => self.out.post(Event::Failed {
                id,
                error: "HTML artifacts are not yet supported in the Chromium preview.".into(),
            }),
            Cmd::Close { id } => {
                let mut shown = self.shown.lock().unwrap();
                if *shown == Some(id) {
                    *shown = None;
                    self.viewport.set(None);
                }
                self.parked.set(self.parked.get().map(|saved| saved.filter(|saved| *saved != id)));
                if let Some(tab) = self.tabs.lock().unwrap().remove(&id) {
                    tab.cdp.close();
                    tab.surface.clear();
                }
                simple(id, "close");
            }
            Cmd::Load { id, url } => self.queue(json!({"kind":"load","tab":id,"url":url})),
            Cmd::Back { id } => simple(id, "back"),
            Cmd::Forward { id } => simple(id, "forward"),
            Cmd::Reload { id, .. } => simple(id, "reload"),
            Cmd::Stop { id } => simple(id, "stop"),
            Cmd::Zoom { id, factor } => {
                self.queue(json!({"kind":"zoom","tab":id,"level":factor.log(1.2)}))
            }
            Cmd::Focus { id } => self.input(id, json!({"kind":"focus","active":true})),
            Cmd::FocusParent => {
                if let Some(id) = *self.shown.lock().unwrap() {
                    self.queue(json!({"kind":"focus","tab":id,"active":false}));
                }
            }
            Cmd::Show {
                id,
                rect: [_, _, width, height],
                ..
            } => {
                let mut shown = self.shown.lock().unwrap();
                if *shown != id {
                    if let Some(old) = *shown {
                        self.queue(json!({"kind":"present","tab":old,"active":false}));
                    }
                    self.keep_tab_frame(*shown, id);
                    self.viewport.set(None);
                    *shown = id;
                    if let Some(id) = id {
                        self.resize_visible(id, [width, height]);
                        self.queue(json!({"kind":"present","tab":id,"active":true}));
                    }
                } else if let Some(id) = id {
                    self.resize_visible(id, [width, height]);
                }
            }
            Cmd::ParkSize { id, size } => {
                if *self.shown.lock().unwrap() != Some(id) {
                    self.resize(id, size);
                }
            }
            Cmd::DeviceNavigate { id, url, guard } => {
                if guard.live() {
                    if let Some(url) = url {
                        self.queue(json!({"kind":"load","tab":id,"url":url}));
                    } else {
                        simple(id, "reload");
                    }
                }
            }
            Cmd::DeviceAction {
                id,
                request,
                action,
                url,
                guard,
            } => {
                let (out, tab) = (self.out.clone(), self.tab(id));
                self.runtime.spawn(async move {
                    let result = if let Some(tab) = tab {
                        let _lock = tab.action.lock().await;
                        let result = if guard.live() && *tab.url.lock().unwrap() == url {
                            *tab.guard.lock().unwrap() = Some(guard);
                            let result = tokio::time::timeout(
                                Duration::from_secs(7),
                                browse(tab.clone(), action, &url),
                            )
                            .await
                            .ok()
                            .and_then(|value| value.ok());
                            *tab.guard.lock().unwrap() = None;
                            result
                        } else {
                            None
                        };
                        result
                    } else {
                        None
                    };
                    out.post(Event::DeviceAction { request, result });
                    // Keep the last point visible briefly after the action finishes.
                    tokio::time::sleep(Duration::from_millis(700)).await;
                    out.post(Event::ChromiumPointer { id, point: None });
                });
            }
            Cmd::Annotate { id, mode } => {
                self.queue(json!({"kind":"annotate","tab":id,"script":mode.script()}));
            }
            Cmd::Screenshot { id } => {
                let (out, tab, path) = (self.out.clone(), self.tab(id), frame_path(&self.root, id));
                self.runtime.spawn(async move {
                    let result = async {
                        let tab = tab.ok_or_else(|| anyhow::anyhow!("This page is no longer open."))?;
                        let url = tab.url.lock().unwrap().clone();
                        let bytes = tokio::task::spawn_blocking(move || capture_page(&tab, &path, &url)).await??;
                        let options = rune::FileDialogOptions {
                            title: "Save page screenshot".into(),
                            file_name: Some("Tot screenshot.png".into()),
                            ..Default::default()
                        };
                        let Some(path) = rune::FileDialogs::native().save(options).await? else {
                            return Ok::<_, anyhow::Error>(None);
                        };
                        let destination = tokio::task::spawn_blocking(move || {
                            fs::write(&path, bytes).map(|()| path)
                        }).await??;
                        Ok(Some(destination))
                    }.await;
                    match result {
                        Ok(Some(path)) => out.post(Event::Notice(format!("Screenshot saved to {}", path.display()))),
                        Err(error) => out.post(Event::Notice(format!("Couldn’t save screenshot. {error}"))),
                        Ok(None) => {}
                    }
                });
            }
            Cmd::AttachAnnotation { id, url, request } => {
                let (out, tab, path) = (self.out.clone(), self.tab(id), frame_path(&self.root, id));
                self.runtime.spawn_blocking(move || {
                    let result = tab.ok_or_else(|| anyhow::anyhow!("This page is no longer open."))
                        .and_then(|tab| capture_page(&tab, &path, &url));
                    out.post(Event::AnnotationImage { request, bytes: result.map_err(|error| error.to_string()) });
                });
            }
            Cmd::Shutdown => self.queue(json!({"kind":"shutdown"})),
            Cmd::AdBlocking { .. } => {}
            _ => self.out.post(Event::Notice(
                "This control isn’t available in the Chromium dev preview yet.".into(),
            )),
        }
    }

    fn resize_visible(&self, id: TabId, physical: [i32; 2]) {
        let scale = self.parent.scale().unwrap_or(1.).clamp(1., 3.);
        let logical = physical.map(|value| (f64::from(value) / scale).round() as i32);
        let geometry = (id, logical, (scale * 1000.).round() as u32);
        if self.viewport.get() != Some(geometry)
            && self.tx.try_send(json!({"kind":"resize","tab":id,"width":logical[0],"height":logical[1],"scale":scale})).is_ok()
        {
            self.viewport.set(Some(geometry));
        }
    }

    fn resize(&self, id: TabId, [width, height]: [i32; 2]) {
        let scale = self.parent.scale().unwrap_or(1.).clamp(1., 3.);
        let logical = |value: i32| (f64::from(value) / scale).round() as i32;
        self.queue(json!({"kind":"resize","tab":id,"width":logical(width),"height":logical(height),"scale":scale}));
    }
}

/// A tab switch can first park every page before Rune lays out the new page. Keep
/// both candidates through that gap. Once a tab is shown, only one hidden tab's
/// final frame stays in memory. No frame is ever presented in another tab.
fn retained_tabs(previous: Option<TabId>, next: Option<TabId>, parked: [Option<TabId>; 2]) -> [Option<TabId>; 2] {
    let mut retained = [None; 2];
    let mut count = 0;
    let limit = if next.is_some() { 1 } else { 2 };
    for id in previous.into_iter().chain(parked.into_iter().flatten()) {
        if Some(id) == next || retained.contains(&Some(id)) { continue; }
        if count == limit { break; }
        retained[count] = Some(id);
        count += 1;
    }
    retained
}

#[cfg(test)]
mod tab_frames_tests {
    use super::retained_tabs;

    #[test]
    fn adjacent_tab_keeps_its_frame_across_park_then_restore() {
        let empty = [None; 2];
        let blank = retained_tabs(Some(1), None, empty);
        assert_eq!(blank, [Some(1), None]);
        let returned = retained_tabs(None, Some(1), blank);
        assert_eq!(returned, empty);
        let switched = retained_tabs(Some(1), Some(2), returned);
        let parked = retained_tabs(Some(2), None, switched);
        assert_eq!(parked, [Some(2), Some(1)]);
        assert_eq!(retained_tabs(None, Some(1), parked), [Some(2), None]);
        assert_eq!(retained_tabs(None, Some(3), parked), [Some(2), None]);
    }
}

/// Rune only forwards keys from the focused, human-controlled viewport. Work
/// and app shortcuts still get first refusal outside this small input mapping.
pub(crate) fn chromium_key(ev: &rune::KeyEvent) -> Option<Value> {
    use rune::Key;
    match &ev.key {
        Key::Text(text) if !ev.is_command_chord() && !text.is_empty() =>
            return Some(json!({"kind":"text","text":text})),
        _ => {}
    }
    let (key, code, command) = match ev.key {
        Key::Backspace => ("Backspace", 8, None),
        Key::Tab => ("Tab", 9, None),
        Key::Enter => ("Enter", 13, None),
        Key::Escape => ("Escape", 27, None),
        Key::PageUp => ("PageUp", 33, None),
        Key::PageDown => ("PageDown", 34, None),
        Key::End => ("End", 35, None),
        Key::Home => ("Home", 36, None),
        Key::Left => ("ArrowLeft", 37, None),
        Key::Up => ("ArrowUp", 38, None),
        Key::Right => ("ArrowRight", 39, None),
        Key::Down => ("ArrowDown", 40, None),
        Key::Delete => ("Delete", 46, None),
        Key::Command('a') => ("a", 65, Some("selectAll")),
        Key::Command('c') => ("c", 67, Some("copy")),
        Key::Command('x') => ("x", 88, Some("cut")),
        Key::Command('z') => ("z", 90, Some(if ev.mods.shift { "redo" } else { "undo" })),
        _ => return None,
    };
    let modifiers = u8::from(ev.mods.alt) | (u8::from(ev.mods.ctrl) << 1)
        | (u8::from(ev.mods.logo || cfg!(target_os = "macos") && ev.mods.cmd) << 2)
        | (u8::from(ev.mods.shift) << 3);
    Some(json!({"kind":"key","key":key,"virtualKey":code,"modifiers":modifiers,"command":command}))
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.queue(json!({"kind":"shutdown"}));
    }
}

fn frame_path(root: &Path, id: TabId) -> PathBuf {
    root.join("frames").join(format!("{id}.bgra"))
}

fn read_frame(path: &Path) -> Result<ByteFrame> {
    let mut file = fs::File::open(path)?;
    let mut header = [0; 12];
    file.read_exact(&mut header)?;
    let width = u32::from_le_bytes(header[..4].try_into()?);
    let height = u32::from_le_bytes(header[4..8].try_into()?);
    let scale = u32::from_le_bytes(header[8..].try_into()?) as f32 / 1000.;
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) || !(1. ..=3.).contains(&scale)
    {
        bail!("Invalid Chromium frame size")
    }
    let mut pixels = vec![0; (width * height * 4) as usize];
    file.read_exact(&mut pixels)?;
    Ok(ByteFrame { width, height, format: Format::Bgra, color: Default::default(), planes: [pixels, Vec::new()] })
}

fn png_image(ByteFrame { width, height, planes: [mut pixels, _], .. }: ByteFrame) -> Result<Vec<u8>> {
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&pixels)?;
    writer.finish()?;
    Ok(bytes)
}

fn capture_page(tab: &Tab, path: &Path, url: &str) -> Result<Vec<u8>> {
    if *tab.url.lock().unwrap() != url {
        bail!("The Chromium page changed before capture.");
    }
    let frame = read_frame(path)?;
    if *tab.url.lock().unwrap() != url {
        bail!("The Chromium page changed during capture.");
    }
    png_image(frame)
}

fn read_broker(
    stdout: impl Read,
    tabs: Weak<Mutex<HashMap<TabId, Arc<Tab>>>>,
    root: &Path,
    out: &Outbox,
    shown: &Mutex<Option<TabId>>,
) {
    let mut frame_id = 0u64;
    let mut reader = BufReader::new(stdout);
    loop {
        let mut line = Vec::new();
        if std::io::Read::by_ref(&mut reader)
            .take(MAX_WIRE)
            .read_until(b'\n', &mut line)
            .unwrap_or(0)
            == 0
            || line.len() as u64 >= MAX_WIRE
        {
            break;
        }
        let Ok(mut event) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let Some(id) = event["tab"].as_u64() else {
            continue;
        };
        let Some(tabs) = tabs.upgrade() else {
            return;
        };
        let tab = tabs.lock().unwrap().get(&id).cloned();
        let Some(tab) = tab else {
            continue;
        };
        let value = event["text"].as_str().unwrap_or_default();
        match event["kind"].as_str() {
            Some("cdp") => tab.cdp.receive(event["message"].take()),
            Some("frame") => {
                if *shown.lock().unwrap() != Some(id) { continue; }
                if let Ok(frame) = read_frame(&frame_path(root, id)) {
                    // Closing or hiding the tab while the frame was read must not wake Rune.
                    let shown = shown.lock().unwrap();
                    if *shown == Some(id) {
                        frame_id = frame_id.wrapping_add(1);
                        let _ = tab.surface.push_bytes(frame, frame_id);
                    }
                }
            }
            Some("url") => {
                *tab.url.lock().unwrap() = value.into();
                out.post(Event::Url {
                    id,
                    url: value.into(),
                });
            }
            Some("title") => out.post(Event::Title {
                id,
                title: value.into(),
            }),
            Some("loading") => out.post(Event::Loading { id, loading: true }),
            Some("loaded") => {
                out.post(Event::Committed { id });
                out.post(Event::Loading { id, loading: false });
                out.post(Event::History {
                    id,
                    back: matches!(value, "back" | "both"),
                    forward: matches!(value, "forward" | "both"),
                });
                out.post(Event::Visited { id });
            }
            Some("closed") => tab.cdp.close(),
            Some("failed") => out.post(Event::Failed {
                id,
                error: format!("Chromium couldn’t load the page ({value})."),
            }),
            _ => {}
        }
    }
    if let Some(tabs) = tabs.upgrade() {
        for tab in tabs.lock().unwrap().values() {
            tab.cdp.close();
        }
        out.post(Event::Stopped("The Chromium helper disconnected.".into()));
    }
}

async fn browse(tab: Arc<Tab>, action: PageAction, url: &str) -> Result<Value> {
    let (kind, mut args, scope) = action.browse_input();
    {
        let mut state = tab.state.lock().unwrap();
        if state.0 != scope {
            *state = (scope, Arc::new(TabState::default()));
        }
    }
    let name = if kind == "type" && args["clear"] == true {
        "fill"
    } else {
        kind
    };
    let options = args.as_object_mut().unwrap();
    if let Some(locator) = options
        .remove("locator")
        .and_then(|value| value.as_str().map(str::to_owned))
    {
        if let Some(reference) = locator.strip_prefix("aria-ref=") {
            options.insert("ref".into(), json!(reference));
        } else {
            let selector = super::safe_action::named_selector(&locator)
                .unwrap_or_else(|| locator.strip_prefix("css=").unwrap_or(&locator).to_owned());
            options.insert("selector".into(), json!(selector));
        }
    }
    if let Some(selector) = options
        .get("selector")
        .and_then(Value::as_str)
        .and_then(super::safe_action::named_selector)
    {
        options.insert("selector".into(), json!(selector));
    }
    for ignored in ["clear", "includeImage", "confirm", "timeoutMs"] {
        options.remove(ignored);
    }
    if kind == "snapshot" {
        // Keep early navigation refs as well as a useful amount of page structure.
        options.insert("compact".into(), json!(false));
        options.insert("maxItems".into(), json!(150));
    }
    options.insert("timeout".into(), json!(4800));
    options.insert("tab".into(), json!(tab.id));
    let tool = browse_page::managed_tools()
        .into_iter()
        .find(|tool| tool.spec().name == name)
        .ok_or_else(|| anyhow::anyhow!("Unsupported managed browser action"))?;
    let ctx = ToolContext {
        browser: tab.clone(),
        file_roots: vec![],
    };
    let result = tool.call(ctx.clone(), args).await?;
    if result.is_error {
        let reason = result.content.iter().find_map(|item| match item {
            Content::Text { text } => Some(text.chars().take(360).collect::<String>()),
            _ => None,
        });
        return Ok(
            json!({"browserError":reason.unwrap_or_else(|| "Browse could not complete this action".into())}),
        );
    }
    if let Some(value) = result.structured_content {
        return Ok(value);
    }
    let text = result
        .content
        .into_iter()
        .find_map(|item| match item {
            Content::Text { text } => Some(text),
            _ => None,
        })
        .unwrap_or_default();
    if kind == "snapshot" {
        let tree = text.chars().take(10000).collect::<String>();
        let mut result = json!({"accessibilityTree":tree,"browserEngine":"chromium","automation":"tot-browse"});
        match tokio::time::timeout(Duration::from_millis(1300), rendered_text(&ctx, tab.id, url)).await {
            Ok(Ok(observation)) if observation.is_object() => {
                result["visibleText"] = observation["text"].clone();
                result["inspectionScope"] = json!("Rendered text in the current top-level document, including below the fold. Hidden content, editable values and embedded documents are not read.");
                result["visibleTextTruncated"] = observation["truncated"].clone();
            }
            _ => result["omitted"] = json!(["Rendered page text was unavailable. The accessibility outline is separate; scroll or inspect the same tab with includeImage=true."]),
        }
        if let Ok(Ok(tables)) = tokio::time::timeout(
            Duration::from_millis(1300),
            browse_page::managed_tables(&ctx, tab.id as i64),
        )
        .await
            && tables["tables"]
                .as_array()
                .is_some_and(|tables| !tables.is_empty())
        {
            result["renderedTables"] = tables;
        }
        if let Ok(metrics) = tab.cdp.send("Page.getLayoutMetrics", json!({}), None).await {
            let viewport = &metrics["cssLayoutViewport"];
            result["layoutViewport"] = json!({"widthCssPx":viewport["clientWidth"],"heightCssPx":viewport["clientHeight"],"scrollXCssPx":viewport["pageX"],"scrollYCssPx":viewport["pageY"]});
        }
        Ok(result)
    } else {
        let mut data = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({}));
        if kind == "wait_for" {
            data["matched"] = json!(data["ok"] == true);
        }
        Ok(data)
    }
}

async fn rendered_text(ctx: &ToolContext, tab: TabId, url: &str) -> Result<Value> {
    let page = browse_page::state::tab(ctx, tab as i64).await?.page(ctx).await?;
    page.call_helpers_fn(
        &page.main_frame(),
        include_str!("rendered_text.js"),
        &[Arg::Json(json!(url))],
        false,
        false,
    ).await
}
