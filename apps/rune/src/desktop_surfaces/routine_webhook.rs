use super::models::{DesktopSurface, RoutineWebhookCredentials, RoutineWebhookKind, SettingsTab};
use super::ui::{BODY, META, SETTINGS_HEADING, danger_button, secondary_button, txt, well_box};
use super::DesktopSurfacesState;
use crate::appearance::ThemeColors;
use rune::{El, Latest, col, row};

struct Selection {
    id: String,
    kind: RoutineWebhookKind,
    host: String,
    origin: String,
}

#[derive(Default)]
pub(super) struct RoutineWebhookPanel {
    selection: Option<Selection>,
    pub(super) request: Latest<Result<RoutineWebhookCredentials, ()>>,
    submitted: bool,
    result: Option<Result<RoutineWebhookCredentials, ()>>,
    copied_endpoint: bool,
    copied_key: bool,
}

impl RoutineWebhookPanel {
    pub(super) fn pending(&self) -> bool {
        self.submitted && self.result.is_none()
    }

    pub(super) fn clear(&mut self) -> bool {
        self.request.cancel();
        self.submitted = false;
        self.result = None;
        self.copied_endpoint = false;
        self.copied_key = false;
        self.selection.take().is_some()
    }
}

impl DesktopSurfacesState {
    fn routine_webhook_kind(&self, id: &str) -> Option<RoutineWebhookKind> {
        if self.active != Some(DesktopSurface::Settings) || self.settings_tab != SettingsTab::Routines
            || !self.client.scopes().can_manage_limits
        {
            return None;
        }
        let snapshot = self.routines_data.as_ref()?;
        if snapshot.owner.as_deref() != Some("tot") { return None; }
        snapshot.routines.iter().find(|item| item.id == id)?.webhook_setup
    }

    pub(super) fn begin_webhook_setup(&mut self, id: &str) -> bool {
        let Some(kind) = self.routine_webhook_kind(id) else { return false };
        if self.mutation.is_pending() { return false; }
        self.routine_webhook.clear();
        self.routine_confirm_delete_id = None;
        self.routine_webhook.selection = Some(Selection {
            id: id.to_owned(),
            kind,
            host: self.client.instance_id().to_owned(),
            origin: self.client.origin_str(),
        });
        true
    }

    pub(super) fn webhook_setup_open(&self, id: &str) -> bool {
        self.webhook_selection(id).is_some()
    }

    fn webhook_selection(&self, id: &str) -> Option<&Selection> {
        let selected = self.routine_webhook.selection.as_ref()?;
        (selected.id == id && selected.host == self.client.instance_id()
            && selected.origin == self.client.origin_str()
            && self.routine_webhook_kind(id) == Some(selected.kind)).then_some(selected)
    }

    fn confirm_webhook_setup(&mut self, id: &str) {
        let Some(kind) = self.webhook_selection(id).map(|selected| selected.kind) else { return };
        if self.routine_webhook.submitted || self.mutation.is_pending() { return; }
        self.routine_webhook.submitted = true;
        let id = id.to_owned();
        let client = self.client.clone();
        self.routine_webhook.request.request((), move |_| client.rotate_routine_webhook(&id, kind));
    }

    pub(super) fn poll_routine_webhook(&mut self) -> bool {
        if let Some(selected) = self.routine_webhook.selection.as_ref()
            && self.webhook_selection(&selected.id).is_none()
        {
            return self.routine_webhook.clear();
        }
        if let Some(result) = self.routine_webhook.request.take() {
            self.routine_webhook.result = Some(result);
            return true;
        }
        false
    }

    fn webhook_copy(&mut self, id: &str, key: bool) -> Option<String> {
        self.webhook_selection(id)?;
        let credentials = self.routine_webhook.result.as_ref()?.as_ref().ok()?;
        Some(if key {
            self.routine_webhook.copied_key = true;
            credentials.secret.clone()
        } else {
            self.routine_webhook.copied_endpoint = true;
            credentials.endpoint.clone()
        })
    }
}

pub(super) fn setup_panel<S: 'static>(
    state: &DesktopSurfacesState,
    id: &str,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    let kind = state.webhook_selection(id)?.kind;
    let label = match kind {
        RoutineWebhookKind::Webhook => "Webhook connection",
        RoutineWebhookKind::GithubPush => "GitHub push webhook",
        RoutineWebhookKind::GithubIssues => "GitHub issue webhook",
    };
    let secret_label = match kind {
        RoutineWebhookKind::Webhook => "Bearer key",
        _ => "Signing secret",
    };
    let dismiss = |label| secondary_button(
        format!("routine-webhook-close-{id}"), label, false, false, c,
        move |root: &mut S| { write(root).routine_webhook.clear(); },
    ).press_on_return();

    let mut panel = col().key(format!("routine-webhook-panel-{id}")).w_full().padding(12.).gap(9.)
        .child(txt(label, SETTINGS_HEADING, c.text).role("heading").level(3));
    let slot = &state.routine_webhook;
    panel = match &slot.result {
        Some(Ok(credentials)) => {
            let copy = |key: bool, label: &str, value: &str| {
                let id = id.to_owned();
                let suffix = if key { "key" } else { "endpoint" };
                row().w_full().flex_wrap().gap(8.).items_center()
                    .child(txt(value, META.mono(), c.text).grow(1.).min_w(160.).wrap_anywhere())
                    .child(secondary_button(
                        format!("routine-webhook-copy-{suffix}-{id}"), label, false, false, c,
                        |_: &mut S| {},
                    ).press_on_return().on_press_tx(move |root: &mut S, tx| {
                        if let Some(value) = write(root).webhook_copy(&id, key) { tx.copy(value); }
                    }))
            };
            let how = match kind {
                RoutineWebhookKind::Webhook => "Use the endpoint and Bearer key in your sender’s configuration.",
                RoutineWebhookKind::GithubPush => "In GitHub, use a reachable HTTPS endpoint, choose push events, and set the signing secret.",
                RoutineWebhookKind::GithubIssues => "In GitHub, use a reachable HTTPS endpoint, choose issue events, and set the signing secret.",
            };
            panel
                .child(txt(how, BODY, c.secondary).w_full().wrap())
                .child(copy(false, if slot.copied_endpoint { "Endpoint copied" } else { "Copy endpoint" }, &credentials.endpoint))
                .child(copy(true, if slot.copied_key { "Copied" } else if kind == RoutineWebhookKind::Webhook { "Copy key" } else { "Copy signing secret" },
                    &format!("{secret_label}  ••••••••••••")))
                .child(txt("Copy the key before closing. Tot won’t show it again.", META, c.secondary).w_full().wrap())
                .child(row().w_full().justify_end().child(dismiss("Done")))
        }
        Some(Err(())) => panel
            .child(txt("Tot couldn’t confirm key setup. A previous key may already be invalid. Check your sender before replacing it again.", BODY, c.waiting).w_full().wrap())
            .child(row().w_full().justify_end().child(dismiss("Close"))),
        None if slot.submitted => panel
            .child(txt("Generating on the host…", BODY, c.secondary).role("status"))
            .child(txt("Closing this panel does not undo the change.", META, c.secondary).w_full().wrap())
            .child(row().w_full().justify_end().child(dismiss("Close"))),
        None => {
            let id = id.to_owned();
            panel
                .child(txt("Generate a new key? If this routine already has one, it will stop working immediately. Update the sender before its next delivery.", BODY, c.secondary).w_full().wrap())
                .child(row().w_full().flex_wrap().gap(8.).justify_end()
                    .child(dismiss("Cancel"))
                    .child(danger_button(
                        format!("routine-webhook-confirm-{id}"), "Generate new key", state.mutation.is_pending(), c,
                        move |root: &mut S| write(root).confirm_webhook_setup(&id),
                    ).press_on_return()))
        }
    };
    Some(well_box(panel, c, 9.))
}
