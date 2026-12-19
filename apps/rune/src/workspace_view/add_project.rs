//! The project palette's Add project view. It registers a folder through one explicitly chosen Tot
//! host's own browse and add APIs (Settings › Projects uses the same endpoints): the host this
//! window is connected to, or, when the window is paired with another computer, the Tot host
//! installed on this computer. Every path it submits came from that same host's own folder
//! listing, so a folder on one machine is never submitted to another. Adding on this computer
//! never switches the window's connection.

use super::*;
use crate::desktop_surfaces::{
    DesktopClient,
    ui::{input_field, primary_button, secondary_button, segment, segment_track},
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
                self.filter = TextEdit::new("");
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
pub(super) fn button(s: &State, c: &Colors, narrow: bool) -> El {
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
        .child(icon(&work_area_view::ICON_PLUS, 12.).color(if open { c.text } else if narrow { c.muted } else { c.secondary }))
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

pub(super) fn pane(s: &State, c: &Colors, narrow: bool) -> El {
    let a = &s.add_project;
    let busy = a.busy();
    let can_manage = match a.place {
        Place::Connected => s.surfaces.client.scopes().can_manage_limits,
        Place::ThisComputer => true,
    };

    let header = row().w_full().items_center().gap(8.)
        .child(el().key("add-project-back").size(34., 34.).center().radius(7.)
            .hover_fill(c.hover).focus_fill(c.hover).cursor(Cursor::Pointer)
            .role("button").label("Back to project search").focusable(true).press_on_return()
            .on_press_tx(super::project_palette::search)
            .child(glyph(&icons::CHEVRON_LEFT, 15., c.secondary)))
        .child(label("Add project", TITLE, c.text).grow(1.))
        .child(el().key("add-project-close").size(34., 34.).center().radius(7.)
            .hover_fill(c.hover).focus_fill(c.hover).cursor(Cursor::Pointer)
            .role("button").label("Close").focusable(true).press_on_return()
            .on_press_tx(super::project_palette::close)
            .child(glyph(&icons::CLEAR, 12., c.secondary)));
    let mut card = col().key("add-project").w_full().min_h(0.).shrink()
        .padding(12.).gap(8.).child(header);

    match &a.local {
        Local::Available(_) => {
            let connected = if a.place == Place::Connected { place_name(a, Place::Connected) } else { "Connected host".into() };
            card = card.child(segment_track("add-project-places", c).label("Add a folder from")
                .child(segment("add-project-place-connected".into(), &connected, a.place == Place::Connected, busy, c,
                    |s: &mut State| { let client = s.surfaces.client.clone(); s.add_project.choose(&client, Place::Connected) }))
                .child(segment("add-project-place-local".into(), "This computer", a.place == Place::ThisComputer, busy, c,
                    |s: &mut State| { let client = s.surfaces.client.clone(); s.add_project.choose(&client, Place::ThisComputer) })));
        }
        Local::Unavailable(_) | Local::Same => {
            let folders = label(&format!("Folders on {}", place_name(a, Place::Connected)), META, c.secondary).px(6.);
            card = card.child(if let Local::Unavailable(reason) = &a.local {
                folders.help(format!("Local folders unavailable. {reason}"))
            } else { folders });
        }
    }

    if !can_manage {
        card = card.child(label("Adding projects needs full control of this Tot host. Pair again with full control, or add it on the host.",
            META, c.secondary).wrap().px(6.).role("alert"));
    }

    card = card.child(segment_track("add-project-mode", c).label("Project kind")
        .child(segment("add-project-folder-mode".into(), "Existing folder", !a.blank, busy, c,
            |s: &mut State| { s.add_project.blank = false; s.add_project.notice = None; s.add_project.error = None; }))
        .child(segment("add-project-blank-mode".into(), "Blank project", a.blank, busy, c,
            |s: &mut State| {
                s.add_project.blank = true; s.add_project.notice = None; s.add_project.error = None;
                s.add_project.request_id = uuid::Uuid::new_v4().to_string();
            })));

    if a.blank {
        card = card.child(label("A project chat, shared context, and its own space for work. No repository required.",
            META, c.secondary).wrap().px(6.));
    } else {

    let go = |s: &mut State| {
        if s.add_project.busy() { return; }
        let client = s.surfaces.client.clone();
        let path = s.add_project.path.text.trim().to_owned();
        s.add_project.browse(&client, path);
    };
    card = card.child(row().w_full().gap(6.).items_center()
        .child(text_input(&a.path, NAV_ITEM).key("add-project-path").role("textbox")
            .label("Folder location").color(c.text).placeholder("Folder path", c.muted)
            .autofocus().grow(1.).min_w(0.).h(36.).px(10.).py(8.)
            .radius(8.).fill(c.well).border(1., c.edge)
            .on_edit(|s: &mut State| &mut s.add_project.path)
            .on_submit(move |s: &mut State, _: &mut Tx| {
                if can_manage { go(s); }
            }))
        .child(secondary_button("add-project-go".into(), "Go", false, busy || !can_manage, c, go)));

    let mut folders = col().key("add-project-folders").w_full().max_h(220.).min_h(0.).shrink().gap(1.)
        .scroll(ScrollSpec { stick_bottom: false });
    match &a.listing {
        Some((place, dir)) if *place == a.place => {
            card = card.child(input_field("add-project-filter", &a.filter, "Filter folders", "Find a folder here…", c,
                |s: &mut State| &mut s.add_project.filter));
            let row_for = |key: String, name: &str, detail: &str, path: String| {
                row().key(key).w_full().min_h(if narrow { 40. } else { 32. }).px(8.).gap(8.).items_center().radius(6.)
                    .hover_fill(c.hover).focus_fill(c.hover).cursor(Cursor::Pointer)
                    .role("button").label(name.to_owned()).focusable(true).press_on_return().disabled(busy || !can_manage)
                    .child(label(name, NAV_ITEM, c.text).grow(1.).min_w(0.).max_lines(1))
                    .child(label(detail, META, c.muted))
                    .on_press(move |s: &mut State| {
                        let client = s.surfaces.client.clone();
                        s.add_project.browse(&client, path.clone());
                    })
            };
            if let Some(parent) = &dir.parent {
                folders = folders.child(row_for("add-project-parent".into(), "Parent folder", "↑", parent.clone()));
            }
            let filter = a.filter.text.trim().to_lowercase();
            let mut shown = 0;
            for folder in dir.folders.iter().filter(|f| f.name.to_lowercase().contains(&filter)) {
                shown += 1;
                folders = folders.child(row_for(format!("add-project-folder/{}", folder.path), &folder.name,
                    if folder.repository { "Git ›" } else { "›" }, folder.path.clone()));
            }
            if shown == 0 {
                folders = folders.child(label(if filter.is_empty() { "No folders here." } else { "No folders match." }, META, c.muted)
                    .padding(8.).key("add-project-no-folders"));
            }
            card = card.child(well(folders, c, 8.).padding(3.).min_h(0.).shrink());
        }
        _ if a.error.is_none() => {
            card = card.child(label("Loading folders…", META, c.secondary).padding(8.).role("status"));
        }
        _ => {}
    }

    }
    card = card.child(input_field("add-project-title", &a.title, "Project name",
        if a.blank { "Name your project" } else { "Use the folder name" }, c,
        |s: &mut State| &mut s.add_project.title));
    if let Some(error) = &a.error {
        card = card.child(label(error, META, c.error).wrap().px(6.).role("alert").key("add-project-error"));
    } else if let Some(notice) = &a.notice {
        card = card.child(label(notice, META, c.secondary).wrap().px(6.).role("status").key("add-project-notice"));
    }
    let disabled = busy || !can_manage || if a.blank { a.title.text.trim().is_empty() } else { a.selected().is_none() };
    let added = !busy && a.notice.is_some();
    let footer = row().w_full().gap(8.).justify_end();
    card.child(if added {
        footer.child(primary_button("add-project-done", "Done", false, c, |_: &mut State| {})
            .press_on_return().on_press_tx(super::project_palette::search))
    } else {
        footer
            .child(secondary_button("add-project-cancel".into(), "Cancel", false, false, c, |_: &mut State| {})
                .press_on_return().on_press_tx(super::project_palette::search))
            .child(primary_button("add-project-submit", if a.blank { "Create project" } else { "Add project" }, disabled, c, |s: &mut State| {
                let client = s.surfaces.client.clone();
                s.add_project.submit(&client);
            }).press_on_return())
    })
}

#[cfg(test)]
#[path = "add_project_tests.rs"]
mod tests;
