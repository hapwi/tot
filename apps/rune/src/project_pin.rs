use crate::{
    appearance::ThemeColors,
    host::{Channel, Host},
    State, Page, icons, hugeicons,
    desktop_surfaces::{DesktopSurface, SettingsTab},
};
use rune::{
    Cursor, El, Latest, PointerPress, TextStyle, Waker, col, el, icon, row, text,
};
use std::collections::HashMap;

const MENU_LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectMenu {
    pub project_id: String,
    pub anchor: PointerPress,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PinError {
    pub project_id: String,
    pub project_name: String,
    pub desired: bool,
    pub message: String,
}

struct PendingPin {
    seq: u64,
    desired: bool,
    server_pinned: bool,
    project_name: String,
    job: Latest<(u64, Result<bool, String>)>,
}

struct ConfirmedPin {
    pinned: bool,
    /// The catalog refresh epoch active when the POST completed; any refresh
    /// started at or before this epoch may be stale and must not overwrite it.
    settle_epoch: u64,
}

#[derive(Default)]
pub struct ProjectPinState {
    pub menu: Option<ProjectMenu>,
    pub error: Option<PinError>,
    next_seq: u64,
    catalog_epoch: u64,
    pending: HashMap<String, PendingPin>,
    confirmed: HashMap<String, ConfirmedPin>,
}

/// Orders project channels with pinned projects first, preserving recency
/// from observed messages inside both pinned and unpinned groups.
pub fn sort_projects(channels: &mut [Channel], visits: &HashMap<String, u64>) {
    channels.sort_by_cached_key(|channel| (
        !channel.pinned,
        std::cmp::Reverse(channel.last_activity_at_ms.max(*visits.get(&channel.id).unwrap_or(&0))),
        channel.name.to_lowercase(),
        channel.id.clone(),
    ));
}

impl ProjectPinState {
    pub fn open_menu(&mut self, project_id: String, anchor: PointerPress) {
        self.menu = Some(ProjectMenu { project_id, anchor });
    }

    pub fn close_menu(&mut self) -> bool {
        self.menu.take().is_some()
    }

    pub fn dismiss_error(&mut self) {
        self.error = None;
    }

    pub fn is_pending(&self, project_id: &str) -> bool {
        self.pending.contains_key(project_id)
    }

    /// Marks the start of a new `GET /api/act-as` request and returns its epoch.
    pub fn on_refresh_started(&mut self) -> u64 {
        self.catalog_epoch += 1;
        self.catalog_epoch
    }

    /// Applies any in-flight or not-yet-settled pin states onto a freshly fetched
    /// catalog so stale refreshes never clobber recent pin mutations, then sorts.
    pub fn apply_catalog(
        &mut self,
        request_epoch: u64,
        channels: &mut [Channel],
        visits: &HashMap<String, u64>,
    ) {
        self.confirmed
            .retain(|_, entry| request_epoch <= entry.settle_epoch);
        for channel in channels.iter_mut() {
            if let Some(pending) = self.pending.get_mut(&channel.id) {
                pending.server_pinned = channel.pinned;
                channel.pinned = pending.desired;
            } else if let Some(confirmed) = self.confirmed.get(&channel.id) {
                channel.pinned = confirmed.pinned;
            }
        }
        if let Some(menu) = &self.menu
            && !channels.iter().any(|c| c.id == menu.project_id)
        {
            self.menu = None;
        }
        sort_projects(channels, visits);
    }

    /// Starts an optimistic pin/unpin write through `Host`'s validated transport.
    /// Read-only connections (`!can_chat`) never send a write or mutate state.
    #[allow(clippy::too_many_arguments)]
    pub fn set_pin(
        &mut self,
        host: &Host,
        can_chat: bool,
        channels: &mut [Channel],
        visits: &HashMap<String, u64>,
        project_id: &str,
        desired: bool,
        wake: Option<&Waker>,
    ) -> bool {
        self.menu = None;
        if !can_chat {
            return false;
        }
        let Some(channel) = channels.iter_mut().find(|c| c.id == project_id) else {
            return false;
        };
        let server_pinned = self
            .pending
            .get(project_id)
            .map(|p| p.server_pinned)
            .unwrap_or(channel.pinned);
        let project_name = channel.name.clone();

        channel.pinned = desired;
        self.confirmed.remove(project_id);
        if self
            .error
            .as_ref()
            .is_some_and(|err| err.project_id == project_id)
        {
            self.error = None;
        }
        sort_projects(channels, visits);

        self.next_seq += 1;
        let seq = self.next_seq;
        let job = Latest::default();
        if let Some(w) = wake {
            job.set_waker(w.clone());
        }
        let host = host.clone();
        let id = project_id.to_owned();
        job.request((), move |_| (seq, host.set_project_pinned(&id, desired)));
        self.pending.insert(
            project_id.to_owned(),
            PendingPin {
                seq,
                desired,
                server_pinned,
                project_name,
                job,
            },
        );
        true
    }

    /// Retries the last failed pin/unpin action.
    pub fn retry(
        &mut self,
        host: &Host,
        can_chat: bool,
        channels: &mut [Channel],
        visits: &HashMap<String, u64>,
        wake: Option<&Waker>,
    ) -> bool {
        let Some(err) = self.error.clone() else {
            return false;
        };
        self.set_pin(
            host,
            can_chat,
            channels,
            visits,
            &err.project_id,
            err.desired,
            wake,
        )
    }

    /// Polls in-flight pin writes. Returns `(state_changed, needs_catalog_refresh)`.
    pub fn poll(
        &mut self,
        channels: &mut [Channel],
        visits: &HashMap<String, u64>,
    ) -> (bool, bool) {
        let finished: Vec<(String, u64, Result<bool, String>)> = self
            .pending
            .iter()
            .filter_map(|(id, entry)| {
                entry
                    .job
                    .take()
                    .map(|(seq, result)| (id.clone(), seq, result))
            })
            .collect();
        if finished.is_empty() {
            return (false, false);
        }
        let mut changed = false;
        let mut needs_refresh = false;
        for (id, seq, result) in finished {
            let matches = self.pending.get(&id).is_some_and(|entry| entry.seq == seq);
            if !matches {
                continue;
            }
            let Some(entry) = self.pending.remove(&id) else {
                continue;
            };
            changed = true;
            match result {
                Ok(confirmed) => {
                    self.confirmed.insert(
                        id.clone(),
                        ConfirmedPin {
                            pinned: confirmed,
                            settle_epoch: self.catalog_epoch,
                        },
                    );
                    if let Some(channel) = channels.iter_mut().find(|c| c.id == id) {
                        channel.pinned = confirmed;
                    }
                    if self
                        .error
                        .as_ref()
                        .is_some_and(|err| err.project_id == id)
                    {
                        self.error = None;
                    }
                    needs_refresh = true;
                }
                Err(message) => {
                    if let Some(channel) = channels.iter_mut().find(|c| c.id == id) {
                        channel.pinned = entry.server_pinned;
                    }
                    self.error = Some(PinError {
                        project_id: id,
                        project_name: entry.project_name,
                        desired: entry.desired,
                        message,
                    });
                }
            }
        }
        if changed {
            sort_projects(channels, visits);
        }
        (changed, needs_refresh)
    }
}

/// Quiet inline error bar in the Projects section when a pin write fails, with Retry and Dismiss.
pub fn error_banner<S: 'static>(
    err: &PinError,
    c: &ThemeColors,
    narrow: bool,
    on_retry: impl Fn(&mut S) + 'static,
    on_dismiss: impl Fn(&mut S) + 'static,
) -> El {
    let verb = if err.desired { "pin" } else { "unpin" };
    let summary = format!("Couldn’t {verb} {}. {}", err.project_name, err.message);
    let btn_h = if narrow { 36. } else { 24. };
    col()
        .key("pin-error-banner")
        .w_full()
        .mt(6.)
        .px(10.)
        .py(8.)
        .gap(6.)
        .radius(8.)
        .continuous_corners()
        .fill(c.well)
        .border_gradient(1., c.edge, c.edge_soft)
        .child(text(summary).font(META).color(c.waiting).w_full().wrap())
        .child(
            row()
                .w_full()
                .gap(6.)
                .items_center()
                .child(
                    row()
                        .key("retry-pin")
                        .h(btn_h)
                        .px(8.)
                        .items_center()
                        .radius(6.)
                        .continuous_corners()
                        .hover_fill(c.hover)
                        .cursor(Cursor::Pointer)
                        .role("button")
                        .label("Retry pin change")
                        .focusable(true)
                        .on_press(on_retry)
                        .child(text("Retry".to_owned()).font(MENU_LABEL).color(c.action)),
                )
                .child(
                    row()
                        .key("dismiss-pin-error")
                        .h(btn_h)
                        .px(8.)
                        .items_center()
                        .radius(6.)
                        .continuous_corners()
                        .hover_fill(c.hover)
                        .cursor(Cursor::Pointer)
                        .role("button")
                        .label("Dismiss pin error")
                        .focusable(true)
                        .on_press(on_dismiss)
                        .child(text("Dismiss".to_owned()).font(META).color(c.muted)),
                ),
        )
}

/// Floating context menu anchored at the secondary press / long-press / keyboard menu point.
pub fn context_menu_overlay(
    state: &State,
    menu: &ProjectMenu,
    project: &Channel,
    c: &ThemeColors,
    window_size: (f32, f32),
    narrow: bool,
) -> El {
    let menu_w = if narrow { 218. } else { 198. };
    let item_h = if narrow { 44. } else { 32. };
    let registered = project.project_id.is_some();
    let can_remove = registered && state.can_chat && state.surfaces.scopes().can_manage_limits;
    let count = 3 + usize::from(registered) + usize::from(can_remove);
    let menu_h = (item_h + 2.) * count as f32
        + 10.
        + if can_remove { 9. } else { 0. }
        + if state.can_chat { 0. } else { 22. };
    let x = menu
        .anchor
        .x
        .clamp(8., (window_size.0 - menu_w - 8.).max(8.));
    let y = menu
        .anchor
        .y
        .clamp(8., (window_size.1 - menu_h - 8.).max(8.));

    let item = |key: &'static str,
                label: &'static str,
                glyph: &'static rune::Icon,
                disabled: bool,
                danger: bool| {
        let color = if disabled {
            c.muted.alpha(0.6)
        } else if danger {
            c.error
        } else {
            c.text
        };
        let button = row()
            .key(key)
            .w_full()
            .h(item_h)
            .px(10.)
            .gap(9.)
            .items_center()
            .radius(5.)
            .continuous_corners()
            .role("menuitem")
            .label(label)
            .focus_ring(0., 0., c.hover)
            .focus_fill(c.hover)
            .focusable(!disabled)
            .press_on_return()
            .disabled(disabled)
            .child(icon(glyph, 14.).color(if disabled || danger {
                color
            } else {
                c.secondary
            }))
            .child(text(label.to_owned()).font(MENU_LABEL).color(color));
        if disabled {
            button
        } else {
            button.hover_fill(c.hover).cursor(Cursor::Pointer)
        }
    };
    let pin_label = if project.pinned {
        "Unpin project"
    } else {
        "Pin project"
    };
    let pending = state.pins.is_pending(&project.id);
    let next_pinned = !project.pinned;
    let bot_id = project.id.clone();
    let chat_id = project.id.clone();
    let name = project.name.clone();
    let mut card = col()
        .key("project-context-menu")
        .absolute(x, y)
        .w(menu_w)
        .padding(4.)
        .gap(2.)
        .radius(8.)
        .continuous_corners()
        .fill(c.well)
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(2., 6., c.shadow)
        .role("menu")
        .label(format!("{} actions", project.name))
        .child(
            item(
                "project-menu-pin",
                pin_label,
                &icons::PIN,
                !state.can_chat || pending,
                false,
            )
            .on_press(move |s: &mut State| {
                s.set_project_pinned(&bot_id, next_pinned);
            }),
        )
        .child(
            item(
                "project-menu-chat",
                "Open project chat",
                &hugeicons::MESSAGE_SQUARE_TEXT,
                false,
                false,
            )
            .on_press(move |s: &mut State| {
                s.pins.close_menu();
                s.open(Page::Project(chat_id.clone()));
            }),
        )
        .child(
            item(
                "project-menu-copy",
                "Copy project name",
                &hugeicons::COPY,
                false,
                false,
            )
            .on_press_tx(move |s: &mut State, tx| {
                tx.copy(name.clone());
                s.pins.close_menu();
            }),
        );
    if let Some(id) = &project.project_id {
        let busy = state.surfaces.mutation.is_pending();
        let settings_id = id.clone();
        card = card.child(
            item(
                "project-menu-settings",
                "Project settings",
                &icons::SETTINGS,
                busy,
                false,
            )
            .on_press(move |s: &mut State| {
                s.open_surface(DesktopSurface::Settings);
                s.surfaces.select_settings_tab(SettingsTab::Projects);
                s.surfaces.open_project_details(settings_id.clone());
            }),
        );
        if can_remove {
            let remove_id = id.clone();
            card = card
                .child(el().w_full().h(1.).my(3.).fill(c.edge_soft))
                .child(
                    item(
                        "project-menu-remove",
                        "Remove project…",
                        &hugeicons::DELETE,
                        busy || pending,
                        true,
                    )
                    .on_press(move |s: &mut State| {
                        s.open_surface(DesktopSurface::Settings);
                        s.surfaces.request_project_removal(remove_id.clone());
                    }),
                );
        }
    }
    if !state.can_chat {
        card = card.child(
            text("Read-only connection".to_owned())
                .font(META)
                .color(c.muted)
                .px(10.)
                .pb(4.),
        );
    }
    el().key("project-menu-layer")
        .pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .child(
            el().key("project-menu-backdrop")
                .pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .on_background_press(|s: &mut State| {
                    s.pins.close_menu();
                })
                .on_secondary_press(|s: &mut State, _, _| {
                    s.pins.close_menu();
                }),
        )
        .child(card)
}
