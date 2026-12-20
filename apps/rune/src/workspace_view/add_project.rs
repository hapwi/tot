//! The project palette's Add project view. It registers a folder through one explicitly chosen Tot
//! host's own browse and add APIs (Settings › Projects uses the same endpoints): the host this
//! window is connected to, or, when the window is paired with another computer, the Tot host
//! installed on this computer. Every path it submits came from that same host's own folder
//! listing, so a folder on one machine is never submitted to another. Adding on this computer
//! never switches the window's connection.

use super::*;
use crate::desktop_surfaces::{
    DesktopClient,
    ui::{primary_button, segment, segment_track},
};
use rune::{HasPopup, Latest, TextEdit, Tx};
use std::path::PathBuf;

/// One folder listing from a host's `/api/projects/browse`.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ProjectFolders {
    pub path: String,
    pub parent: Option<String>,
    pub machine: String,
    pub folders: Vec<Folder>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Folder {
    pub name: String,
    pub path: String,
    pub repository: bool,
}

fn browse(client: &DesktopClient, path: &str) -> Result<ProjectFolders, String> {
    let dir = client.browse_project_folder(path)?;
    Ok(ProjectFolders {
        path: dir.path,
        parent: dir.parent,
        machine: dir.machine,
        folders: dir.folders.into_iter()
            .map(|f| Folder { name: f.name, path: f.path, repository: f.repository })
            .collect(),
    })
}

/// This computer's installed Tot host, read from its receipt as the app's host setup writes it
/// (`local_host::receipt` in the app binary): its loopback origin and instance.
fn this_computer_host() -> Result<Option<(String, String)>, String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("HOME is not set.")?;
    let base = if cfg!(target_os = "macos") {
        home.join("Library/Application Support/tot-host")
    } else {
        std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".local/share")).join("tot-host")
    };
    let text = match std::fs::read_to_string(base.join("installation.json")) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("The Tot host receipt on this computer could not be read.".into()),
    };
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw { origin: String, #[serde(default)] instance_id: String }
    let raw: Raw = serde_json::from_str(&text).map_err(|_| "The Tot host receipt on this computer is invalid.")?;
    let origin = reqwest::Url::parse(&raw.origin).ok()
        .filter(|u| u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port().is_some() && u.path() == "/")
        .map(|u| u.origin().ascii_serialization())
        .ok_or("The Tot host receipt on this computer has an invalid address.")?;
    if raw.instance_id.is_empty() {
        return Err("The Tot host on this computer hasn't finished setting up.".into());
    }
    Ok(Some((origin, raw.instance_id)))
}

/// Which Tot host a folder is chosen on and registered with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Place {
    /// The host this window is connected to.
    Connected,
    /// The Tot host installed on this computer, while the window is paired elsewhere.
    ThisComputer,
}

/// Whether this computer offers a second, separate place to add folders.
#[derive(Clone)]
pub(crate) enum Local {
    /// The connected host already is this computer's host.
    Same,
    /// This computer's own Tot host, reached at its loopback address without a token.
    Available(DesktopClient),
    /// No usable host on this computer, with the reason shown to the user.
    Unavailable(String),
}

enum Done {
    Folders(ProjectFolders),
    Added { machine: String, title: String },
}

pub(crate) struct AddProject {
    pub open: bool,
    pub place: Place,
    pub local: Local,
    /// The listing on screen and the host it came from.
    pub listing: Option<(Place, ProjectFolders)>,
    pub path: TextEdit,
    pub filter: TextEdit,
    pub title: TextEdit,
    blank: bool,
    pub(super) naming: bool,
    cursor: usize,
    request_id: String,
    pub error: Option<String>,
    pub notice: Option<String>,
    job: Latest<(Place, Result<Done, String>)>,
}

impl Default for AddProject {
    fn default() -> Self {
        Self {
            open: false,
            place: Place::Connected,
            local: Local::Same,
            listing: None,
            path: TextEdit::new(""),
            filter: TextEdit::new(""),
            title: TextEdit::new(""),
            blank: false,
            naming: false,
            cursor: 0,
            request_id: uuid::Uuid::new_v4().to_string(),
            error: None,
            notice: None,
            job: Latest::default(),
        }
    }
}

/// Resolves this computer's place from the connected host's identity: a tokenless loopback
/// connection (`local:` identity) is this computer, so it offers just the one place.
pub(crate) fn resolve_local(connected_identity: &str) -> Local {
    if connected_identity.starts_with("local:") {
        return Local::Same;
    }
    match this_computer_host() {
        Ok(Some((_, instance))) if connected_identity == format!("instance:{instance}") => Local::Same,
        Ok(Some((origin, instance))) => match DesktopClient::new(&origin, &instance, "", None, None) {
            Ok(client) => Local::Available(client),
            Err(error) => Local::Unavailable(error),
        },
        Ok(None) => Local::Unavailable("No Tot host is installed on this computer.".into()),
        Err(error) => Local::Unavailable(error),
    }
}

impl AddProject {
    pub fn toggle(&mut self, connected: &DesktopClient, local: Local, wake: Option<&rune::Waker>) {
        if self.open {
            self.close();
            return;
        }
        *self = Self { open: true, local, ..Self::default() };
        if let Some(wake) = wake {
            self.job.set_waker(wake.clone());
        }
        self.browse(connected, String::new());
    }

    pub fn close(&mut self) {
        self.open = false;
        self.listing = None;
        self.error = None;
    }

    fn client(&self, connected: &DesktopClient) -> Option<DesktopClient> {
        match (self.place, &self.local) {
            (Place::Connected, _) => Some(connected.clone()),
            (Place::ThisComputer, Local::Available(client)) => Some(client.clone()),
            (Place::ThisComputer, _) => None,
        }
    }

    pub fn choose(&mut self, connected: &DesktopClient, place: Place) {
        if self.place == place {
            return;
        }
        if place == Place::ThisComputer && !matches!(self.local, Local::Available(_)) {
            return;
        }
        self.place = place;
        self.listing = None;
        self.path = TextEdit::new("");
        self.filter = TextEdit::new("");
        self.notice = None;
        self.browse(connected, String::new());
    }

    pub fn browse(&mut self, connected: &DesktopClient, path: String) {
        let Some(client) = self.client(connected) else { return };
        let place = self.place;
        self.error = None;
        self.notice = None;
        self.job.request((), move |_| (place, browse(&client, &path).map(Done::Folders)));
    }

    /// The folder Add would register: the listed folder on the chosen host, unedited.
    pub fn selected(&self) -> Option<&ProjectFolders> {
        self.listing
            .as_ref()
            .filter(|(place, dir)| *place == self.place && self.path.text.trim() == dir.path)
            .map(|(_, dir)| dir)
    }

    pub fn submit(&mut self, connected: &DesktopClient) {
        if self.busy() || self.notice.is_some() { return; }
        if self.blank {
            let title = self.title.text.trim().to_owned();
            if title.is_empty() { return; }
            let Some(client) = self.client(connected) else { return };
            let request_id = self.request_id.clone();
            let place = self.place;
            let machine = place_name(self, place);
            self.error = None;
            self.notice = Some("Creating project…".into());
            self.job.request((), move |_| (place,
                client.create_project_workspace(&title, &request_id)
                    .map(|()| Done::Added { machine, title })));
            return;
        }
        let Some(dir) = self.selected() else { return };
        let (root, machine) = (dir.path.clone(), dir.machine.clone());
        let Some(client) = self.client(connected) else { return };
        let title = self.title.text.trim().to_owned();
        let place = self.place;
        self.error = None;
        self.notice = Some("Adding project…".into());
        self.job.request((), move |_| {
            let named = (!title.is_empty()).then_some(title.as_str());
            let result = client.add_project(&root, named).map(|()| Done::Added {
                machine,
                title: named.map(str::to_owned).unwrap_or_else(|| folder_name(&root)),
            });
            (place, result)
        });
    }

    pub fn busy(&self) -> bool {
        self.job.is_pending()
    }

    /// Applies finished requests. Results for a place the user has since left are dropped.
    pub fn poll(&mut self) -> bool {
        let Some((place, result)) = self.job.take() else { return false };
        if place != self.place {
            return self.open;
        }
        match result {
            Ok(Done::Folders(dir)) => {
                self.path = TextEdit::new(&dir.path);
                if self.listing.is_some() { self.filter = TextEdit::new(""); }
                self.cursor = 0;
                self.listing = Some((place, dir));
            }
            Ok(Done::Added { machine, title }) => {
                self.title = TextEdit::new("");
                self.notice = Some(match place {
                    Place::Connected => format!("Added {title} on {machine}."),
                    Place::ThisComputer => format!(
                        "Added {title} to the Tot host on this computer ({machine}). This window stays connected to its current host."
                    ),
                });
            }
            Err(error) => {
                self.notice = None;
                self.error = Some(match (place, self.listing.is_none()) {
                    (Place::ThisComputer, true) => format!("The Tot host on this computer isn't reachable: {error}"),
                    _ => error,
                });
            }
        }
        self.open
    }
}

fn folder_name(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(path).to_owned()
}

/// The sidebar's + beside Projects.
pub(super) fn button(s: &State, c: &Colors) -> El {
    let open = s.add_project.open;
    el().key("add-project-button")
        .size(22., 22.)
        .center()
        .radius(6.)
        .continuous_corners()
        .hover_fill(c.hover)
        .focus_fill(c.hover)
        .cursor(Cursor::Pointer)
        .role("button")
        .label("Add project")
        .help("Add project")
        .focusable(true).press_on_return().has_popup(HasPopup::Dialog)
        .fill(if open { c.active } else { c.active.alpha(0.) })
        .on_press_tx(|s: &mut State, tx: &mut rune::Tx| {
            super::project_palette::open(s, tx, Some("add-project-button"));
            super::project_palette::add(s, tx);
        })
        .child(icon(&work_area_view::ICON_PLUS, 12.).color(if open { c.text } else { c.muted }))
}

fn place_name(a: &AddProject, place: Place) -> String {
    match &a.listing {
        Some((listed, dir)) if *listed == place => dir.machine.clone(),
        _ => match place {
            Place::Connected => "Connected host".into(),
            Place::ThisComputer => "This computer".into(),
        },
    }
}

use super::project_palette::{keycap, option, search, close};

const QUERY: &str = "add-project-path";
const TITLE_INPUT: &str = "add-project-title";
const LIST: &str = "add-project-folders";

pub(super) fn back(s: &mut State, tx: &mut Tx) {
    let a = &mut s.add_project;
    if a.naming && a.notice.is_none() {
        a.naming = false;
        a.blank = false;
        a.error = None;
        a.title = TextEdit::default();
        tx.focus_when_shown(QUERY, false);
    } else {
        search(s, tx);
    }
}

#[derive(Clone)]
enum Action {
    Browse(String),
    UseFolder,
    Blank,
}

struct Choice {
    key: String,
    name: String,
    detail: &'static str,
    action: Action,
}

fn choices(a: &AddProject) -> Vec<Choice> {
    let mut rows = Vec::new();
    let query = a.filter.text.trim();
    if query.contains(['/', '\\']) || query == ".." {
        let path = if query == ".." {
            a.selected().and_then(|d| d.parent.clone())
        } else {
            Some(query.strip_prefix("~/").unwrap_or(query).to_owned())
        };
        if let Some(path) = path {
            rows.push(Choice { key: "add-project-go".into(), name: query.into(), detail: "Open path", action: Action::Browse(path) });
        }
        return rows;
    }
    let term = query.to_lowercase();
    if let Some(dir) = a.selected() {
        if term.is_empty() {
            rows.push(Choice { key: "add-project-use".into(), name: "Use this folder".into(),
                detail: "", action: Action::UseFolder });
            if let Some(parent) = &dir.parent {
                rows.push(Choice { key: "add-project-parent".into(), name: "Parent folder".into(),
                    detail: "↑", action: Action::Browse(parent.clone()) });
            }
        }
        for folder in dir.folders.iter().filter(|f| f.name.to_lowercase().contains(&term)) {
            rows.push(Choice { key: format!("add-project-folder/{}", folder.path), name: folder.name.clone(),
                detail: if folder.repository { "Git" } else { "" }, action: Action::Browse(folder.path.clone()) });
        }
    }
    if "blank project".contains(&term) {
        rows.push(Choice { key: "add-project-blank-mode".into(), name: "Blank project".into(),
            detail: "No folder", action: Action::Blank });
    }
    rows
}

fn activate(s: &mut State, tx: &mut Tx, action: &Action) {
    let a = &mut s.add_project;
    if a.busy() { return; }
    match action {
        Action::Browse(path) => {
            a.browse(&s.surfaces.client, path.clone());
            tx.scroll_to_instant(LIST, 0., 0.);
            tx.focus_when_shown(QUERY, false);
        }
        Action::Blank | Action::UseFolder => {
            a.naming = true;
            a.blank = matches!(action, Action::Blank);
            a.request_id = uuid::Uuid::new_v4().to_string();
            a.error = None;
            tx.focus_when_shown(TITLE_INPUT, false);
        }
    }
}

pub(super) fn pane(s: &State, c: &Colors, narrow: bool) -> El {
    let a = &s.add_project;
    let busy = a.busy();
    let can_manage = a.place == Place::ThisComputer || s.surfaces.client.scopes().can_manage_limits;
    let rows = std::rc::Rc::new(if a.naming { Vec::new() } else { choices(a) });
    let current = a.cursor.min(rows.len().saturating_sub(1));
    let added = !busy && a.notice.is_some();
    let disabled = busy || !can_manage || if a.blank { a.title.text.trim().is_empty() } else { a.selected().is_none() };
    let style = TextStyle::new(16., 400.).lh(22.);
    let input = if a.naming {
        let default_name = if a.blank { "Name your project".into() } else { folder_name(&a.path.text) };
        text_input(&a.title, style).key(TITLE_INPUT).role("textbox").label("Project name")
            .placeholder(default_name, c.muted).disabled(a.notice.is_some())
            .on_edit(|s: &mut State| &mut s.add_project.title)
            .on_submit(move |s: &mut State, tx| {
                if !disabled && !tx.key_repeat() { s.add_project.submit(&s.surfaces.client); }
            })
    } else {
        let items = rows.clone();
        text_input(&a.filter, style).key(QUERY).role("combobox").label("Find a project folder")
            .placeholder(if narrow { "Find folder or paste path…" } else { "Search folders or paste a path…" }, c.muted)
            .has_popup(HasPopup::Listbox).expanded(true).controls(LIST)
            .active_descendant(rows.get(current).map(|r| r.key.clone()).unwrap_or_default())
            .on_edit(|s: &mut State| &mut s.add_project.filter)
            .on_input_change(|s: &mut State, tx| {
                s.add_project.cursor = 0;
                tx.scroll_to_instant(LIST, 0., 0.);
            })
            .on_input_key(move |s: &mut State, ev, tx| {
                if ev.mods.alt || ev.mods.ctrl || ev.mods.cmd || ev.mods.shift || items.is_empty() { return false; }
                match ev.key {
                    Key::Up | Key::Down => {
                        let len = items.len();
                        let next = (current + if ev.key == Key::Up { len - 1 } else { 1 }) % len;
                        s.add_project.cursor = next;
                        if !matches!(items[next].action, Action::Blank) {
                            tx.scroll_into_view_in(LIST, items[next].key.clone());
                        }
                    }
                    Key::Enter => if can_manage && !tx.key_repeat() { activate(s, tx, &items[current].action); },
                    _ => return false,
                }
                true
            })
    }.color(c.text).autofocus().grow(1.).min_w(0.).h(40.).py(9.);
    let header = row().w_full().items_center().gap(6.).px(9.).py(6.)
        .child(el().key("add-project-back").size(30., 30.).center().radius(7.)
            .hover_fill(c.hover).focus_fill(c.hover).cursor(Cursor::Pointer)
            .role("button").label("Back").focusable(true).press_on_return()
            .on_press_tx(back).child(glyph(&icons::CHEVRON_LEFT, 15., c.secondary)))
        .child(input)
        .child(el().key("add-project-close").size(30., 30.).center().radius(7.)
            .hover_fill(c.hover).focus_fill(c.hover).cursor(Cursor::Pointer)
            .role("button").label("Close").focusable(true).press_on_return()
            .on_press_tx(close).child(glyph(&icons::CLEAR, 12., c.secondary)));
    let mut card = col().key("add-project").w_full().min_h(0.).shrink()
        .child(header).child(el().w_full().h(1.).fill(c.edge));

    if !a.naming && matches!(a.local, Local::Available(_)) {
        let connected = if a.place == Place::Connected { place_name(a, Place::Connected) } else { "Connected host".into() };
        card = card.child(segment_track("add-project-places", c).mt(6.).label("Add a folder from")
            .child(segment("add-project-place-connected".into(), &connected, a.place == Place::Connected, busy, c,
                |s: &mut State| { let client = s.surfaces.client.clone(); s.add_project.choose(&client, Place::Connected) }))
            .child(segment("add-project-place-local".into(), "This computer", a.place == Place::ThisComputer, busy, c,
                |s: &mut State| { let client = s.surfaces.client.clone(); s.add_project.choose(&client, Place::ThisComputer) })));
    }
    let machine = place_name(a, a.place);
    let location = if a.blank { "Blank project".into() } else if busy && !a.naming {
        "Loading folders…".into()
    } else { a.path.text.clone() };
    let mut context = row().w_full().px(16.).py(9.).gap(8.).items_center()
        .child(label(&machine, META, c.secondary).max_w(132.).max_lines(1))
        .child(label(&location, META, c.muted).grow(1.).min_w(0.).max_lines(1).help(location.clone()));
    if let Local::Unavailable(reason) = &a.local {
        context = context.help(format!("Local folders unavailable. {reason}"));
    }
    card = card.child(context);
    if !can_manage {
        return card.child(label("Adding projects requires full control of this host.", META, c.secondary).wrap().padding(12.).role("alert"));
    }
    if let Some(error) = &a.error {
        card = card.child(label(error, META, c.error).wrap().padding(12.).role("alert").key("add-project-error"));
    } else if let Some(notice) = &a.notice {
        card = card.child(label(notice, META, c.secondary).wrap().padding(12.).role("status").key("add-project-notice"));
    }
    let footer = row().w_full().gap(7.).items_center().px(14.).py(7.)
        .border_sides([1., 0., 0., 0.], c.edge);
    if a.naming {
        let button = if added {
            primary_button("add-project-done", "Done", false, c, |_: &mut State| {})
                .on_press_tx(search)
        } else {
            primary_button("add-project-submit", if a.blank { "Create project" } else { "Add project" }, disabled, c,
                |s: &mut State| s.add_project.submit(&s.surfaces.client))
        };
        return card.child(footer.child(label("Project name", META, c.secondary))
            .child(el().grow(1.)).child(button.press_on_return()));
    }

    let mut list = col().key(LIST).role("listbox").label("Folders and actions")
        .w_full().max_h(296.).min_h(0.).shrink().gap(1.).px(7.).mb(6.).scroll(ScrollSpec::default());
    let mut blank = None;
    for (i, item) in rows.iter().enumerate() {
        let action = item.action.clone();
        let is_blank = matches!(action, Action::Blank);
        let leading = if matches!(action, Action::Browse(_)) {
            glyph(&crate::hugeicons::FOLDER, 16., c.secondary)
        } else { icon(&work_area_view::ICON_PLUS, 14.).color(c.text) };
        let entry = option(item.key.clone(), &item.name, current == i, narrow, c)
            .disabled(busy)
            .child(el().size(22., 22.).center().child(leading))
            .child(label(&item.name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1))
            .child(label(item.detail, META, c.secondary))
            .child(glyph(&icons::CHEVRON_RIGHT, 13., c.muted))
            .on_press_tx(move |s: &mut State, tx| activate(s, tx, &action));
        if is_blank { blank = Some(entry); } else { list = list.child(entry); }
    }
    if rows.is_empty() && !busy {
        list = list.child(label("No matching folders", NAV_ITEM, c.secondary).padding(12.).role("status"));
    }
    card = card.child(list);
    if let Some(entry) = blank {
        card = card.child(col().w_full().px(7.).py(6.).border_sides([1., 0., 0., 0.], c.edge).child(entry));
    }
    card.child(footer.child(label("Add project", META, c.secondary)).child(el().grow(1.))
        .children((!narrow).then(|| row().items_center().gap(7.)
            .child(keycap("↑ ↓", c)).child(label("Navigate", META, c.secondary))
            .child(keycap("↵", c)).child(label("Open", META, c.secondary)))))
}

#[cfg(test)]
#[path = "add_project_tests.rs"]
mod tests;
