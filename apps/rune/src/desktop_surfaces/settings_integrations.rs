//! Integrations settings pages: Providers, Apps & connections, and Browser.

use super::DesktopSurfacesState;
use super::client::AccessScopes;
use super::models::{
    AppsSubTab, ProviderRow, ProvidersSnapshot, VoiceKeyStatus, provider_driver_label,
    valid_https_url,
};
use super::ui::{
    BODY, LABEL, META, META_ON, SETTINGS_HEADING, badge_pill, banner, settings_group, confirm_bar,
    external_url_button, input_field, picker_row, primary_button, secondary_button,
    segment, segment_track, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use crate::browser::Capability;
use rune::{El, col, el, row, text_input};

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
    let trimmed = ver.trim();
    if trimmed.starts_with('v') {
        trimmed.to_owned()
    } else {
        format!("v{trimmed}")
    }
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
    let voice = if s.voice_settings.is_some() || s.voice_key.is_some() {
        let mut section = col().key("voice-key-section").w_full().gap(8.)
            .child(txt("Live voice", SETTINGS_HEADING, c.text).role("heading").level(2));
        if let Some(settings) = &s.voice_settings {
            let disabled = mutating || !scopes.can_write_settings;
            let mut choices = col().w_full().gap(2.);
            for (id, label) in std::iter::once((None, "Use host default"))
                .chain(settings.models.iter().map(|model| (Some(model.id.as_str()), model.label.as_str())))
            {
                let key = format!("voice-model-{}", id.unwrap_or("default"));
                let selected = settings.selection.as_deref() == id;
                let id = id.map(str::to_owned);
                let item = picker_row(key, label.into(), label, None, super::ui::PickerState { selected, disabled, in_well: false }, c)
                    .on_press(move |root: &mut S| write(root).save_voice_model(id.clone()));
                choices = choices.child(item);
            }
            let detail = if settings.selection.is_none() {
                format!("Host default: {}. Changes apply to the next call.", settings.effective_label)
            } else {
                "Changes apply to the next call on desktop or iPhone.".into()
            };
            section = section.child(settings_group(col().w_full().padding(12.).gap(8.)
                .child(txt("Voice model", LABEL, c.text))
                .child(choices)
                .child(txt(&detail, META, c.secondary).w_full().wrap()), c, 10.));
        }
        if let Some(status) = &s.voice_key {
            section = section.child(voice_key_card(s, status, mutating, write, c));
        }
        Some(section)
    } else { None };

    let toolbar = |title: &str, count: Option<usize>, updates: usize| {
        let mut heading = row()
            .flex_wrap()
            .gap(8.)
            .items_center()
            .child(txt(title, SETTINGS_HEADING, c.text));
        if let Some(n) = count {
            heading = heading.child(txt(&n.to_string(), META, c.muted));
        }
        if updates > 0 {
            heading = heading.child(txt(
                &format!(
                    "· {updates} {} available",
                    if updates == 1 { "update" } else { "updates" }
                ),
                META,
                c.secondary,
            ));
        }
        let controls = row().gap(8.).items_center()
            .child(
                secondary_button(
                    "providers-check".into(),
                    if loading { "Checking…" } else { "Check for updates" },
                    false,
                    !scopes.can_write_settings || loading || mutating,
                    c,
                    move |root: &mut S| write(root).trigger_check_providers(),
                )
                .min_w(128.),
            )
            .child(
                super::ui::icon_button(
                    "providers-refresh", &crate::hugeicons::REFRESH, "Refresh providers",
                    super::ui::IconState { on: false, danger: false, disabled: loading || mutating }, c,
                    move |root: &mut S| {
                        let st = write(root);
                        st.request_providers_load();
                        st.request_lead_model_load();
                    },
                ),
            );
        row().w_full().flex_wrap().gap(8.).items_center().justify_between()
            .child(heading).child(controls)
    };

    let Some(snapshot) = &s.providers_data else {
        body = body.child(toolbar("Provider instances", None, 0));
        if loading || mutating {
            body = body.child(txt("Loading providers…", BODY, c.secondary));
        }
        return body.children(voice);
    };
    if !snapshot.available {
        return body.children(voice)
            .child(toolbar("Provider instances", None, 0))
            .child(banner(
                snapshot
                    .reason
                    .as_deref()
                    .unwrap_or("Provider catalog is currently unavailable on this host."),
                true,
                c,
            ));
    }
    if let Some(err) = &snapshot.refresh_error {
        body = body.child(banner(err, true, c));
    }

    let (enabled_providers, disabled_providers) = split_provider_groups(&snapshot.providers);
    let updates = snapshot
        .providers
        .iter()
        .filter(|p| p.can_trigger_update())
        .count();

    // 2. Enabled providers in their own raised inset card
    let mut enabled_section = col()
        .key("providers-enabled-section")
        .w_full()
        .gap(8.)
        .child(toolbar("Enabled providers", Some(enabled_providers.len()), updates));

    if enabled_providers.is_empty() {
        enabled_section = enabled_section.child(well_box(
            row()
                .key("providers-enabled-empty")
                .w_full()
                .px(12.)
                .py(10.)
                .child(
                    txt(
                        "No providers enabled. Turn one on below so Tot can use it.",
                        META,
                        c.secondary,
                    )
                    .w_full()
                    .wrap(),
                ),
            c,
            10.,
        ));
    } else {
        let mut list = col().key("providers-enabled-list").w_full();
        for (idx, provider) in enabled_providers.iter().enumerate() {
            if idx > 0 {
                list = list.child(divider(c));
            }
            list = list.child(enabled_provider_row(s, provider, scopes, mutating, write, c));
        }
        enabled_section = enabled_section.child(settings_group(list, c, 10.));
    }
    body = body.child(enabled_section);

    // 3. Disabled providers in a quieter recessed well
    if !disabled_providers.is_empty() {
        let mut disabled_list = col().key("providers-disabled-list").w_full();
        for (idx, provider) in disabled_providers.iter().enumerate() {
            if idx > 0 {
                disabled_list = disabled_list.child(divider(c));
            }
            disabled_list =
                disabled_list.child(disabled_provider_row(s, provider, scopes, mutating, write, c));
        }
        body = body.child(
            col()
                .key("providers-disabled-section")
                .w_full()
                .gap(8.)
                .child(
                    row()
                        .w_full()
                        .gap(6.)
                        .items_center()
                        .child(txt("Disabled providers", SETTINGS_HEADING, c.text))
                        .child(txt(&disabled_providers.len().to_string(), META, c.muted)),
                )
                .child(settings_group(disabled_list, c, 10.)),
        );
    }

    // 4. Compact footer card: automatic update checks + host-local Add a provider
    let mut footer = col()
        .key("providers-footer-card")
        .w_full()
        .child(providers_update_checks_row(snapshot, scopes, mutating, write, c));
    if scopes.can_host_control && !snapshot.drivers.is_empty() {
        footer = footer
            .child(divider(c))
            .child(provider_add_row(s, snapshot, scopes, mutating, write, c));
    }
    body.child(settings_group(footer, c, 10.)).children(voice)
}

/// The OpenAI API key the host uses for Live Voice. It is typed here, sent once to the host and
/// stored there; the host only ever reports whether one is set.
fn voice_key_card<S: 'static>(
    s: &DesktopSurfacesState,
    status: &VoiceKeyStatus,
    busy: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let from_env = status.source.as_deref() == Some("environment");
    let (badge, detail) = match (status.configured, from_env) {
        (true, true) => (
            "From environment",
            "This Tot host uses TOT_OPENAI_VOICE_API_KEY from its environment. Unset it to use a key saved here.",
        ),
        (true, false) => (
            "Key saved",
            "OpenAI Realtime uses this key for Live Voice. The key stays on this Tot host.",
        ),
        _ => (
            "Not set",
            "Add an OpenAI API key to use Realtime for Live Voice. Call audio is sent from the host, and the key stays here.",
        ),
    };
    let can_save = !busy && !s.voice_key_input.text.trim().is_empty();
    let field = well_box(
        text_input(&s.voice_key_input, BODY)
            .single_line()
            .secure()
            .key("voice-key-input")
            .w_full()
            .py(9.)
            .color(c.text)
            .label("OpenAI API key for Live Voice")
            .placeholder(if status.configured { "Replace key (sk-…)" } else { "OpenAI API key (sk-…)" }, c.muted)
            .on_edit(move |root: &mut S| &mut write(root).voice_key_input)
            .on_submit(move |root: &mut S, _tx| write(root).save_voice_key()),
        c,
        8.,
    )
    .px(10.)
    .min_h(36.)
    .grow(1.)
    .shrink()
    .min_w(0.);
    let mut actions = row().w_full().gap(8.).items_center().child(field).child(primary_button(
        "voice-key-save",
        "Save",
        !can_save,
        c,
        move |root: &mut S| write(root).save_voice_key(),
    ));
    if status.configured && !from_env {
        actions = actions.child(secondary_button(
            "voice-key-clear".into(),
            "Remove",
            false,
            busy,
            c,
            move |root: &mut S| write(root).clear_voice_key(),
        ));
    }
    let mut card = col()
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .gap(8.)
                .items_center()
                .child(txt("OpenAI API key", LABEL, c.text).grow(1.))
                .child(badge_pill(
                    badge,
                    if status.configured { c.working_bg } else { c.paused_bg },
                    if status.configured { c.working } else { c.paused },
                )),
        )
        .child(txt(detail, META, c.secondary).w_full().wrap());
    if !from_env {
        card = card.child(actions);
    }
    settings_group(card, c, 10.)
}

fn divider(c: &ThemeColors) -> El {
    el().w_full().h(1.).fill(c.edge_soft)
}

fn providers_update_checks_row<S: 'static>(
    snapshot: &ProvidersSnapshot,
    scopes: AccessScopes,
    busy: bool,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
) -> El {
    let update_checks = snapshot.update_checks;
    row()
        .key("providers-summary")
        .w_full()
        .flex_wrap()
        .px(12.)
        .py(10.)
        .gap(10.)
        .items_center()
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(160.)
                .gap(2.)
                .child(txt("Check for updates automatically", LABEL, c.text))
                .child(
                    txt(
                        "Checks for newer provider versions. Nothing installs until you choose Update.",
                        META,
                        c.secondary,
                    )
                    .w_full()
                    .wrap(),
                ),
        )
        .child(toggle_pill(
            "providers-update-checks-toggle",
            "Check for provider updates",
            update_checks,
            !scopes.can_write_settings || busy,
            c,
            move |root: &mut S| {
                write(root).toggle_provider_update_checks(!update_checks);
            },
        ))
}

/// Readiness of an enabled provider: dot color, short status label, and label color.
fn enabled_provider_readiness(
    provider: &ProviderRow,
    c: &ThemeColors,
) -> (rune::Color, &'static str, rune::Color) {
    if !provider.installed {
        return (c.paused, "Not installed", c.paused);
    }
    if provider.auth == "unauthenticated" {
        return (c.paused, "Sign in needed", c.paused);
    }
    if provider.status == "error" {
        return (c.waiting, "Unavailable", c.waiting);
    }
    if provider.status == "ready" {
        return (c.working, "Ready", c.secondary);
    }
    if provider.auth == "unknown" {
        if provider.driver.eq_ignore_ascii_case("antigravity") {
            return (c.muted, "Sign-in checked on use", c.secondary);
        }
        if provider.status == "warning" {
            return (c.paused, "Needs attention", c.paused);
        }
        return (c.muted, "Sign-in unverified", c.secondary);
    }
    if provider.status == "warning" {
        return (c.paused, "Needs attention", c.paused);
    }
    (c.muted, "Checking", c.muted)
}

fn render_role_badge(
    role: ProviderRoleBadge,
    instance_id: &str,
    c: &ThemeColors,
) -> El {
    let (label, bg, fg) = match role {
        ProviderRoleBadge::LeadModel => ("Lead model", c.pill, c.text),
        ProviderRoleBadge::ActiveWorker => ("Active worker", c.working_bg, c.working),
        ProviderRoleBadge::ActiveInChat => ("In chat", c.pill, c.secondary),
    };
    badge_pill(label, bg, fg).key(format!("provider-role-{instance_id}"))
}

fn provider_brand_tile(
    provider: &ProviderRow,
    display_name: &str,
    enabled: bool,
    c: &ThemeColors,
) -> El {
    let mark = super::ui::provider_brand_mark(&provider.driver, 15., c).unwrap_or_else(|| {
        let initial = display_name
            .chars()
            .find(|ch| ch.is_alphanumeric())
            .map_or("?".to_owned(), |ch| ch.to_uppercase().collect());
        txt(&initial, LABEL, if enabled { c.secondary } else { c.muted })
    });
    if enabled {
        super::ui::field_box(el().size(28., 28.).center().child(mark), c, 7.)
    } else {
        el().size(26., 26.)
            .radius(7.)
            .continuous_corners()
            .fill(c.panel.alpha(0.55))
            .border(1., c.edge_soft)
            .center()
            .child(mark)
    }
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
    let confirming_update = s.provider_confirm_update_id.as_deref() == Some(pid.as_str());
    let confirming_remove = s.provider_confirm_remove_id.as_deref() == Some(pid.as_str());
    let display_name = if provider.name.is_empty() {
        provider.instance_id.as_str()
    } else {
        provider.name.as_str()
    };
    let driver_label = provider_driver_label(&provider.driver);
    let role = provider_role_badge(s, provider);
    let (tone, readiness_label, _) = enabled_provider_readiness(provider, c);
    // Line 1: name, distinct driver (if renamed), version, and role badge (only when relevant).
    let mut title = row()
        .w_full().min_w(0.)
        .gap(6.)
        .items_center()
        .child(txt(display_name, LABEL, c.text).shrink().min_w(0.).truncate().help(display_name));
    if !driver_label.is_empty()
        && !display_name.eq_ignore_ascii_case(&driver_label)
        && !display_name.eq_ignore_ascii_case(&provider.driver)
    {
        title = title.child(txt(&driver_label, META, c.muted));
    }
    if let Some(ver) = provider.version.as_deref().filter(|v| !v.is_empty()) {
        title = title.child(txt(&format_version(ver), META, c.muted));
    }
    if let Some(badge) = role {
        title = title.child(render_role_badge(badge, &provider.instance_id, c));
    }

    // Line 2: readiness dot + status + optional auth account label.
    let mut status_line = row()
        .w_full().min_w(0.)
        .gap(6.)
        .items_center()
        .child(el().size(6., 6.).radius(3.).fill(tone).a11y_hidden())
        .child(txt(readiness_label, META, c.secondary));
    if provider.installed
        && provider.auth != "unauthenticated"
        && let Some(auth_label) = provider.auth_label.as_deref().filter(|a| !a.is_empty())
    {
        status_line = status_line.child(txt(auth_label, META, c.secondary).shrink().min_w(0.).truncate().help(auth_label));
    }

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
    let row_for_edit = provider.clone();
    controls = controls.child(super::ui::icon_button(
            format!("provider-configure-{}", provider.instance_id),
            if editing { &crate::icons::CHECK } else { &crate::icons::SETTINGS },
            &format!("{} {display_name}", if editing { "Done configuring" } else { "Configure" }),
            super::ui::IconState { on: editing, danger: false, disabled: false }, c,
        move |root: &mut S| write(root).toggle_provider_edit(row_for_edit.clone()),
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
        .child(
            row()
                .grow(1.)
                .shrink()
                .min_w(160.)
                .gap(10.)
                .items_center()
                .child(provider_brand_tile(provider, display_name, true, c))
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(title)
                        .child(status_line),
                ),
        )
        .child(controls);

    let mut card = col()
        .key(format!("provider-row-{}", provider.instance_id))
        .w_full()
        .px(12.)
        .py(9.)
        .gap(7.)
        .child(header);

    // Optional concise diagnostic / update-progress note (never duplicates Ready status).
    let note = if provider.update_active() {
        Some(
            provider
                .update
                .as_ref()
                .and_then(|u| u.message.as_deref())
                .filter(|m| !m.is_empty())
                .unwrap_or("Updating provider…")
                .to_owned(),
        )
    } else if provider.status != "ready"
        && let Some(msg) = provider.message.as_deref().filter(|m| !m.is_empty())
    {
        Some(msg.replace("T3 Code settings", "Tot settings"))
    } else if (provider.incompatible || (provider.behind_latest && !provider.can_update))
        && let Some(msg) = provider.version_message.as_deref().filter(|m| !m.is_empty())
    {
        Some(msg.to_owned())
    } else {
        None
    };
    if let Some(note_text) = note {
        card = card.child(
            el().w_full()
                .pl(38.)
                .child(txt(&note_text, META, c.secondary).w_full().wrap()),
        );
    }

    if provider.can_trigger_update() && !confirming_update {
        let pid_upd = pid.clone();
        let target_ver = provider
            .update_target_version()
            .map(|v| v.trim_start_matches('v').to_owned());
        let btn_label = target_ver
            .as_deref()
            .map(|v| format!("Update to {v}"))
            .unwrap_or_else(|| "Update…".into());
        let note = target_ver
            .as_deref()
            .map(|v| format!("Version {v} is ready to install on this host."))
            .unwrap_or_else(|| "A newer provider version is available.".into());
        card = card.child(
            el().w_full().pl(38.).child(well_box(
                row()
                    .w_full()
                    .flex_wrap()
                    .px(10.)
                    .py(7.)
                    .gap(10.)
                    .items_center()
                    .child(txt(&note, META, c.secondary).grow(1.).shrink().min_w(140.).wrap())
                    .child(primary_button(
                        format!("provider-update-{}", provider.instance_id),
                        &btn_label,
                        !scopes.can_t3_connect || busy,
                        c,
                        move |root: &mut S| {
                            write(root).provider_confirm_update_id = Some(pid_upd.clone());
                        },
                    )),
                c,
                8.,
            )),
        );
    }

    if editing {
        card = card.child(provider_edit_drawer(s, provider, role, scopes, busy, write, c));
    }

    if confirming_update && let Some(target_ver) = provider.update_target_version() {
        let pid_go = provider.instance_id.clone();
        let ver_go = target_ver.to_owned();
        card = card.child(confirm_bar(
            &format!("provider-update-confirm-{}", provider.instance_id),
            super::ui::ConfirmText {
                    prompt: &format!("Update {display_name} to {target_ver} on the Tot host?"),
                    confirm_label: "Update provider",
                    cancel_label: "Cancel",
                },
            false,
            busy,
            c,
            move |root: &mut S| write(root).provider_confirm_update_id = None,
            move |root: &mut S| {
                write(root).confirm_update_provider(pid_go.clone(), ver_go.clone());
            },
        ));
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
    let display_name = if provider.name.is_empty() {
        provider.instance_id.as_str()
    } else {
        provider.name.as_str()
    };
    let driver_label = provider_driver_label(&provider.driver);
    let role = provider_role_badge(s, provider);

    let mut title = row()
        .flex_wrap()
        .gap(6.)
        .items_center()
        .child(txt(display_name, LABEL, c.secondary));
    if !driver_label.is_empty()
        && !display_name.eq_ignore_ascii_case(&driver_label)
        && !display_name.eq_ignore_ascii_case(&provider.driver)
    {
        title = title.child(txt(&driver_label, META, c.muted));
    }
    if let Some(ver) = provider.version.as_deref().filter(|v| !v.is_empty()) {
        title = title.child(txt(&format_version(ver), META, c.muted));
    }
    if !provider.installed {
        title = title.child(txt("· Not installed", META, c.muted));
    }
    if let Some(badge) = role {
        title = title.child(render_role_badge(badge, &provider.instance_id, c));
    }

    let row_for_edit = provider.clone();
    let pid_toggle = pid.clone();
    let controls = row()
        .gap(6.)
        .items_center()
        .justify_end()
        .child(super::ui::icon_button(
            format!("provider-configure-{}", provider.instance_id),
            if editing { &crate::icons::CHECK } else { &crate::icons::SETTINGS },
            &format!("{} {display_name}", if editing { "Done configuring" } else { "Configure" }),
            super::ui::IconState { on: editing, danger: false, disabled: false }, c,
            move |root: &mut S| write(root).toggle_provider_edit(row_for_edit.clone()),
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
        .child(
            row()
                .grow(1.)
                .shrink()
                .min_w(160.)
                .gap(10.)
                .items_center()
                .child(provider_brand_tile(provider, display_name, false, c))
                .child(title.grow(1.).shrink().min_w(0.)),
        )
        .child(controls);

    let mut item = col()
        .key(format!("provider-row-{}", provider.instance_id))
        .w_full()
        .px(12.)
        .py(8.)
        .gap(7.)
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

fn labeled_field(label: &str, field: El, c: &ThemeColors) -> El {
    col()
        .w_full()
        .gap(4.)
        .child(txt(label, META, c.secondary))
        .child(field)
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
    let initial_name = if provider.name == provider.instance_id {
        ""
    } else {
        provider.name.as_str()
    };
    let cfg = provider.config.as_ref();
    let initial_binary = cfg.map(|x| x.binary_path.as_str()).unwrap_or("");
    let initial_home = cfg.map(|x| x.home_path.as_str()).unwrap_or("");
    let initial_args = cfg.map(|x| x.launch_args.as_str()).unwrap_or("");
    let dirty = s.provider_edit_name.text != initial_name
        || (scopes.can_host_control
            && (s.provider_edit_binary.text != initial_binary
                || s.provider_edit_home.text != initial_home
                || s.provider_edit_args.text != initial_args));

    // Identity facts that never appear on the row itself.
    let mut facts = vec![format!("Instance {id}")];
    let driver_label = provider_driver_label(&provider.driver);
    if !driver_label.is_empty() {
        facts.push(format!("{driver_label} driver"));
    }
    if let Some(method) = provider.installation_method.as_deref().filter(|m| !m.is_empty()) {
        facts.push(method.to_owned());
    }

    let mut drawer = col()
        .key(format!("provider-edit-panel-{id}"))
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(txt(&facts.join(" · "), META, c.muted).w_full().wrap())
        .child(labeled_field(
            "Name",
            input_field(
                format!("provider-edit-name-{id}"),
                &s.provider_edit_name,
                "Provider name",
                &provider.driver,
                c,
                move |root: &mut S| &mut write(root).provider_edit_name,
            ),
            c,
        ));

    if scopes.can_host_control {
        let bin_placeholder = driver_label.to_lowercase();
        drawer = drawer
            .child(labeled_field(
                "Binary path",
                input_field(
                    format!("provider-edit-binary-{id}"),
                    &s.provider_edit_binary,
                    "Binary path",
                    &bin_placeholder,
                    c,
                    move |root: &mut S| &mut write(root).provider_edit_binary,
                ),
                c,
            ))
            .child(labeled_field(
                "Home or config directory",
                input_field(
                    format!("provider-edit-home-{id}"),
                    &s.provider_edit_home,
                    "Home or config directory",
                    "Default",
                    c,
                    move |root: &mut S| &mut write(root).provider_edit_home,
                ),
                c,
            ))
            .child(labeled_field(
                "Launch arguments",
                input_field(
                    format!("provider-edit-args-{id}"),
                    &s.provider_edit_args,
                    "Launch arguments",
                    "None",
                    c,
                    move |root: &mut S| &mut write(root).provider_edit_args,
                ),
                c,
            ));
    } else {
        let or_default = |v: &str| if v.is_empty() { "Default".to_owned() } else { v.to_owned() };
        drawer = drawer.child(
            txt(
                &format!(
                    "Binary path: {} · Home directory: {}",
                    or_default(initial_binary),
                    or_default(initial_home)
                ),
                META,
                c.muted,
            )
            .w_full()
            .wrap(),
        );
    }

    let mut notes = Vec::new();
    if provider.enabled && provider.in_use {
        match role {
            Some(ProviderRoleBadge::LeadModel) => {
                notes.push(
                    "Used by Tot’s lead model. Choose another lead model above before turning it off."
                        .to_owned(),
                );
            }
            _ => {
                notes.push(
                    "Active in Tot’s current conversation or worker. Wait for it to finish before turning it off."
                        .to_owned(),
                );
            }
        }
    }
    if !scopes.can_host_control {
        notes.push("Paths change only from Tot on the host computer.".to_owned());
    }
    if provider.managed_by.is_some() {
        notes.push("This host runs an older Tot that still syncs this provider from T3 Code.".to_owned());
    }
    if provider.config.is_none() {
        notes.push("Built in. Saving creates this provider’s settings on the host.".to_owned());
    }
    if let Some(cfg) = cfg
        && (cfg.custom_models > 0 || !cfg.environment.is_empty())
    {
        let mut kept = Vec::new();
        if cfg.custom_models > 0 {
            kept.push(format!(
                "{} custom {}",
                cfg.custom_models,
                if cfg.custom_models == 1 { "model" } else { "models" }
            ));
        }
        if !cfg.environment.is_empty() {
            kept.push(format!("environment {}", cfg.environment.join(", ")));
        }
        notes.push(format!("{} stay unchanged.", kept.join(" · ")));
    }
    for note in &notes {
        drawer = drawer.child(txt(note, META, c.secondary).w_full().wrap());
    }

    // Footer: destructive / secondary actions sit apart from Save.
    let mut footer = row().w_full().flex_wrap().gap(8.).items_center();
    if !provider.enabled && provider.installed {
        let pid_apps = provider.instance_id.clone();
        footer = footer.child(secondary_button(
            format!("provider-open-apps-{id}"),
            "Extensions",
            false,
            false,
            c,
            move |root: &mut S| write(root).open_apps_for_provider(pid_apps.clone()),
        ));
    }
    if provider.is_removable(scopes.can_host_control) {
        let pid_rem = provider.instance_id.clone();
        let confirming_remove = s.provider_confirm_remove_id.as_deref() == Some(id);
        footer = footer.child(secondary_button(
            format!("provider-remove-{id}"),
            "Remove provider",
            confirming_remove,
            busy,
            c,
            move |root: &mut S| {
                write(root).provider_confirm_remove_id = Some(pid_rem.clone());
            },
        ));
    }
    let row_for_save = provider.clone();
    footer = footer.child(el().grow(1.)).child(primary_button(
        format!("provider-save-{id}"),
        "Save changes",
        !scopes.can_write_settings || busy || !dirty,
        c,
        move |root: &mut S| write(root).save_provider_edit(row_for_save.clone()),
    ));

    let drawer = drawer.child(footer);
    if provider.enabled {
        well_box(drawer, c, 8.)
    } else {
        drawer
            .fill(c.panel)
            .radius(8.)
            .continuous_corners()
            .border(1., c.edge_soft)
    }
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
        .px(12.)
        .py(10.)
        .gap(10.)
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
                    busy,
                    c,
                    move |root: &mut S| write(root).toggle_provider_add(),
                )),
        );

    if s.provider_add_open {
        let mut driver_picker = row().w_full().flex_wrap().gap(6.).items_center();
        for driver in &snapshot.drivers {
            let drv = driver.clone();
            let label = provider_driver_label(driver);
            let active = &s.provider_add_driver == driver;
            driver_picker = driver_picker.child(secondary_button(
                format!("provider-add-driver-{driver}"),
                &label,
                active,
                busy,
                c,
                move |root: &mut S| write(root).select_provider_add_driver(drv.clone()),
            ));
        }
        let id = s.provider_add_id();
        let can_submit = !busy && scopes.can_write_settings && id.is_ok();
        let validation = id.as_ref().err().map(|reason| {
            banner(reason, true, c).key("provider-add-validation")
        });

        add_card = add_card.child(well_box(
            col()
                .key("provider-add-form")
                .w_full()
                .padding(12.)
                .gap(10.)
                .child(labeled_field("Provider", driver_picker, c))
                .child(
                    row()
                        .w_full()
                        .flex_wrap()
                        .gap(8.)
                        .child(
                            col().w(200.).grow(1.).min_w(0.).child(labeled_field(
                                "Name",
                                input_field(
                                    "provider-add-display-name",
                                    &s.provider_add_display_name,
                                    "Provider name",
                                    "Display name (optional)",
                                    c,
                                    move |root: &mut S| &mut write(root).provider_add_display_name,
                                ).disabled(busy),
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
                                ).disabled(busy),
                                c,
                            )),
                        ),
                )
                .children(validation)
                .child(row().w_full().justify_end().child(primary_button(
                    "provider-add-submit",
                    "Add provider",
                    !can_submit,
                    c,
                    move |root: &mut S| write(root).submit_create_provider(),
                ))),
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
    let mut section = col()
        .w_full()
        .gap(8.)
        .child(txt("Models", SETTINGS_HEADING, c.text));

    let Some(lm) = &s.lead_model_data else {
        return section.child(settings_group(
            row()
                .w_full()
                .padding(12.)
                .child(txt(
                    if s.lead_model_load.is_pending() {
                        "Loading lead model…"
                    } else {
                        "Lead model status unavailable."
                    },
                    META,
                    c.secondary,
                )),
            c,
            10.,
        ));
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
    } else if !lm.is_coordinator_managed()
        && let Some(provider_name) = lead_provider_name
    {
        format!("{provider_name} · Leads Tot’s main conversation.")
    } else {
        "Leads Tot’s main conversation.".to_owned()
    };

    let brand_tile = well_box(
        el().size(30., 30.).center().child(
            super::ui::provider_brand_mark(active_driver, 16., c)
                .unwrap_or_else(|| rune::icon(&crate::icons::SPARK, 15.).color(c.secondary)),
        ),
        c,
        8.,
    );

    let model_button = |worker: bool, current_label: &str, active_driver: &str, picker_disabled: bool| {
        let open = if worker { s.worker_model_picker_open } else { s.lead_model_picker_open } && !picker_disabled;
        super::ui::inset_control(
            row()
                .key(if worker { "worker-model-picker-toggle" } else { "lead-model-picker-toggle" })
                .min_h(36.)
                .pl(10.)
                .pr(9.)
                .gap(7.)
                .items_center()
                .radius(8.)
                .continuous_corners(),
            open,
            picker_disabled,
            c,
        )
        .role("button")
        .expanded(open)
        .label(format!("{}: {current_label}", if worker { "Worker model" } else { "Lead model" }))
        .help(if worker { "Choose the default model for new workers" } else if picker_disabled { "The lead model can’t be changed right now." } else { "Choose Tot’s lead model" })
        .focusable(true)
        .disabled(picker_disabled)
        .cursor(if picker_disabled { rune::Cursor::Default } else { rune::Cursor::Pointer })
        .children(super::ui::provider_brand_mark(active_driver, 14., c))
        .child(
            txt(current_label, META_ON, if picker_disabled { c.muted } else { c.text })
                .max_lines(1)
                .shrink()
                .min_w(0.),
        )
        .child(
            rune::icon(if open { &crate::icons::CHEVRON_UP } else { &crate::icons::CHEVRON_DOWN }, 11.)
                .color(c.muted),
        )
        .on_press_tx(move |root: &mut S, tx| {
            let state = write(root);
            if worker { state.toggle_worker_model_picker(); } else { state.toggle_lead_model_picker(); }
            if state.lead_model_picker_open || state.worker_model_picker_open {
                tx.focus_when_shown("composer-model-search", true);
            }
        })
        .max_w(300.)
        .shrink()
        .min_w(0.)
    };

    let mut card = col()
        .key("lead-model-card")
        .w_full()
        .px(12.)
        .py(10.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .flex_wrap()
                .gap(10.)
                .items_center()
                .child(
                    row()
                        .grow(1.)
                        .shrink()
                        .min_w(160.)
                        .gap(10.)
                        .items_center()
                        .child(brand_tile)
                        .child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .gap(2.)
                                .child(txt("Main conversation", LABEL, c.text))
                                .child(txt(&subtitle, META, c.secondary).w_full().wrap()),
                        ),
                )
                .child(model_button(false, &current_label, active_driver, picker_disabled)),
        );

    if let Some((setting, value)) = lm.current_reasoning() {
        card = card.child(lead_reasoning(s, write, c, busy || locked_reason.is_some() || s.pending_model.is_some(), setting, value));
    }

    let worker = lm.worker_model.as_ref();
    let provider = worker.and_then(|m| ready.iter().find(|p| p.provider_instance_id == m.provider_id));
    let label = match worker {
        None if lm.worker_model_automatic => "Automatic".to_owned(),
        None => "Follow Tot".to_owned(),
        Some(m) => provider.and_then(|p| p.models.iter().find(|item| item.id == m.model_id))
            .map(|item| item.display_label().to_owned())
            .unwrap_or_else(|| format!("{} (unavailable)", m.model_id)),
    };
    card = card.child(
        row().w_full().pt(10.).gap(10.).items_center().flex_wrap()
            .border_sides([1., 0., 0., 0.], c.edge_soft)
            .child(col().grow(1.).shrink().min_w(160.).gap(2.)
                .child(txt("Worker model", LABEL, c.text))
                .child(txt("Default for new workers. Task and project choices take priority.", META, c.secondary).w_full().wrap()))
            .child(model_button(true, &label, provider.map_or("", |p| &p.driver_kind), s.worker_model_locked())),
    );
    section = section.child(settings_group(card, c, 10.));
    section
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
    col()
        .key("lead-reasoning-row")
        .w_full()
        .gap(8.)
        .pt(10.)
        .border_sides([1., 0., 0., 0.], c.edge_soft)
        .child(txt("Reasoning", LABEL, c.text))
        .child(track)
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
    let subtab_row = row().w_full().flex_wrap().gap(8.).items_center().justify_between()
        .child(tabs)
        .child(super::ui::refresh_button(
            "apps-refresh",
            match s.apps_subtab {
                AppsSubTab::ProviderApps => "Refresh provider extensions",
                AppsSubTab::DirectConnections => "Refresh MCP servers",
            },
            loading || busy, c,
            move |root: &mut S| write(root).request_apps_load(),
        ));

    body = body.child(subtab_row);
    if !can_write {
        body = body.child(super::ui::permission_note(
            "This connection can view extensions. Use a connection with full control to make changes.",
            c,
        ));
    }

    match s.apps_subtab {
        AppsSubTab::ProviderApps => {
            body = body.child(txt(
                "Manage extensions through the account or profile that supplies them. Changes here affect only the selected provider profile.",
                BODY, c.secondary,
            ).w_full().wrap());
            if let Some(providers) = &s.providers_data
                && providers.available && !providers.providers.is_empty()
            {
                let mut picker = row().w_full().flex_wrap().gap(6.).items_center();
                for p in &providers.providers {
                    let id = p.instance_id.clone();
                    let selected = s.apps_provider_id.as_deref() == Some(p.instance_id.as_str());
                    picker = picker.child(secondary_button(
                        format!("apps-provider-{}", p.instance_id),
                        if p.name.is_empty() { &p.instance_id } else { &p.name },
                        selected,
                        busy,
                        c,
                        move |root: &mut S| write(root).select_apps_provider(id.clone()),
                    ));
                }
                body = body.child(col().w_full().gap(6.)
                    .child(txt("Provider profile", SETTINGS_HEADING, c.text).role("heading").level(2))
                    .child(picker));
            }

            if let Some(view) = s.plugins_data.as_ref().filter(|view|
                s.apps_provider_id.as_deref() == Some(view.instance_id.as_str())
            ) {
                if !view.notice.is_empty() {
                    body = body.child(super::ui::permission_note(&view.notice, c));
                }
                if view.entries.is_empty() {
                    body = body.child(settings_group(
                        col()
                            .w_full()
                            .padding(14.)
                            .gap(4.)
                            .child(txt("No extensions reported", LABEL, c.text))
                            .child(txt("This provider profile has not reported any supported extensions.", META, c.secondary).w_full().wrap()),
                        c,
                        10.,
                    ));
                } else {
                    let mut list = col().key("plugins-list").w_full();
                    for (index, entry) in view.entries.iter().enumerate() {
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
                        let item = row()
                                .key(format!("plugin-row-{}", entry.id))
                                .w_full()
                                .px(14.)
                                .py(12.)
                                .gap(10.)
                                .flex_wrap()
                                .items_center()
                                .child(
                                    col()
                                        .w(220.)
                                        .grow(1.)
                                        .shrink()
                                        .min_w(0.)
                                        .gap(2.)
                                        .child(
                                            txt(name, LABEL, c.text).w_full().wrap(),
                                        )
                                        .child(
                                            row()
                                                .flex_wrap()
                                                .gap(6.)
                                                .items_center()
                                                .child(badge_pill(&entry.kind, c.pill, c.secondary))
                                                .child(badge_pill(&entry.state, c.pill, c.muted)),
                                        )
                                        .children((!description.is_empty()).then(||
                                            txt(description, META, c.secondary).w_full().wrap())),
                                )
                                .child(actions);
                        list = list.child(if index > 0 { item.border_sides([1., 0., 0., 0.], c.edge_soft) } else { item });
                    }
                    body = body.child(settings_group(list, c, 12.));
                }
            } else if loading || busy {
                body = body.child(super::ui::permission_note("Loading provider extensions…", c));
            } else {
                body = body.child(settings_group(
                    col()
                        .w_full()
                        .padding(14.)
                        .child(txt(
                            if s.apps_provider_id.is_some() {
                                "Extensions are not available for this profile. Try Refresh."
                            } else {
                                "Connect a provider in Providers to see its extensions here."
                            },
                            META,
                            c.secondary,
                        ).w_full().wrap()),
                    c,
                    10.,
                ));
            }
        }
        AppsSubTab::DirectConnections => {
            body = body.child(
                txt("Connect tools directly to Tot. Adding a server does not give it to every agent: choose which conversations or work sessions can use it.", BODY, c.secondary)
                    .w_full().wrap(),
            );
            if let Some(view) = &s.app_connections_data {
                if let Some(err) = &view.session_error {
                    body = body.child(banner(err, true, c));
                }
                body = body.child(
                    txt("Your servers", SETTINGS_HEADING, c.text).role("heading").level(2),
                );
                if view.connections.is_empty() {
                    body = body.child(settings_group(
                        col().w_full().padding(14.).gap(4.)
                            .child(txt("No MCP servers added", LABEL, c.text))
                            .child(txt("Add an HTTPS server or choose a trusted server discovered on this host.", META, c.secondary).w_full().wrap()),
                        c,
                        10.,
                    ));
                }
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
                        .padding(12.)
                        .gap(8.)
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
                                                .child(badge_pill(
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
                        card = card
                            .child(divider(c))
                            .child(txt("Session access", LABEL, c.text));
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

                    body = body.child(settings_group(card, c, 10.));
                }
            } else {
                body = body.child(super::ui::permission_note(
                    if loading || busy { "Loading MCP servers…" } else { "MCP servers could not be loaded. Try Refresh." },
                    c,
                ));
            }
            if let Some(view) = &s.app_connections_data
                && !view.discovered.is_empty() && s.client.is_loopback()
            {
                let mut found = col().w_full().padding(12.).gap(10.)
                    .child(txt("Discovered on this host", SETTINGS_HEADING, c.text).role("heading").level(2))
                    .child(txt("Only enable servers you trust. Local commands run as your host account.", META, c.secondary).w_full().wrap());
                for server in &view.discovered {
                    let id = server.id.clone();
                    found = found.child(row().w_full().gap(10.).items_center()
                        .flex_wrap()
                        .child(col().w(190.).grow(1.).shrink().min_w(0.).gap(2.)
                            .child(txt(&server.name, LABEL, c.text).w_full().wrap())
                            .child(txt(&format!("{} · {}", server.source, server.detail), META, c.secondary).w_full().wrap()))
                        .child(secondary_button(format!("mcp-found-{id}"),
                            if server.local { "Run and enable" } else { "Enable" }, false,
                            !can_write || busy || !server.available, c,
                            move |root: &mut S| write(root).connect_app_connection(id.clone()))));
                }
                body = body.child(settings_group(found, c, 10.));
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
                body = body.child(settings_group(
                    col().w_full().padding(12.).gap(10.)
                        .child(row().w_full().flex_wrap().justify_between().items_center().gap(8.)
                            .child(txt("Add an MCP server", SETTINGS_HEADING, c.text).role("heading").level(2))
                            .child(transport))
                        .child(input_field("app-conn-name", &s.app_conn_name, "Server name", "Server name", c,
                            move |root: &mut S| &mut write(root).app_conn_name))
                        .child(input_field("app-conn-url", &s.app_conn_url,
                            if local { "Command and arguments" } else { "MCP HTTPS address" },
                            if local { r#"["my-server", "--stdio"]"# } else { "https://service.example/mcp" }, c,
                            move |root: &mut S| &mut write(root).app_conn_url))
                        .child(txt(if local {
                            "Paste an executable, JSON array or command and args object. Only run trusted software. Commands run with your host account. Keep secrets out of arguments."
                        } else if s.client.is_loopback() {
                            "Use a Streamable HTTP endpoint. Connect to sign in, then grant access by session."
                        } else { "Use an HTTPS endpoint here. Add local commands from the host desktop." },
                            META, c.secondary).w_full().wrap())
                        .child(row().w_full().justify_end().child(primary_button("app-conn-add", "Add server",
                            busy || s.app_conn_name.text.trim().is_empty() || !valid,
                            c, move |root: &mut S| write(root).submit_create_app_connection()))),
                    c, 10.,
                ));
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

    let title = |label: &str| txt(label, SETTINGS_HEADING, c.text).role("heading").level(2);
    let detail = |message: &str| txt(message, BODY, c.secondary).w_full().wrap();
    body = body.child(
        col().w_full().gap(8.)
            .child(title("On this device"))
            .child(settings_group(
                col().w_full().padding(14.).gap(5.)
                    .child(row().w_full().flex_wrap().items_center().gap(8.)
                        .child(txt("Built-in browser", LABEL, c.text).grow(1.))
                        .child(badge_pill(
                            status_badge,
                            if is_ok { c.working_bg } else { c.paused_bg },
                            if is_ok { c.working } else { c.paused },
                        )))
                    .child(detail(&status_detail)),
                c,
                10.,
            )),
    );

    if is_ok {
        body = body.child(
            col().w_full().gap(8.)
                .child(title("Privacy and sign-in"))
                .child(settings_group(
                    col().w_full().padding(14.).gap(10.)
                        .child(col().w_full().gap(4.)
                            .child(txt("Sign in privately", LABEL, c.text))
                            .child(detail("Choose “Sign in privately” from the browser menu before typing credentials. Tot’s tools cannot interact with the tab until you end private sign-in.")))
                        .child(divider(c))
                        .child(col().w_full().gap(4.)
                            .child(txt("Shared browser session", LABEL, c.text))
                            .child(detail("Regular tabs share a sign-in profile on this device.")))
                        .child(divider(c))
                        .child(col().w_full().gap(4.)
                            .child(txt("Passkeys and autofill", LABEL, c.text))
                            .child(detail(sign_in_detail))),
                    c,
                    10.,
                )),
        );
    }

    body
}
