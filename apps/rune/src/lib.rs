mod host;
pub use host::Connection;
use host::{Channel, Host, Message};
use rune::{
    App, AppSpec, Cx, El, Latest, ScrollSpec, TextEdit, Tx, col, el, row, text, text_input,
    tok::{self, type_},
};
use std::{collections::HashMap, time::Duration};

#[derive(Clone, PartialEq, Eq, Hash, Default)]
enum Page {
    #[default]
    Main,
    Project(String),
    Worker(String, String),
}
struct Workspace {
    channels: Vec<Channel>,
    messages: Vec<Message>,
}
struct State {
    host: Host,
    page: Page,
    workspace: Workspace,
    editor: TextEdit,
    drafts: HashMap<Page, String>,
    receipts: HashMap<Page, (String, String)>,
    sidebar: bool,
    error: String,
    delivery_error: String,
    refresh: Latest<Result<Workspace, String>>,
    sending: bool,
    next_read: f64,
    delivery: Latest<(Page, String, Result<(), String>)>,
}
impl State {
    fn load(&self) {
        let host = self.host.clone();
        self.refresh.request(self.page.clone(), move |page| {
            let channels = host.channels()?;
            let messages = match page {
                Page::Main => host.history(None)?,
                Page::Worker(id, _) => host.history(Some(&id))?,
                Page::Project(id) => match channels.iter().find(|c| c.id == id) {
                    Some(c) => match c.thread_id.as_deref() {
                        Some(id) => host.history(Some(id))?,
                        None => vec![],
                    },
                    None => return Err("This project channel is unavailable.".into()),
                },
            };
            Ok(Workspace { channels, messages })
        });
    }
    fn open(&mut self, page: Page) {
        self.sidebar = false;
        if self.page == page {
            return;
        }
        self.drafts
            .insert(self.page.clone(), self.editor.text.clone());
        self.editor = TextEdit::new(self.drafts.get(&page).map(String::as_str).unwrap_or(""));
        self.page = page;
        self.workspace.messages.clear();
        self.error.clear();
        self.delivery_error.clear();
        self.load();
    }
    fn send(&mut self) {
        let text = self.editor.text.trim().to_owned();
        if self.sending || text.is_empty() || text.chars().count() > 20000 {
            return;
        }
        let recipient = match &self.page {
            Page::Main => None,
            Page::Project(id) => Some(id.clone()),
            Page::Worker(..) => return,
        };
        let id = self
            .receipts
            .get(&self.page)
            .filter(|(draft, _)| draft == &text)
            .map(|(_, id)| id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        self.receipts
            .insert(self.page.clone(), (text.clone(), id.clone()));
        let host = self.host.clone();
        self.sending = true;
        self.delivery_error.clear();
        self.delivery.request(self.page.clone(), move |page| {
            let result = host.send(recipient.as_deref(), &text, &id);
            (page, text, result)
        });
    }
}
fn poll(s: &mut State, now: f64, tx: &mut Tx) -> bool {
    let mut changed = false;
    if let Some(result) = s.refresh.take() {
        match result {
            Ok(work) => {
                s.workspace = work;
                s.error.clear();
            }
            Err(e) => s.error = e,
        };
        s.next_read = now + 5.0;
        changed = true;
    }
    if let Some((page, sent, result)) = s.delivery.take() {
        s.sending = false;
        match result {
            Ok(()) => {
                s.receipts.remove(&page);
                if s.page == page && s.editor.text.trim() == sent {
                    s.editor = TextEdit::new("");
                }
                if s.drafts
                    .get(&page)
                    .is_some_and(|draft| draft.trim() == sent)
                {
                    s.drafts.remove(&page);
                }
                s.load();
            }
            Err(e) => s.delivery_error = e,
        }
        changed = true;
    }
    if now >= s.next_read && !s.refresh.is_pending() {
        s.load();
        s.next_read = now + 5.0;
    }
    tx.wake_after(Duration::from_secs(5));
    changed
}
fn nav_button(label: String, page: Page, s: &State, dark: bool) -> El {
    let theme = tok::theme(dark);
    let selected = s.page == page;
    let mut item = el()
        .role("button")
        .label(label.clone())
        .focusable(true)
        .h(44.)
        .w_full()
        .px(12.)
        .justify_center()
        .radius(6.)
        .child(text(label).font(type_::LABEL).color(theme.text))
        .on_press(move |s: &mut State| s.open(page.clone()));
    if selected {
        item = item.fill(theme.control_off);
    }
    item
}
fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = cx.system_dark();
    let theme = tok::theme(dark);
    let narrow = cx.window_size().0 < 720.;
    let [top, right, bottom, left] = cx.safe_area();
    let mut nav = col()
        .key("channels")
        .h_full()
        .w(if narrow {
            cx.window_size().0 - left - right
        } else {
            220.
        })
        .px(12.)
        .gap(3.)
        .fill(theme.card)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });
    nav = nav
        .child(nav_button("Tot".into(), Page::Main, s, dark))
        .child(
            text("Project channels")
                .font(type_::LABEL)
                .color(theme.text_secondary)
                .pt(14.),
        );
    for c in &s.workspace.channels {
        let active = c
            .workers
            .iter()
            .filter(|w| {
                matches!(
                    w.status.as_str(),
                    "preparing" | "pending" | "queued" | "starting" | "running" | "waiting"
                )
            })
            .count();
        let label = if c.attention.is_some() {
            format!("{} · Needs you", c.name)
        } else if active > 0 {
            format!("{} · {} active", c.name, active)
        } else if c.working {
            format!("{} · Working", c.name)
        } else {
            c.name.clone()
        };
        nav = nav.child(nav_button(label, Page::Project(c.id.clone()), s, dark));
    }
    nav = nav.child(
        text("In progress")
            .font(type_::LABEL)
            .color(theme.text_secondary)
            .pt(14.),
    );
    let mut has_work = false;
    for c in &s.workspace.channels {
        for w in &c.workers {
            if !matches!(
                w.status.as_str(),
                "preparing" | "pending" | "queued" | "starting" | "running" | "waiting" | "paused"
            ) {
                continue;
            }
            has_work = true;
            nav = nav.child(nav_button(
                format!(
                    "{} · {} · {}",
                    w.title,
                    c.name,
                    match w.status.as_str() {
                        "running" => "Working",
                        "paused" => "Paused",
                        "waiting" => "Waiting",
                        _ => "Starting",
                    }
                ),
                Page::Worker(w.thread_id.clone(), w.title.clone()),
                s,
                dark,
            ));
        }
    }
    if !has_work {
        nav = nav.child(
            text(
                if s.refresh.is_pending() && s.workspace.channels.is_empty() {
                    "Loading…"
                } else if !s.error.is_empty() {
                    "Activity unavailable"
                } else {
                    "No active work"
                },
            )
            .font(type_::LABEL)
            .color(theme.text_secondary),
        );
    }
    let title = match &s.page {
        Page::Main => "Tot",
        Page::Worker(_, title) => title.as_str(),
        Page::Project(id) => s
            .workspace
            .channels
            .iter()
            .find(|c| &c.id == id)
            .map(|c| c.name.as_str())
            .unwrap_or("Project"),
    };
    let mut header = row().h(46.).gap(12.);
    if narrow {
        header = header.child(
            el().role("button")
                .label("Open channels")
                .focusable(true)
                .h(44.)
                .px(8.)
                .child(
                    text("Channels")
                        .font(type_::LABEL)
                        .color(theme.text_secondary),
                )
                .on_press(|s: &mut State| s.sidebar = true),
        );
    }
    header = header.child(text(title.to_owned()).font(type_::TITLE).color(theme.text));
    let mut transcript = col()
        .key("transcript")
        .grow(1.)
        .shrink()
        .w_full()
        .gap(14.)
        .scroll(ScrollSpec { stick_bottom: true });
    for m in &s.workspace.messages {
        let speaker = if m.role == "user" { "You" } else { title };
        let visible = m.text.split("\n\n<tot-act-as>").next().unwrap_or("").trim();
        if visible.is_empty() {
            continue;
        }
        transcript = transcript.child(
            col()
                .w_full()
                .gap(4.)
                .child(
                    text(speaker.to_owned())
                        .font(type_::LABEL)
                        .color(theme.text_secondary),
                )
                .child(
                    text(visible.to_owned())
                        .font(type_::BODY)
                        .color(theme.text)
                        .w_full(),
                ),
        );
    }
    let mut body = col()
        .grow(1.)
        .shrink()
        .h_full()
        .px(16.)
        .gap(8.)
        .child(header)
        .child(transcript);
    for error in [&s.error, &s.delivery_error] {
        if !error.is_empty() {
            body = body.child(
                text(error.to_owned())
                    .font(type_::LABEL)
                    .color(theme.text_secondary),
            );
        }
    }
    if !matches!(s.page, Page::Worker(..)) {
        body = body.child(
            row()
                .w_full()
                .gap(8.)
                .child(
                    text_input(&s.editor, type_::BODY)
                        .key("message")
                        .label(format!("Message {title}"))
                        .placeholder(format!("Message {title}"), theme.text_secondary)
                        .color(theme.text)
                        .grow(1.)
                        .shrink()
                        .h(44.)
                        .px(10.)
                        .radius(8.)
                        .fill(theme.card)
                        .on_edit(|s: &mut State| &mut s.editor)
                        .on_submit(|s: &mut State, _| s.send()),
                )
                .child(
                    el().role("button")
                        .label("Send message")
                        .focusable(true)
                        .h(44.)
                        .px(10.)
                        .center()
                        .child(
                            text(if s.sending { "Sending…" } else { "Send" })
                                .font(type_::LABEL)
                                .color(theme.text),
                        )
                        .on_press(|s: &mut State| s.send()),
                ),
        );
    }
    let mut root = row()
        .w_full()
        .h_full()
        .fill(theme.bg)
        .pt(top + 6.)
        .pl(left)
        .pr(right)
        .pb(bottom.max(cx.keyboard_inset()) + 6.);
    if !narrow || s.sidebar {
        root = root.child(nav);
    }
    if !narrow || !s.sidebar {
        root = root.child(body);
    }
    root
}
fn workspace(connection: Connection) -> Result<App<State>, String> {
    let host = Host::new(connection)?;
    let spec = AppSpec {
        fonts: &[
            include_bytes!("../../native/Shared/Resources/Fonts/OpenMono-Regular.ttf"),
            include_bytes!("../../native/Shared/Resources/Fonts/OpenMono-Medium.ttf"),
        ],
        families: ("OpenMono", "OpenMono"),
        setup: Some(|s: &mut State, w| {
            s.refresh.set_waker(w.clone());
            s.delivery.set_waker(w);
            s.load();
        }),
        poll: Some(poll),
        ..AppSpec::new("Tot", (960., 680.), || unreachable!(), view)
    };
    Ok(App::new(spec).init(move || State {
        host,
        page: Page::Main,
        workspace: Workspace {
            channels: vec![],
            messages: vec![],
        },
        editor: TextEdit::new(""),
        drafts: HashMap::new(),
        receipts: HashMap::new(),
        sidebar: cfg!(target_os = "ios"),
        error: String::new(),
        delivery_error: String::new(),
        refresh: Latest::default(),
        sending: false,
        next_read: 5.,
        delivery: Latest::default(),
    }))
}
pub fn run(connection: Connection) -> Result<(), String> {
    workspace(connection)?.run();
    Ok(())
}

/// The UIKit host passes its paired connection over this in-process call on the main thread.
#[cfg(target_os = "ios")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tot_rune_create(data: *const u8, len: usize) -> *mut std::ffi::c_void {
    if data.is_null() || len == 0 || len > 65536 {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    serde_json::from_slice(bytes)
        .ok()
        .and_then(|record| workspace(record).ok())
        .map(rune::ios::view_app)
        .unwrap_or(std::ptr::null_mut())
}
