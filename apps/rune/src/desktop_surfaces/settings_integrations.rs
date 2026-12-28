//! Integrations settings pages: Providers, Apps & connections, and Browser.

use super::DesktopSurfacesState;
use super::client::AccessScopes;
use super::models::{
    AppsSubTab, ProviderRow, ProvidersSnapshot, provider_driver_label,
    valid_https_url,
};
use super::ui::{
    SETTINGS_BODY as BODY, SETTINGS_LABEL as LABEL, SETTINGS_NOTE as META, SETTINGS_NOTE_ON as META_ON, ROW_Y, SETTINGS_HEADING, state_pill, banner, list_row, confirm_bar, empty_list,
    external_url_button, input_field, preference_row, primary_button, secondary_button, section_heading, segment,
    segment_track, settings_list, settings_section, toggle_pill, txt,
};
use crate::appearance::ThemeColors;
use crate::browser::Capability;
use rune::{El, col, el, row};

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProviderRoleBadge {
    LeadModel,
    ActiveWorker,
    ActiveInChat,
}

fn is_lead_model_provider(s: &DesktopSurfacesState, instance_id: &str) -> bool {
    s.lead_model_data.as_ref().is_some_and(|lm| {
        !lm.is_coordinator_managed()
            && lm
                .selection
                .as_ref()
                .is_some_and(|sel| sel.provider_id == instance_id)
    })
}

fn provider_role_badge(
    s: &DesktopSurfacesState,
    provider: &ProviderRow,
) -> Option<ProviderRoleBadge> {
    if is_lead_model_provider(s, &provider.instance_id) {
        return Some(ProviderRoleBadge::LeadModel);
    }
    if provider.in_use {
        return Some(if s.lead_model_data.is_some() {
            ProviderRoleBadge::ActiveWorker
        } else {
            ProviderRoleBadge::ActiveInChat
        });
    }
    None
}

/// Enabled providers first (installed ahead of missing installs), then disabled providers.
/// Matches `providerGroups` in `src/shared/provider-maintenance.ts`.
fn split_provider_groups(providers: &[ProviderRow]) -> (Vec<&ProviderRow>, Vec<&ProviderRow>) {
    let mut enabled = Vec::new();
    let mut enabled_missing = Vec::new();
    let mut disabled = Vec::new();
    for provider in providers {
        if provider.enabled {
            if provider.installed {
                enabled.push(provider);
            } else {
                enabled_missing.push(provider);
            }
        } else {
            disabled.push(provider);
        }
    }
    enabled.extend(enabled_missing);
    (enabled, disabled)
}

fn format_version(ver: &str) -> String {
    let version = ver.trim();
    if let Some(build) = version.strip_prefix("agy_acp_server_") {
        let mut parts = build.splitn(3, '_');
        if let (Some(date), Some(build_number), candidate) = (parts.next(), parts.next(), parts.next())
            && date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit())
            && !build_number.is_empty() && build_number.bytes().all(|b| b.is_ascii_digit())
        {
            let date = format!("{}-{}-{}", &date[..4], &date[4..6], &date[6..]);
            return candidate.filter(|name| !name.is_empty()).map_or(date.clone(), |name| format!("{date} {name}"));
        }
    }
    if version.as_bytes().first().is_some_and(u8::is_ascii_digit) {
        format!("v{version}")
    } else {
        version.to_owned()
    }
}

fn provider_name(provider: &ProviderRow) -> &str {
    let name = provider.name.trim();
    if name.is_empty() { &provider.instance_id } else { name }
}

fn repeated_provider_name(provider: &ProviderRow, s: &DesktopSurfacesState) -> bool {
    s.providers_data.as_ref().is_some_and(|data| {
        data.providers.iter().any(|other| other.instance_id != provider.instance_id
            && provider_name(other).eq_ignore_ascii_case(provider_name(provider)))
    })
}

pub fn settings_providers_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let scopes = s.client.scopes();
    let loading = s.providers_load.is_pending() || s.lead_model_load.is_pending();
    let mutating = s.mutation.is_pending();

    // 1. Lead model section (main conversation model + backing provider)
    body = body.child(lead_model_section(s, write, c, mutating));

    let heading = |note: Option<&str>| section_heading("Accounts", note, Some(row().gap(6.).items_center()
        .child(super::ui::refresh_button("providers-refresh", "Refresh providers", loading || mutating, c,
            move |root: &mut S| {
                let st = write(root);
                st.request_providers_load();
                st.request_lead_model_load();
            }))
        .child(secondary_button(
            "providers-check".into(),
            if loading { "Checking…" } else { "Check for updates" },
            false,
            !scopes.can_write_settings || loading || mutating,
            c,
            move |root: &mut S| write(root).trigger_check_providers(),
        ).min_w(128.))), c);

    let Some(snapshot) = &s.providers_data else {
        return body.child(col().w_full().gap(8.).child(heading(None)).child(if loading || mutating {
            empty_list("Loading providers…", "Reading provider status from the host.", c)
        } else {
            banner("Provider details haven’t loaded. Refresh to try again.", false, c)
        }));
    };
    if !snapshot.available {
        return body.child(col().w_full().gap(8.).child(heading(None)).child(banner(
            snapshot.reason.as_deref().unwrap_or("Provider catalog is currently unavailable on this host."), true, c,
        )));
    }
    if let Some(err) = &snapshot.refresh_error {
        body = body.child(banner(err, true, c));
    }

    let (enabled_providers, disabled_providers) = split_provider_groups(&snapshot.providers);
    let updates = snapshot.providers.iter().filter(|p| p.can_trigger_update()).count();
    let mut summary = enabled_health_summary(&enabled_providers).unwrap_or_default();
    if updates > 0 {
        let noun = if updates == 1 { "update" } else { "updates" };
        summary.push_str(&format!("{}{updates} {noun} ready", if summary.is_empty() { "" } else { " · " }));
    }

    let list = if enabled_providers.is_empty() {
        empty_list("No providers are on", if disabled_providers.is_empty() {
            "No providers configured on this host yet."
        } else {
            "Turn on a provider below to make it available to Tot."
        }, c).key("providers-enabled-empty")
    } else {
        settings_list(enabled_providers.iter()
            .map(|provider| enabled_provider_row(s, provider, scopes, mutating, write, c)), c)
            .key("providers-enabled-list")
    };
    body = body.child(col().key("providers-enabled-section").w_full().gap(4.)
        .child(heading((!summary.is_empty()).then_some(summary.as_str()))).child(list));

    if !disabled_providers.is_empty() {
        body = body.child(settings_section("Off", Some("These stay configured but can’t start new threads."), None,
            settings_list(disabled_providers.iter()
                .map(|provider| disabled_provider_row(s, provider, scopes, mutating, write, c)), c)
                .key("providers-disabled-list"), c).key("providers-disabled-section"));
    }

    let update_checks = snapshot.update_checks;
    let checks = list_row(preference_row(
        "Check for updates automatically",
        "Looks for newer provider versions. Nothing installs until you choose Update.",
        toggle_pill(
            "providers-update-checks-toggle", "Check for provider updates", update_checks,
            !scopes.can_write_settings || mutating, c,
            move |root: &mut S| write(root).toggle_provider_update_checks(!update_checks),
        ),
        false, c,
    )).key("providers-summary");
    let add = (scopes.can_host_control && !snapshot.drivers.is_empty())
        .then(|| provider_add_row(s, snapshot, scopes, mutating, write, c));
    body.child(settings_section("Setup", None, None,
        settings_list(add.into_iter().chain([checks]), c).key("providers-footer-card"), c))
}

fn divider(c: &ThemeColors) -> El {
    el().w_full().h(1.).fill(c.edge_soft)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProviderHealth {
    Ready,
    Available,
    Checking,
    Updating,
    UpdateQueued,
    Missing,
    SignIn,
    Unavailable,
    Attention,
    DeferredSignIn,
    Unverified,
}

impl ProviderHealth {
    fn for_row(provider: &ProviderRow) -> Self {
        if let Some(update) = &provider.update {
            match update.status.as_str() {
                "queued" => return Self::UpdateQueued,
                "running" => return Self::Updating,
                _ => {}
            }
        }
        let probing = matches!(provider.status.as_str(), "checking" | "pending")
            || (provider.status == "warning"
                && provider.auth == "unknown"
                && provider.message.as_deref().is_some_and(|msg| {
                    msg.trim_start().get(..9).is_some_and(|prefix| prefix.eq_ignore_ascii_case("checking "))
                }));
        if probing { return Self::Checking; }
        if !provider.installed { return Self::Missing; }
        if provider.auth == "unauthenticated" { return Self::SignIn; }
        if provider.status == "error" { return Self::Unavailable; }
        if provider.status == "warning" {
            if provider.auth == "unknown" && provider.driver.eq_ignore_ascii_case("antigravity")
                && matches!(provider.auth_type.as_deref(), None | Some("oauth-personal" | "oauth-business"))
            {
                return Self::DeferredSignIn;
            }
            return Self::Attention;
        }
        if provider.status == "ready" && provider.auth == "authenticated" { return Self::Ready; }
        if provider.status == "ready" {
            return if provider.auth == "unknown" { Self::Unverified } else { Self::Available };
        }
        if provider.auth == "authenticated" { return Self::Available; }
        Self::Unverified
    }

    fn label(self) -> &'static str {
        match self {
            Self::Ready => "Ready",
            Self::Available => "Available",
            Self::Checking => "Checking status",
            Self::Updating => "Updating",
            Self::UpdateQueued => "Update queued",
            Self::Missing => "Not installed",
            Self::SignIn => "Sign in needed",
            Self::Unavailable => "Unavailable",
            Self::Attention => "Needs attention",
            Self::DeferredSignIn => "Sign-in not checked",
            Self::Unverified => "Sign-in not verified",
        }
    }

    fn tone(self, c: &ThemeColors) -> rune::Color {
        match self {
            Self::Ready | Self::Available => c.working,
            Self::Updating | Self::UpdateQueued => c.action,
            Self::SignIn | Self::Missing | Self::Attention => c.waiting,
            Self::Unavailable => c.error,
            Self::Checking | Self::DeferredSignIn | Self::Unverified => c.muted,
        }
    }
}

fn enabled_health_summary(providers: &[&ProviderRow]) -> Option<String> {
    let mut available = 0;
    let mut attention = 0;
    let mut checking = 0;
    let mut updating = 0;
    let mut unverified = 0;
    for provider in providers {
        match ProviderHealth::for_row(provider) {
            ProviderHealth::Ready | ProviderHealth::Available => available += 1,
            ProviderHealth::Missing | ProviderHealth::Unavailable | ProviderHealth::Attention | ProviderHealth::SignIn => attention += 1,
            ProviderHealth::Checking => checking += 1,
            ProviderHealth::Updating | ProviderHealth::UpdateQueued => updating += 1,
            ProviderHealth::DeferredSignIn | ProviderHealth::Unverified => unverified += 1,
        }
    }
    let counts = [(available, "available"), (attention, "need attention"), (checking, "checking"),
        (updating, "updating"), (unverified, "with unverified sign-in")];
    (!providers.is_empty()).then(|| counts.into_iter().filter(|(count, _)| *count > 0)
        .map(|(count, label)| if count == 1 && label == "need attention" { "1 needs attention".to_owned() }
            else { format!("{count} {label}") }).collect::<Vec<_>>().join(" · "))
}

fn provider_card_identity(
    provider: &ProviderRow,
    repeated: bool,
    role: Option<ProviderRoleBadge>,
    c: &ThemeColors,
) -> El {
    let name = provider_name(provider);
    let driver = provider_driver_label(&provider.driver);
    let description = format!("{name} · Instance: {}", provider.instance_id);
    let mut title = row().gap(8.).min_w(0.).w_full().items_center()
        .child(txt(name, super::ui::SETTINGS_LABEL_STRONG, c.text).shrink().min_w(0.).truncate().help(description));
    let mut metadata = row().gap(6.).min_w(0.).w_full().flex_wrap().items_center();
    let mut visible_meta = false;
    if !driver.is_empty() && !name.eq_ignore_ascii_case(&driver) && !name.eq_ignore_ascii_case(&provider.driver) {
        metadata = metadata.child(txt(&driver, META, c.secondary).shrink().min_w(0.).truncate());
        visible_meta = true;
    }
    if repeated && name != provider.instance_id {
        metadata = metadata.child(txt(&provider.instance_id, META.mono(), c.secondary)
            .key(format!("provider-instance-{}", provider.instance_id))
            .shrink().min_w(0.).truncate().help(&provider.instance_id));
        visible_meta = true;
    }
    if let Some(ver) = provider.version.as_deref().filter(|ver| !ver.trim().is_empty()) {
        title = title.child(txt(&format_version(ver), META.mono(), c.secondary)
            .key(format!("provider-version-{}", provider.instance_id))
            .shrink().min_w(0.).truncate().help(ver));
    }
    title = title.children(role.map(|badge| render_role_badge(badge, &provider.instance_id, c)));
    col().w_full().min_w(0.).gap(2.).child(title).children(visible_meta.then_some(metadata))
}

fn provider_status_line(provider: &ProviderRow, health: Option<ProviderHealth>, c: &ThemeColors) -> El {
    let (label, tone) = health.map_or(("Disabled", c.muted), |state| (state.label(), state.tone(c)));
    let mut line = row().w_full().min_w(0.).gap(6.).items_center()
        .child(el().size(6., 6.).radius(3.).fill(tone).a11y_hidden())
        .child(txt(label, META_ON, c.text).shrink().min_w(0.).truncate()
            .key(format!("provider-status-{}", provider.instance_id)).role("status"));
    let secondary = if health.is_none() && !provider.installed {
        Some("Not installed")
    } else if health.is_some_and(|s| matches!(s, ProviderHealth::Ready | ProviderHealth::Available | ProviderHealth::Attention | ProviderHealth::Unavailable))
        && provider.auth == "authenticated" {
        provider.auth_label.as_deref().filter(|text| !text.trim().is_empty())
    } else {
        None
    };
    if let Some(detail) = secondary {
        line = line.child(txt("·", META, c.secondary))
            .child(txt(detail, META, c.secondary).shrink().min_w(0.).truncate().help(detail));
    }
    line
}

fn render_role_badge(
    role: ProviderRoleBadge,
    instance_id: &str,
    c: &ThemeColors,
) -> El {
    let (label, bg, fg) = match role {
        ProviderRoleBadge::LeadModel => ("Main conversation", c.pill, c.text),
        ProviderRoleBadge::ActiveWorker => ("Active worker", c.working_bg, c.working),
        ProviderRoleBadge::ActiveInChat => ("In chat", c.pill, c.secondary),
    };
    state_pill(label, bg, fg).key(format!("provider-role-{instance_id}"))
}

fn provider_brand_tile(
    provider: &ProviderRow,
    display_name: &str,
    enabled: bool,
    c: &ThemeColors,
) -> El {
    let mark = super::ui::provider_brand_mark(&provider.driver, 21., c).unwrap_or_else(|| {
        let initial = display_name
            .chars()
            .find(|ch| ch.is_alphanumeric())
            .map_or("?".to_owned(), |ch| ch.to_uppercase().collect());
        txt(&initial, LABEL, if enabled { c.secondary } else { c.muted })
    });
    super::ui::row_tile(if enabled { mark } else { mark.opacity(0.5) }, c)
}

fn enabled_provider_row<S: 'static>(
    s: &DesktopSurfacesState,
    provider: &ProviderRow,
    scopes: AccessScopes,
    busy: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let pid = provider.instance_id.clone();
    let enabled = provider.enabled;
    let editing = s.provider_editing_id.as_deref() == Some(pid.as_str());
    let review = s.provider_update_review.as_ref().filter(|review| review.instance_id == pid);
    let confirming_remove = s.provider_confirm_remove_id.as_deref() == Some(pid.as_str());
    let display_name = provider_name(provider);
    let role = provider_role_badge(s, provider);
    let health = ProviderHealth::for_row(provider);
    let identity = provider_card_identity(provider, repeated_provider_name(provider, s), role, c);
    let status_line = provider_status_line(provider, Some(health), c);

    let mut controls = row().gap(6.).items_center().justify_end();
    if enabled && s.can_pin_provider(&provider.instance_id, &provider.driver) {
        let account_id = provider.instance_id.clone();
        let pinned = s.usage_pinned.contains(&account_id);
        let label = if pinned { format!("Unpin {display_name} usage from the top bar") } else { format!("Pin {display_name} usage to the top bar") };
        controls = controls.child(super::ui::icon_button(
            format!("provider-pin-{}", provider.instance_id), &crate::hugeicons::PIN, &label,
            super::ui::IconState { on: pinned, danger: false, disabled: false }, c,
            move |root: &mut S| write(root).toggle_usage_pin(&account_id),
        ));
    }
    if provider.installed {
        let pid_apps = pid.clone();
        controls = controls.child(super::ui::icon_button(
            format!("provider-open-apps-{}", provider.instance_id), &crate::icons::GRID,
            &format!("Extensions for {display_name}"), super::ui::IconState { on: false, danger: false, disabled: false }, c,
            move |root: &mut S| write(root).open_apps_for_provider(pid_apps.clone()),
        ));
    }
    controls = controls.child(provider_configure_button(
        provider, display_name, editing, busy, scopes, write, c,
    ));
    let pid_toggle = pid.clone();
    let locked_on = enabled && provider.in_use;
    controls = controls.child(toggle_pill(
        format!("provider-enable-{}", provider.instance_id),
        &if locked_on { format!("{display_name} is in use, so it stays on") } else { format!("Enable {display_name}") },
        enabled,
        !scopes.can_write_settings || busy || locked_on,
        c,
        move |root: &mut S| write(root).set_provider_enabled(pid_toggle.clone(), !enabled),
    ));

    let header = row()
        .w_full()
        .flex_wrap()
        .gap(10.)
        .items_center()
        .justify_end()
        .child(
            row()
                .grow(1.)
                .shrink()
                .min_w(240.)
                .gap(14.)
                .items_center()
                .child(provider_brand_tile(provider, display_name, true, c))
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(identity)
                        .child(status_line),
                ),
        )
        .child(controls);

    let mut card = col()
        .key(format!("provider-row-{}", provider.instance_id))
        .w_full()
        .py(ROW_Y)
        .gap(8.)
        .child(header);

    // Optional concise diagnostic / update-progress note (never duplicates Ready status).
    let update = provider.update.as_ref();
    let update_failure = update.is_some_and(|job| job.status == "failed");
    let diagnostic = update.filter(|_| provider.update_active() || update_failure)
        .and_then(|job| job.message.as_deref())
        .filter(|text| !text.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| {
            (provider.status != "ready" && !provider.update_active())
                .then(|| provider.message.as_deref().filter(|text| !text.trim().is_empty()))
                .flatten().map(|msg| msg.replace("T3 Code settings", "Tot settings"))
        });
    if update_failure {
        card = card.child(el().w_full().pl(52.).child(txt("Last update failed", META_ON, c.error).w_full().wrap()));
    }
    if let Some(note) = diagnostic {
        card = card.child(el().w_full().pl(52.)
            .child(txt(&note, META, c.secondary).w_full().wrap()));
    }
    if !provider.update_active() && (provider.incompatible || (provider.behind_latest && !provider.can_update)) {
        let message = provider.version_message.as_deref().filter(|text| !text.trim().is_empty())
            .unwrap_or(if provider.incompatible {
                "The latest release isn’t supported for this setup."
            } else {
                "This installation can’t be updated from Tot."
            });
        card = card.child(el().w_full().pl(52.).child(super::ui::settings_sheet(
            col().w_full().px(10.).py(7.).gap(2.)
                .child(txt("Update unavailable", LABEL, c.text))
                .child(txt(message, META, c.secondary).w_full().wrap()),
            c, 8.,
        )));
    }

    if review.is_none() && provider.can_trigger_update()
        && let Some(version) = provider.update_target_version()
    {
        let pid_upd = pid.clone();
        let version = version.to_owned();
        let version_label = format_version(&version);
        let btn_label = format!("Update to {version_label}");
        let note = format!("{version_label} is ready to install on this host.");
        card = card.child(
            row().w_full().pl(52.).flex_wrap().gap(10.).items_center()
                .child(txt(&note, META, c.secondary).grow(1.).shrink().min_w(140.).wrap())
                .child(primary_button(
                    format!("provider-update-{}", provider.instance_id),
                    &btn_label,
                    !scopes.can_t3_connect || busy || s.providers_load.is_pending(),
                    c,
                    move |root: &mut S| write(root).review_provider_update(pid_upd.clone(), version.clone()),
                )),
        );
    }

    if editing {
        card = card.child(provider_edit_drawer(s, provider, role, scopes, busy, write, c));
    }

    if let Some(review) = review {
        let pid_go = review.instance_id.clone();
        let ver_go = review.version.clone();
        let key = format!("provider-update-confirm-{}", provider.instance_id);
        let version_label = format_version(&review.version);
        if provider.can_trigger_update() && provider.update_target_version() == Some(review.version.as_str()) {
            card = card.child(confirm_bar(
                &key,
                super::ui::ConfirmText {
                    prompt: &format!("Update {display_name} to {version_label} on the Tot host?"),
                    confirm_label: "Update provider",
                    cancel_label: "Cancel",
                },
                false,
                busy || s.providers_load.is_pending() || !scopes.can_t3_connect,
                c,
                move |root: &mut S| write(root).provider_update_review = None,
                move |root: &mut S| write(root).confirm_update_provider(pid_go.clone(), ver_go.clone()),
            ));
        } else {
            card = card.child(super::ui::settings_sheet(
                col().key(format!("{key}-box")).w_full().padding(10.).gap(8.)
                    .child(banner(
                        &format!("{version_label} is no longer offered for {display_name}. Review the current offer before updating."),
                        true, c,
                    ))
                    .child(row().w_full().justify_end().child(secondary_button(
                        format!("{key}-cancel"), "Close review", false, false, c,
                        move |root: &mut S| write(root).provider_update_review = None,
                    ).press_on_return())),
                c, 8.,
            ));
        }
    }

    if confirming_remove {
        let pid_go = provider.instance_id.clone();
        card = card.child(confirm_bar(
            &format!("provider-remove-confirm-{}", provider.instance_id),
            super::ui::ConfirmText {
                    prompt: &format!("Remove \"{display_name}\"'s settings from the host? Its login stays."),
                    confirm_label: "Remove",
                    cancel_label: "Keep",
                },
            true,
            busy,
            c,
            move |root: &mut S| write(root).provider_confirm_remove_id = None,
            move |root: &mut S| write(root).confirm_remove_provider(pid_go.clone()),
        ));
    }

    card
}

fn disabled_provider_row<S: 'static>(
    s: &DesktopSurfacesState,
    provider: &ProviderRow,
    scopes: AccessScopes,
    busy: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let pid = provider.instance_id.clone();
    let editing = s.provider_editing_id.as_deref() == Some(pid.as_str());
    let confirming_remove = s.provider_confirm_remove_id.as_deref() == Some(pid.as_str());
    let display_name = provider_name(provider);
    let role = provider_role_badge(s, provider);
    let identity = provider_card_identity(provider, repeated_provider_name(provider, s), role, c);
    let status_line = provider_status_line(provider, None, c);

    let pid_toggle = pid.clone();
    let controls = row()
        .gap(6.)
        .items_center()
        .justify_end()
        .child(provider_configure_button(
            provider, display_name, editing, busy, scopes, write, c,
        ))
        .child(toggle_pill(
            format!("provider-enable-{}", provider.instance_id),
            &format!("Enable {display_name}"),
            false,
            !scopes.can_write_settings || busy,
            c,
            move |root: &mut S| write(root).set_provider_enabled(pid_toggle.clone(), true),
        ));

    let header = row()
        .w_full()
        .flex_wrap()
        .gap(10.)
        .items_center()
        .justify_end()
        .child(
            row()
                .grow(1.)
                .shrink()
                .min_w(160.)
                .gap(14.)
                .items_center()
                .child(provider_brand_tile(provider, display_name, false, c))
                .child(col().grow(1.).shrink().min_w(0.).gap(3.).child(identity).child(status_line)),
        )
        .child(controls);

    let mut item = col()
        .key(format!("provider-row-{}", provider.instance_id))
        .w_full()
        .py(ROW_Y)
        .gap(8.)
        .child(header);

    if editing {
        item = item.child(provider_edit_drawer(s, provider, role, scopes, busy, write, c));
    }

    if confirming_remove {
        let pid_go = provider.instance_id.clone();
        item = item.child(confirm_bar(
            &format!("provider-remove-confirm-{}", provider.instance_id),
            super::ui::ConfirmText {
                    prompt: &format!("Remove \"{display_name}\"'s settings from the host? Its login stays."),
                    confirm_label: "Remove",
                    cancel_label: "Keep",
                },
            true,
            busy,
            c,
            move |root: &mut S| write(root).provider_confirm_remove_id = None,
            move |root: &mut S| write(root).confirm_remove_provider(pid_go.clone()),
        ));
    }

    item
}

#[cfg(test)]
mod provider_card_tests {
    use super::*;

    fn provider(fields: serde_json::Value) -> ProviderRow {
        let mut base = serde_json::json!({
            "instanceId":"fixture",
            "driver":"codex",
            "enabled":true,
            "installed":true,
            "status":"ready",
            "auth":"authenticated"
        });
        base.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn status_distinguishes_probe_auth_update_and_install_without_false_ready() {
        use ProviderHealth::*;
        for (label, fields, expected) in [
            ("known ready", serde_json::json!({}), Ready),
            ("unknown auth", serde_json::json!({"auth":"unknown"}), Unverified),
            ("background probe", serde_json::json!({
                "installed":false, "status":"warning", "auth":"unknown", "message":"Checking Codex CLI availability..."
            }), Checking),
            ("missing binary", serde_json::json!({
                "installed":false, "status":"warning", "auth":"unknown", "message":"CLI not found"
            }), Missing),
            ("needs sign-in", serde_json::json!({"auth":"unauthenticated"}), SignIn),
            ("failed startup", serde_json::json!({"status":"error"}), Unavailable),
            ("update queued", serde_json::json!({"update":{"status":"queued"}}), UpdateQueued),
            ("update running", serde_json::json!({"update":{"status":"running"}}), Updating),
            ("failed update does not invalidate current install", serde_json::json!({"update":{"status":"failed"}}), Ready),
            ("unsupported latest does not invalidate current install", serde_json::json!({"incompatible":true}), Ready),
            ("antigravity personal OAuth", serde_json::json!({
                "driver":"antigravity", "status":"warning", "auth":"unknown", "authType":"oauth-personal"
            }), DeferredSignIn),
            ("antigravity business OAuth", serde_json::json!({
                "driver":"antigravity", "status":"warning", "auth":"unknown", "authType":"oauth-business"
            }), DeferredSignIn),
            ("antigravity older host", serde_json::json!({
                "driver":"antigravity", "status":"warning", "auth":"unknown"
            }), DeferredSignIn),
            ("antigravity API key warning", serde_json::json!({
                "driver":"antigravity", "status":"warning", "auth":"unknown", "authType":"api-key"
            }), Attention),
            ("antigravity Agent Platform warning", serde_json::json!({
                "driver":"antigravity", "status":"warning", "auth":"unknown", "authType":"agent-platform"
            }), Attention),
        ] {
            assert_eq!(ProviderHealth::for_row(&provider(fields)), expected, "{label}");
        }
    }

    #[test]
    fn versions_keep_labels_and_make_antigravity_builds_readable() {
        for (raw, display) in [("2.4.0", "v2.4.0"), ("v2.4.0", "v2.4.0"), ("Channel Dev", "Channel Dev"),
            ("agy_acp_server_20261217_123", "2026-12-17"),
            ("agy_acp_server_20261217_123_rc2", "2026-12-17 rc2"),
            ("agy_acp_server_new_build", "agy_acp_server_new_build")] {
            assert_eq!(format_version(raw), display);
        }
    }
}

fn provider_configure_button<S: 'static>(
    provider: &ProviderRow,
    name: &str,
    open: bool,
    busy: bool,
    scopes: AccessScopes,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let key = format!("provider-configure-{}", provider.instance_id);
    let name_key = format!("provider-edit-name-{}", provider.instance_id);
    let row = provider.clone();
    let label = if open {
        format!("Close settings for {name}")
    } else {
        format!("Configure {name}")
    };
    super::ui::icon_button(
        key.clone(),
        if open { &crate::icons::CLEAR } else { &crate::icons::SETTINGS },
        &label,
        super::ui::IconState { on: open, danger: false, disabled: busy },
        c,
        |_: &mut S| {},
    )
    .expanded(open)
    .press_on_return()
    .on_press_tx(move |root: &mut S, tx| {
        let state = write(root);
        if state.mutation.is_pending() {
            return;
        }
        state.toggle_provider_edit(row.clone());
        if open || !scopes.can_write_settings {
            tx.focus_when_shown(key.clone(), true);
        } else {
            tx.focus_when_shown(name_key.clone(), true);
        }
    })
}

fn labeled_field(label: &str, field: El, c: &ThemeColors) -> El {
    col()
        .w_full()
        .gap(5.)
        .child(txt(label, LABEL, c.text))
        .child(field)
}

fn provider_sign_in_help<S: 'static>(
    provider: &ProviderRow,
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> Option<El> {
    if provider.driver == "antigravity" && provider.enabled && s.client.is_loopback()
        && s.client.scopes().can_host_control
        && ((!provider.installed && provider.config.as_ref().is_none_or(|cfg| cfg.binary_path.is_empty()))
            || (provider.installed && provider.auth != "authenticated"
                && matches!(provider.auth_type.as_deref(), None | Some("oauth-personal" | "oauth-business"))))
    {
        let id = provider.instance_id.clone();
        let install = !provider.installed;
        return Some(secondary_button(
            format!("antigravity-setup-{id}"),
            if install { "Install Antigravity" } else { "Sign in with Google" }, false,
            s.providers_load.is_pending() || s.mutation.is_pending(), c,
            move |root: &mut S| write(root).setup_antigravity(id.clone(), install),
        ).press_on_return());
    }
    if !provider.installed || provider.auth != "unauthenticated" {
        return None;
    }
    let (instruction, docs) = match provider.driver.as_str() {
        "codex" => ("Run codex login for this Codex profile.", Some("https://learn.chatgpt.com/docs/auth")),
        "claudeAgent" | "claude" => ("Use the Claude Code CLI’s own authentication for this profile.", Some("https://code.claude.com/docs/en/authentication")),
        "gemini" => ("Choose your sign-in method in the Gemini CLI.", Some("https://geminicli.com/docs/get-started/authentication/")),
        "opencode" => ("Use OpenCode’s /connect flow to connect your model provider.", Some("https://opencode.ai/docs/providers/")),
        _ => ("Use the provider’s own sign-in or connection setup.", None),
    };
    let id = &provider.instance_id;
    let mut actions = row().w_full().flex_wrap().items_center().gap(8.)
        .child(secondary_button(
            format!("provider-recheck-sign-in-{id}"), "Refresh status", false,
            s.providers_load.is_pending() || s.mutation.is_pending(), c,
            move |root: &mut S| {
                let s = write(root);
                s.request_providers_load();
                s.request_lead_model_load();
            },
        ).press_on_return());
    if let Some(docs) = docs {
        actions = actions.child(external_url_button(
            format!("provider-sign-in-docs-{id}"), "Official instructions", docs, c,
            move |root: &mut S, result| write(root).record_settings_url_open(result),
        ).press_on_return());
    }
    Some(super::ui::settings_sheet(
        col().key(format!("provider-sign-in-help-{id}")).w_full().padding(12.).gap(6.)
            .child(txt("Sign in on the host", LABEL, c.text))
            .child(txt(instruction, BODY, c.text).w_full().wrap())
            .child(txt(
                "Use the same executable and configuration directory as this instance on the Mac or Linux computer running Tot. Sign-in uses the provider’s tools, not a Tot credential form.",
                META, c.secondary,
            ).w_full().wrap())
            .child(actions),
        c, 8.,
    ))
}

fn provider_edit_drawer<S: 'static>(
    s: &DesktopSurfacesState,
    provider: &ProviderRow,
    role: Option<ProviderRoleBadge>,
    scopes: AccessScopes,
    busy: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let id = provider.instance_id.as_str();
    let cfg = provider.config.as_ref();
    type EditField<'a> = (
        &'a str, &'a str, &'a rune::TextEdit, &'a str, &'a str, usize,
        fn(&mut DesktopSurfacesState) -> &mut rune::TextEdit,
    );
    let fields: [EditField<'_>; 4] = [
        ("name", "Display name", &s.provider_edit_name,
            if provider.name == provider.instance_id { "" } else { &provider.name },
            "Provider default", 80, |s| &mut s.provider_edit_name),
        ("binary", "Executable path", &s.provider_edit_binary,
            cfg.map_or("", |x| x.binary_path.as_str()),
            "Provider default", 1000, |s| &mut s.provider_edit_binary),
        ("home", "Home or config directory", &s.provider_edit_home,
            cfg.map_or("", |x| x.home_path.as_str()),
            "Provider default", 1000, |s| &mut s.provider_edit_home),
        ("args", "Launch arguments", &s.provider_edit_args,
            cfg.map_or("", |x| x.launch_args.as_str()),
            "None", 2000, |s| &mut s.provider_edit_args),
    ];
    let visible = if scopes.can_host_control { &fields[..] } else { &fields[..1] };
    let invalid = |value: &str, limit: usize| value.encode_utf16().count() > limit || value.contains(['\0', '\r', '\n']);
    let dirty = visible.iter().any(|(_, _, edit, initial, _, _, _)| edit.text.trim() != initial.trim());
    let can_save = scopes.can_write_settings && !busy && dirty
        && !visible.iter().any(|(_, _, edit, initial, _, limit, _)| {
            edit.text != *initial && invalid(&edit.text, *limit)
        });
    let saving = busy && s.settings_notice.as_deref() == Some("Saving provider settings…");
    let disabled = busy || !scopes.can_write_settings;
    let submit_row = provider.clone();
    let submit = move |root: &mut S| {
        let s = write(root);
        if can_save && !s.mutation.is_pending() && s.provider_editing_id.as_deref() == Some(submit_row.instance_id.as_str()) {
            s.save_provider_edit(submit_row.clone());
        }
    };
    let cancel_row = provider.clone();
    let back_key = format!("provider-configure-{id}");
    let cancel = move |root: &mut S, tx: &mut rune::Tx| {
        let s = write(root);
        if !s.mutation.is_pending() && s.provider_editing_id.as_deref() == Some(cancel_row.instance_id.as_str()) {
            s.toggle_provider_edit(cancel_row.clone());
            tx.focus_when_shown(back_key.clone(), true);
        }
    };
    let mut identity = format!("{} · Instance {id}", provider_driver_label(&provider.driver));
    if let Some(method) = provider.installation_method.as_deref().filter(|method| !method.is_empty()) {
        identity.push_str(" · ");
        identity.push_str(method);
    }
    let mut drawer = col()
        .key(format!("provider-edit-panel-{id}"))
        .w_full()
        .padding(14.)
        .gap(12.)
        .on_key_preview({
            let cancel = cancel.clone();
            move |root: &mut S, ev, tx| {
                if ev.key != rune::Key::Escape || ev.mods != rune::Mods::default() || tx.key_repeat() || write(root).mutation.is_pending() {
                    return false;
                }
                cancel(root, tx);
                true
            }
        })
        .child(
            col().w_full().gap(4.)
                .child(txt("Provider settings", SETTINGS_HEADING, c.text).role("heading").level(3))
                .child(txt(&identity, META, c.secondary).w_full().wrap()),
        );

    if !scopes.can_write_settings {
        drawer = drawer.child(super::ui::permission_note(
            "This connection can view provider settings, but can’t edit them.",
            c,
        ));
    }

    for (index, (key, label, edit, initial, placeholder, limit, edit_field)) in visible.iter().enumerate() {
        if index == 1 {
            drawer = drawer.child(
                col().w_full().gap(6.)
                    .child(divider(c))
                    .child(txt("Launch configuration", LABEL, c.text))
                    .child(txt("Leave a field blank to use the provider’s default.", META, c.secondary).w_full().wrap()),
            );
        }
        let edit_field = *edit_field;
        let invalid_value = edit.text != *initial && invalid(&edit.text, *limit);
        let submit = submit.clone();
        let mut input = input_field(
            format!("provider-edit-{key}-{id}"),
            edit,
            label,
            placeholder,
            c,
            move |root: &mut S| edit_field(write(root)),
        ).disabled(disabled)
            .on_submit(move |root: &mut S, _tx| submit(root));
        if invalid_value {
            input = input.border(1., c.error);
        }
        drawer = drawer.child(labeled_field(label, input, c).children(invalid_value.then(|| {
            txt(&format!("Use a single line of up to {limit} characters."), META, c.error)
                .key(format!("provider-edit-invalid-{key}-{id}"))
                .w_full()
                .wrap()
        })));
    }

    if !scopes.can_host_control {
        let path_label = |title: &str, value: &str| {
            txt(&format!("{title}: {}", if value.is_empty() { "Provider default" } else { value }),
                META, c.secondary).w_full().wrap()
        };
        drawer = drawer.child(col().w_full().gap(5.)
            .child(path_label("Executable", fields[1].3))
            .child(path_label("Home or config directory", fields[2].3))
            .child(txt(
                "Change launch configuration from Tot on the host computer.",
                META, c.secondary,
            ).w_full().wrap()));
    }
    if provider.enabled && provider.in_use {
        drawer = drawer.child(txt(
            if role == Some(ProviderRoleBadge::LeadModel) {
                "Choose another lead model before turning this provider off."
            } else {
                "Wait for the current conversation or worker to finish before turning this provider off."
            },
            META, c.secondary,
        ).w_full().wrap());
    }
    if provider.managed_by.is_some() {
        drawer = drawer.child(txt(
            "This older Tot host still syncs this provider from T3 Code.", META, c.secondary,
        ).w_full().wrap());
    }
    if cfg.is_some_and(|cfg| cfg.custom_models > 0 || !cfg.environment.is_empty()) {
        drawer = drawer.child(txt(
            "Saving does not change custom models or environment settings.", META, c.secondary,
        ).w_full().wrap());
    }

    drawer = drawer.children(provider_sign_in_help(provider, s, write, c));

    let mut other = row().flex_wrap().gap(6.).items_center();
    if !provider.enabled && provider.installed {
        let pid_apps = provider.instance_id.clone();
        other = other.child(secondary_button(
            format!("provider-open-apps-{id}"), "Extensions", false, busy, c,
            move |root: &mut S| write(root).open_apps_for_provider(pid_apps.clone()),
        ).press_on_return());
    }
    if provider.is_removable(scopes.can_host_control) {
        let pid_rem = provider.instance_id.clone();
        let confirming_remove = s.provider_confirm_remove_id.as_deref() == Some(id);
        other = other.child(secondary_button(
            format!("provider-remove-{id}"), "Remove provider", confirming_remove, disabled, c,
            move |root: &mut S| write(root).provider_confirm_remove_id = Some(pid_rem.clone()),
        ).press_on_return());
    }
    let cancel_label = if scopes.can_write_settings { "Cancel" } else { "Close" };
    let mut actions = row().flex_wrap().gap(6.).items_center().child(secondary_button(
        format!("provider-edit-cancel-{id}"), cancel_label, false, busy, c, |_: &mut S| {},
    ).press_on_return().on_press_tx(cancel));
    if scopes.can_write_settings {
        actions = actions.child(primary_button(
            format!("provider-save-{id}"),
            if saving { "Saving…" } else { "Save changes" },
            !can_save,
            c,
            submit,
        ).press_on_return());
    }
    super::ui::settings_sheet(
        drawer.child(divider(c)).child(
            row().w_full().flex_wrap().gap(8.).justify_between().items_center()
                .child(other)
                .child(actions),
        ),
        c,
        9.,
    )
}

fn provider_add_row<S: 'static>(
    s: &DesktopSurfacesState,
    snapshot: &ProvidersSnapshot,
    scopes: AccessScopes,
    busy: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let mut add_card = col()
        .key("provider-add-card")
        .w_full()
        .py(ROW_Y)
        .gap(12.)
        .child(
            row()
                .w_full()
                .flex_wrap()
                .gap(10.)
                .items_center()
                .child(
                    col()
                        .w(220.)
                        .grow(1.)
                        .min_w(0.)
                        .gap(2.)
                        .child(txt("Add a provider", LABEL, c.text))
                        .child(
                            txt(
                                "Set up another account or configuration on this host.",
                                META,
                                c.secondary,
                            )
                            .w_full()
                            .wrap(),
                        ),
                )
                .child(secondary_button(
                    "provider-add-toggle".into(),
                    if s.provider_add_open { "Cancel" } else { "Add" },
                    s.provider_add_open,
                    busy || !scopes.can_write_settings,
                    c,
                    |_: &mut S| {},
                ).press_on_return().expanded(s.provider_add_open).on_press_tx(move |root: &mut S, tx| {
                    let s = write(root);
                    if !s.mutation.is_pending() {
                        s.toggle_provider_add();
                        tx.focus_when_shown(
                            if s.provider_add_open { "provider-add-display-name" } else { "provider-add-toggle" },
                            true,
                        );
                    }
                })),
        );

    if s.provider_add_open {
        let mut driver_picker = segment_track("provider-add-driver", c).label("Provider type").flex_wrap();
        for driver in &snapshot.drivers {
            let drv = driver.clone();
            let label = provider_driver_label(driver);
            let active = &s.provider_add_driver == driver;
            driver_picker = driver_picker.child(segment(
                format!("provider-add-driver-{driver}"),
                &label,
                active,
                busy,
                c,
                move |root: &mut S| write(root).select_provider_add_driver(drv.clone()),
            ).press_on_return());
        }
        let id = s.provider_add_id();
        let can_submit = !busy && scopes.can_write_settings && id.is_ok();
        let saving = busy && s.settings_notice.as_deref() == Some("Adding provider…");
        let submit = move |root: &mut S| {
            if can_submit {
                write(root).submit_create_provider();
            }
        };
        let validation = id.as_ref().err().map(|reason| {
            banner(reason, true, c).key("provider-add-validation")
        });

        add_card = add_card.child(super::ui::settings_sheet(
            col()
                .key("provider-add-form")
                .w_full()
                .padding(14.)
                .gap(12.)
                .on_key_preview(move |root: &mut S, ev, tx| {
                    let s = write(root);
                    if ev.key != rune::Key::Escape || ev.mods != rune::Mods::default() || tx.key_repeat()
                        || !s.provider_add_open || s.mutation.is_pending()
                    {
                        return false;
                    }
                    s.toggle_provider_add();
                    tx.focus_when_shown("provider-add-toggle", true);
                    true
                })
                .child(labeled_field("Provider type", driver_picker, c))
                .child(txt(
                    "Adding an instance registers it on this host. It does not install a CLI or sign you in.",
                    META, c.secondary,
                ).w_full().wrap())
                .child(
                    row()
                        .w_full()
                        .flex_wrap()
                        .gap(8.)
                        .child(
                            col().w(200.).grow(1.).min_w(0.).child(labeled_field(
                                "Display name",
                                input_field(
                                    "provider-add-display-name",
                                    &s.provider_add_display_name,
                                    "Provider name",
                                    "Optional",
                                    c,
                                    move |root: &mut S| &mut write(root).provider_add_display_name,
                                ).disabled(busy)
                                    .on_submit(move |root: &mut S, _tx| submit(root)),
                                c,
                            )),
                        )
                        .child(
                            col().w(200.).grow(1.).min_w(0.).child(labeled_field(
                                "Instance ID (optional)",
                                input_field(
                                    "provider-add-instance-id",
                                    &s.provider_add_instance_id,
                                    "Instance ID",
                                    id.as_deref().unwrap_or("Automatic"),
                                    c,
                                    move |root: &mut S| &mut write(root).provider_add_instance_id,
                                ).disabled(busy)
                                    .on_submit(move |root: &mut S, _tx| submit(root)),
                                c,
                            )),
                        ),
                )
                .children(validation)
                .children(id.as_ref().ok().filter(|_| s.provider_add_instance_id.text.trim().is_empty()).map(|auto| {
                    txt(&format!("Tot will use {auto} as the instance ID."), META, c.secondary).w_full().wrap()
                }))
                .child(divider(c))
                .child(row().w_full().justify_end().child(primary_button(
                    "provider-add-submit",
                    if saving { "Adding…" } else { "Add provider" },
                    !can_submit,
                    c,
                    submit,
                ).press_on_return())),
            c,
            8.,
        ));
    }

    add_card
}

fn lead_model_section<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    busy: bool,
) -> El {
    let Some(lm) = &s.lead_model_data else {
        return if s.lead_model_load.is_pending() {
            empty_list("Loading models…", "Reading Tot’s lead model from the host.", c)
        } else {
            empty_list("Models aren’t available", "Lead model status unavailable.", c)
        };
    };

    let ready = lm.ready_providers();
    let current_label = s.lead_model_label().unwrap_or_default();
    let locked_reason = s.lead_model_lock();
    let picker_disabled = busy || locked_reason.is_some() || ready.is_empty();

    let active_provider = lm.selection.as_ref().and_then(|sel| {
        lm.providers
            .iter()
            .find(|p| p.provider_instance_id == sel.provider_id)
    });
    let active_driver = active_provider.map(|p| p.driver_kind.as_str()).unwrap_or("");
    let lead_provider_name = active_provider
        .map(|p| p.title().to_owned())
        .or_else(|| {
            lm.selection
                .as_ref()
                .filter(|sel| !sel.provider_title.is_empty())
                .map(|sel| sel.provider_title.clone())
        });
    let subtitle = if let Some(reason) = locked_reason {
        reason.to_owned()
    } else if ready.is_empty() {
        "Enable and connect a provider below, then refresh to load its models.".to_owned()
    } else if !lm.is_coordinator_managed()
        && let Some(provider_name) = lead_provider_name
    {
        provider_name
    } else {
        String::new()
    };

    // The model itself is the button: its maker's mark, its name large, and who runs it.
    let model_button = |worker: bool, current_label: &str, note: &str, active_driver: &str, picker_disabled: bool| {
        let open = (if worker { s.worker_model_picker_open } else { s.lead_model_picker_open }) && !picker_disabled;
        let ink = if picker_disabled { c.secondary } else { c.text };
        let mark = super::ui::provider_brand_mark(active_driver, 24., c)
            .unwrap_or_else(|| crate::icons::steady(&crate::hugeicons::CPU, 22., c.secondary));
        let button = super::ui::neutral_focus(row(), c)
            .key(if worker { "worker-model-picker-toggle" } else { "lead-model-picker-toggle" })
            .w_full().min_h(68.).px(14.).py(10.).gap(13.).items_center().radius(12.).continuous_corners()
            .fill(if open { c.active } else { c.settings_group_fill() })
            .role("button").expanded(open)
            .label(format!("{}: {current_label}", if worker { "Worker model" } else { "Lead model" }))
            .help(if worker { "Choose the default model for new workers" } else if picker_disabled { "The lead model can’t be changed right now." } else { "Choose Tot’s lead model" })
            .focusable(true).press_on_return().disabled(picker_disabled)
            .cursor(if picker_disabled { rune::Cursor::Default } else { rune::Cursor::Pointer })
            .child(mark)
            .child(col().grow(1.).shrink().min_w(0.).gap(1.)
                .child(txt(current_label, SETTINGS_HEADING, ink).w_full().truncate())
                .children((!note.is_empty()).then(|| txt(note, META, c.secondary).w_full().wrap())))
            .child(rune::icon(if open { &crate::icons::CHEVRON_UP } else { &crate::icons::CHEVRON_DOWN }, 13.).color(c.secondary))
            .on_press_tx(move |root: &mut S, tx| {
                if picker_disabled {
                    return;
                }
                let state = write(root);
                if worker { state.toggle_worker_model_picker(); } else { state.toggle_lead_model_picker(); }
                if state.lead_model_picker_open || state.worker_model_picker_open {
                    tx.focus_when_shown("composer-model-search", true);
                }
            });
        if picker_disabled { button } else { button.hover_fill(c.hover).press_fill(c.active) }
    };

    let worker = lm.worker_model.as_ref();
    let provider = worker.and_then(|m| ready.iter().find(|p| p.provider_instance_id == m.provider_id));
    let label = match worker {
        None if lm.worker_model_automatic => "Automatic".to_owned(),
        None => "Follow Tot".to_owned(),
        Some(m) => provider.and_then(|p| p.models.iter().find(|item| item.id == m.model_id))
            .map(|item| item.display_label().to_owned())
            .unwrap_or_else(|| format!("{} (unavailable)", m.model_id)),
    };
    let choice = |title: &str, button: El| col().w(270.).min_w(240.).grow(1.).shrink().gap(8.)
        .child(txt(title, META, c.secondary).w_full()).child(button);
    let mut lead = choice("Main conversation", model_button(false, &current_label, &subtitle, active_driver, picker_disabled));
    if let Some((setting, value)) = lm.current_reasoning() {
        lead = lead.child(row().key("lead-reasoning-row").w_full().flex_wrap().gap(8.).items_center().justify_between()
            .child(txt("Reasoning", META, c.secondary))
            .child(lead_reasoning(s, write, c,
                busy || locked_reason.is_some() || s.pending_model.is_some(), setting, value)));
    }
    let provider_name = provider.map_or(String::new(), |p| p.title().to_owned());
    let worker = choice("Workers", model_button(true, &label,
        if provider_name.is_empty() { "Default for new work" } else { &provider_name },
        provider.map_or("", |p| &p.driver_kind), s.worker_model_locked()))
        .child(row().w_full().min_h(34.).items_center()
            .child(txt("Projects and tasks can use a different model.", META, c.secondary).w_full().wrap()));
    row().key("lead-model-card").role("group").label("Models").w_full().flex_wrap().items_start().gaps(24., 20.)
        .child(lead).child(worker)
}

/// The selected model's reasoning for Tot's next main conversation turn: the model's own
/// advertised choices in an inset track, or a plain note when it has none.
fn lead_reasoning<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    locked: bool,
    setting: &super::models::ModelSetting,
    value: Option<serde_json::Value>,
) -> El {
    let locked = locked || s.composer_model_switching;
    let mut track = segment_track("lead-reasoning", c).flex_wrap();
    for choice in &setting.options {
        let choice_value = serde_json::Value::String(choice.id.clone());
        let selected = value.as_ref() == Some(&choice_value);
        track = track.child(
            segment(
                format!("lead-reasoning/{}", choice.id),
                &choice.label,
                selected,
                locked,
                c,
                move |root: &mut S| write(root).choose_lead_reasoning(choice_value.clone()),
            )
            .h(26.)
            .px(10.),
        );
    }
    track
}

// ---------------------------------------------------------------------------
// Apps & connections
// ---------------------------------------------------------------------------

pub fn settings_apps_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let loading = match s.apps_subtab {
        AppsSubTab::ProviderApps => s.providers_load.is_pending() || s.plugins_load.is_pending(),
        AppsSubTab::DirectConnections => s.apps_load.is_pending(),
    };
    let busy = s.mutation.is_pending();

    let tabs = segment_track("apps-subtabs", c).flex_wrap()
        .child(segment(
            "apps-subtab-provider".into(),
            "Provider extensions",
            s.apps_subtab == AppsSubTab::ProviderApps,
            busy,
            c,
            move |root: &mut S| write(root).set_apps_subtab(AppsSubTab::ProviderApps),
        ))
        .child(segment(
            "apps-subtab-direct".into(),
            "MCP servers",
            s.apps_subtab == AppsSubTab::DirectConnections,
            busy,
            c,
            move |root: &mut S| write(root).set_apps_subtab(AppsSubTab::DirectConnections),
        ));
    let subtab_row = row().w_full().flex_wrap().gap(8.).items_center()
        .child(tabs)
        .child(state_pill("Alpha", c.paused_bg, c.paused))
        .child(el().grow(1.))
        .child(super::ui::refresh_button(
            "apps-refresh",
            match s.apps_subtab {
                AppsSubTab::ProviderApps => "Refresh provider extensions",
                AppsSubTab::DirectConnections => "Refresh MCP servers",
            },
            loading || busy, c,
            move |root: &mut S| write(root).request_apps_load(),
        ));

    body = body.child(subtab_row.mb(super::ui::TOOLBAR_LIFT / 2.));
    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view extensions. Use a connection with full control to make changes.",
            c,
        ));
    }

    match s.apps_subtab {
        AppsSubTab::ProviderApps => {
            if let Some(providers) = &s.providers_data
                && providers.available && !providers.providers.is_empty()
            {
                let mut picker = segment_track("apps-provider", c).label("Provider profile").flex_wrap();
                for p in &providers.providers {
                    let id = p.instance_id.clone();
                    let selected = s.apps_provider_id.as_deref() == Some(p.instance_id.as_str());
                    picker = picker.child(segment(
                        format!("apps-provider-{}", p.instance_id),
                        if p.name.is_empty() { &p.instance_id } else { &p.name },
                        selected,
                        busy,
                        c,
                        move |root: &mut S| write(root).select_apps_provider(id.clone()),
                    ));
                }
                body = body.child(settings_section("Provider profile",
                    Some("Changes affect only the profile you choose."), None, el().pt(8.).child(picker), c));
            }

            if let Some(view) = s.plugins_data.as_ref().filter(|view|
                s.apps_provider_id.as_deref() == Some(view.instance_id.as_str())
            ) {
                if !view.notice.is_empty() {
                    body = body.child(super::ui::permission_note(&view.notice, c));
                }
                if view.entries.is_empty() {
                    body = body.child(empty_list("No extensions reported",
                        "This provider profile has not reported any supported extensions.", c));
                } else {
                    let mut list = Vec::new();
                    for entry in &view.entries {
                        let name = entry.name.as_deref().unwrap_or(&entry.id);
                        let mut actions = row().flex_wrap().gap(6.).items_center();
                        for act in &entry.actions {
                            let inst = view.instance_id.clone();
                            let kind = entry.kind.clone();
                            let act_s = act.clone();
                            let id_s = entry.id.clone();
                            let pkey = view.profile_key.clone();
                            actions = actions.child(secondary_button(
                                format!("plugin-{}-{act}", entry.id),
                                act,
                                false,
                                !can_write || busy,
                                c,
                                move |root: &mut S| {
                                    write(root).run_plugin_action(
                                        inst.clone(),
                                        kind.clone(),
                                        act_s.clone(),
                                        id_s.clone(),
                                        pkey.clone(),
                                    );
                                },
                            ));
                        }
                        let description = entry.description.as_deref().unwrap_or("").trim();
                        list.push(row().key(format!("plugin-row-{}", entry.id)).w_full()
                            .py(ROW_Y).gap(12.).flex_wrap().items_center()
                            .child(col().w(220.).grow(1.).shrink().min_w(0.).gap(2.)
                                .child(txt(name, LABEL, c.text).w_full().wrap())
                                .children((!description.is_empty()).then(||
                                    txt(description, META, c.secondary).w_full().wrap()))
                                .child(row().gap(4.).items_center().flex_wrap()
                                    .child(txt(&entry.kind, META, c.muted)).child(txt("·", META, c.muted).a11y_hidden())
                                    .child(txt(&entry.state, META, c.muted))))
                            .child(actions));
                    }
                    body = body.child(settings_list(list, c).key("plugins-list").mt(super::ui::TOOLBAR_LIFT));
                }
            } else if loading || busy {
                body = body.child(super::ui::permission_note("Loading provider extensions…", c));
            } else {
                body = body.child(empty_list("No extensions to show", if s.apps_provider_id.is_some() {
                    "Extensions are not available for this profile. Try Refresh."
                } else {
                    "Connect a provider in Providers to see its extensions here."
                }, c));
            }
        }
        AppsSubTab::DirectConnections => {
            if let Some(view) = &s.app_connections_data {
                if let Some(err) = &view.session_error {
                    body = body.child(banner(err, true, c));
                }
                let mut servers = Vec::new();
                for conn in &view.connections {
                    let cid = conn.id.clone();
                    let cid_connect = cid.clone();
                    let enabled = conn.status == "connected";
                    let cid_remove = cid.clone();
                    let confirming_remove =
                        s.app_conn_confirm_remove_id.as_deref() == Some(cid.as_str());

                    let mut card = col()
                        .key(format!("app-conn-row-{}", conn.id))
                        .w_full()
                        .py(ROW_Y)
                        .gap(10.)
                        .child(
                            row()
                                .w_full()
                                .gap(8.)
                                .items_center()
                                .flex_wrap()
                                .child(
                                    col()
                                        .w(200.)
                                        .grow(1.)
                                        .shrink()
                                        .min_w(0.)
                                        .gap(2.)
                                        .child(
                                            row()
                                                .gap(6.)
                                                .items_center()
                                                .flex_wrap()
                                                .child(txt(&conn.name, LABEL, c.text).shrink().wrap())
                                                .child(state_pill(
                                                    match conn.status.as_str() {
                                                        "connected" => "Connected",
                                                        "disconnected" => "Not connected",
                                                        "checking" => "Checking",
                                                        "needs-sign-in" => "Sign-in required",
                                                        "unavailable" => "Unavailable",
                                                        status => status,
                                                    },
                                                    if enabled { c.working_bg } else { c.pill },
                                                    if enabled { c.working } else { c.secondary },
                                                )),
                                        )
                                        .child(txt(&conn.source.as_ref().map(|src| format!("{src} · {}", conn.detail)).unwrap_or_else(|| conn.detail.clone()), META, c.secondary).w_full().wrap()),
                                )
                                .child(secondary_button(
                                    format!("app-conn-connect-{}", conn.id),
                                    if enabled { "Turn off" } else if conn.local { "Run and enable" } else if conn.status == "disconnected" {
                                        "Enable"
                                    } else {
                                        "Reconnect"
                                    },
                                    false,
                                    !can_write || busy || (!enabled && conn.local && !s.client.is_loopback()),
                                    c,
                                    move |root: &mut S| {
                                        if enabled { write(root).disable_app_connection(cid_connect.clone()); }
                                        else { write(root).connect_app_connection(cid_connect.clone()); }
                                    },
                                ))
                                .child(secondary_button(
                                    format!("app-conn-remove-{}", conn.id),
                                    "Remove",
                                    confirming_remove,
                                    !can_write || busy,
                                    c,
                                    move |root: &mut S| {
                                        write(root).app_conn_confirm_remove_id =
                                            Some(cid_remove.clone());
                                    },
                                )),
                        );

                    if !conn.tool_names.is_empty() {
                        let names = conn.tool_names.iter().take(8).cloned().collect::<Vec<_>>().join(" · ");
                        let more = if conn.tool_names.len() > 8 { format!(" +{} more", conn.tool_names.len() - 8) } else { String::new() };
                        card = card.child(txt(&format!("{} tools  ·  {names}{more}", conn.tool_count), META, c.secondary).w_full().wrap());
                    }
                    if let Some((sign_id, auth_url)) = &s.app_conn_signin_url
                        && sign_id == &conn.id
                    {
                        card = card.child(
                            row()
                                .w_full()
                                .gap(8.)
                                .items_center()
                                .flex_wrap()
                                .child(txt("Finish signing in from your browser.", META, c.secondary).shrink().wrap())
                                .child(external_url_button(
                                    format!("app-conn-signin-{}", conn.id),
                                    "Continue service sign-in",
                                    auth_url,
                                    c,
                                    move |root: &mut S, res| {
                                        write(root).record_settings_url_open(res);
                                    },
                                )),
                        );
                    }

                    if confirming_remove {
                        let cid_go = conn.id.clone();
                        card = card.child(confirm_bar(
                            &format!("app-conn-remove-confirm-{}", conn.id),
                            super::ui::ConfirmText {
                                    prompt: &format!("Disconnect and remove \"{}\"?", conn.name),
                                    confirm_label: "Remove",
                                    cancel_label: "Cancel",
                                },
                            true,
                            busy,
                            c,
                            move |root: &mut S| write(root).app_conn_confirm_remove_id = None,
                            move |root: &mut S| {
                                write(root).confirm_disconnect_app_connection(cid_go.clone());
                            },
                        ));
                    }

                    if enabled && !view.sessions.is_empty() {
                        card = card.child(txt("Who can use it", META_ON, c.text).pt(4.));
                        for session in &view.sessions {
                            let granted = conn.grants.contains(&session.grant_key());
                            let disabled = !can_write
                                || busy
                                || (!granted
                                    && (!session.supported || conn.status != "connected"));
                            let cid_g = conn.id.clone();
                            let sess_g = session.clone();
                            card = card.child(
                                row()
                                    .w_full()
                                    .gap(8.)
                                    .items_center()
                                    .child(
                                        col()
                                            .grow(1.)
                                            .shrink()
                                            .min_w(0.)
                                            .gap(2.)
                                            .child(txt(&session.title, META, c.text).w_full().wrap())
                                            .child(txt(&session.reason, META, c.muted).w_full().wrap()),
                                    )
                                    .child(toggle_pill(
                                        format!("app-grant-{}-{}", conn.id, session.thread_id),
                                        &session.title,
                                        granted,
                                        disabled,
                                        c,
                                        move |root: &mut S| {
                                            write(root).toggle_app_connection_grant(
                                                cid_g.clone(),
                                                sess_g.clone(),
                                                !granted,
                                            );
                                        },
                                    )),
                            );
                        }
                    }

                    servers.push(card);
                }
                body = body.child(settings_section("Your servers",
                    Some("A server reaches only the conversations and work you give it to."), None,
                    if servers.is_empty() {
                        empty_list("No MCP servers added",
                            "Add an HTTPS server or choose a trusted server discovered on this host.", c)
                    } else { settings_list(servers, c) }, c));
            } else {
                body = body.child(super::ui::permission_note(
                    if loading || busy { "Loading MCP servers…" } else { "MCP servers could not be loaded. Try Refresh." },
                    c,
                ));
            }
            if let Some(view) = &s.app_connections_data
                && !view.discovered.is_empty() && s.client.is_loopback()
            {
                let found = view.discovered.iter().map(|server| {
                    let id = server.id.clone();
                    list_row(row().w_full().gap(12.).items_center().flex_wrap()
                        .child(col().w(190.).grow(1.).shrink().min_w(0.).gap(2.)
                            .child(txt(&server.name, LABEL, c.text).w_full().wrap())
                            .child(txt(&format!("{} · {}", server.source, server.detail), META, c.secondary).w_full().wrap()))
                        .child(secondary_button(format!("mcp-found-{id}"),
                            if server.local { "Run and enable" } else { "Enable" }, false,
                            !can_write || busy || !server.available, c,
                            move |root: &mut S| write(root).connect_app_connection(id.clone()))))
                });
                body = body.child(settings_section("Discovered on this host",
                    Some("Only enable servers you trust. Local commands run as your host account."), None,
                    settings_list(found, c), c));
            }
            if can_write {
                let local = s.app_conn_local && s.client.is_loopback();
                let valid = if local { super::models::mcp_command(&s.app_conn_url.text).is_some() }
                    else { valid_https_url(&s.app_conn_url.text).is_some() };
                let transport = segment_track("mcp-transport", c)
                    .child(segment("mcp-https".into(), "HTTPS", !local, busy, c, move |root: &mut S| {
                        let s = write(root);
                        if s.app_conn_local { s.app_conn_local = false; s.app_conn_url = rune::TextEdit::new(""); }
                    }))
                    .child(segment("mcp-local".into(), "Local command", local, busy || !s.client.is_loopback(), c, move |root: &mut S| {
                        let s = write(root);
                        if !s.app_conn_local { s.app_conn_local = true; s.app_conn_url = rune::TextEdit::new(""); }
                    }));
                let form = col().w_full().gap(10.)
                    .child(input_field("app-conn-name", &s.app_conn_name, "Server name", "Server name", c,
                        move |root: &mut S| &mut write(root).app_conn_name))
                    .child(input_field("app-conn-url", &s.app_conn_url,
                        if local { "Command and arguments" } else { "MCP HTTPS address" },
                        if local { r#"["my-server", "--stdio"]"# } else { "https://service.example/mcp" }, c,
                        move |root: &mut S| &mut write(root).app_conn_url))
                    .child(row().w_full().flex_wrap().gap(10.).items_center()
                        .child(txt(if local {
                            "Paste an executable, JSON array or command and args object. Only run trusted software. Commands run with your host account. Keep secrets out of arguments."
                        } else if s.client.is_loopback() {
                            "Use a Streamable HTTP endpoint. Connect to sign in, then grant access by session."
                        } else { "Use an HTTPS endpoint here. Add local commands from the host desktop." },
                            META, c.secondary).grow(1.).min_w(180.).shrink().wrap())
                        .child(primary_button("app-conn-add", "Add server",
                            busy || s.app_conn_name.text.trim().is_empty() || !valid,
                            c, move |root: &mut S| write(root).submit_create_app_connection())));
                body = body.child(settings_section("Add an MCP server", None, Some(transport),
                    settings_list([list_row(form)], c), c));
            }
        }
    }

    body
}

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

pub fn settings_browser_body<S: 'static>(
    _s: &DesktopSurfacesState,
    _write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let cap = crate::browser::capability();
    let chromium = crate::browser_engine::chromium_requested();
    let (status_badge, status_detail, is_ok) = match cap {
        Capability::Embedded => (
            "Ready",
            if chromium { "Chromium · Work area" } else { "WebKit · Work area" }.to_owned(),
            true,
        ),
        Capability::NativeWindow => (
            "Ready",
            "WebKit · Separate window on Wayland".into(),
            true,
        ),
        Capability::Unsupported(reason) => ("Unavailable", reason, false),
    };

    let sign_in_detail = if chromium {
        "Choose “Open site in default browser” for passkeys or your password manager. Sign-in there does not sign you into Tot’s browser."
    } else if cfg!(target_os = "linux") {
        "Passkeys and security keys are not supported in this browser. Use your default browser for those. Only supported Linux setups offer Tot’s own saved-password controls in private sign-in tabs."
    } else {
        "Passkeys and security keys for third-party sites are not available in this build. Use your default browser for those."
    };

    let fact = |title: &str, note: &str| list_row(col().w_full().gap(2.)
        .child(txt(title, LABEL, c.text).w_full().wrap())
        .child(txt(note, META, c.secondary).w_full().wrap()));
    body = body.child(settings_list([list_row(preference_row("Built-in browser", &status_detail,
        state_pill(
            status_badge,
            if is_ok { c.working_bg } else { c.paused_bg },
            if is_ok { c.working } else { c.paused },
        ), false, c))], c));

    if is_ok {
        body = body.child(settings_section("Privacy and sign-in", None, None, settings_list([
            fact("Sign in privately", "Choose “Sign in privately” from the browser menu before typing credentials. Tot’s tools cannot interact with the tab until you end private sign-in."),
            fact("Shared browser session", "Regular tabs share a sign-in profile on this device."),
            fact("Passkeys and autofill", sign_in_detail),
        ], c), c));
    }

    body
}
