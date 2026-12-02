//! Integrations settings pages: Providers, Apps & connections, and Browser.

use super::DesktopSurfacesState;
use super::models::{AppsSubTab, provider_driver_label, valid_https_url};
use super::ui::{
    BODY, LABEL, META, SECTION_TITLE, badge_pill, banner, card_box, confirm_bar,
    external_url_button, input_field, primary_button, secondary_button, toggle_pill, txt, well_box,
};
use crate::appearance::ThemeColors;
use crate::browser::Capability;
use rune::{El, col, el, row};

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

pub fn settings_providers_body<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    mut body: El,
) -> El {
    let scopes = s.client.scopes();
    let busy = s.providers_load.is_pending()
        || s.lead_model_load.is_pending()
        || s.mutation.is_pending();

    // 1. Lead model section (matches web Settings -> Providers -> Model)
    body = body.child(lead_model_section(s, write, c, s.mutation.is_pending()));

    body = body.child(
        row()
            .w_full()
            .gap(8.)
            .items_center()
            .child(txt("PROVIDERS", SECTION_TITLE, c.muted))
            .child(el().grow(1.))
            .child(secondary_button(
                "providers-check".into(),
                if busy { "Checking…" } else { "Check for updates" },
                false,
                !scopes.can_write_settings || busy,
                c,
                move |root: &mut S| write(root).trigger_check_providers(),
            ))
            .child(secondary_button(
                "providers-refresh".into(),
                "Refresh",
                false,
                busy,
                c,
                move |root: &mut S| {
                    let st = write(root);
                    st.request_providers_load();
                    st.request_lead_model_load();
                },
            )),
    );

    if let Some(snapshot) = &s.providers_data {
        if !snapshot.available {
            body = body.child(banner(
                snapshot
                    .reason
                    .as_deref()
                    .unwrap_or("Provider catalog is currently unavailable on this host."),
                true,
                c,
            ));
            return body;
        }
        if let Some(err) = &snapshot.refresh_error {
            body = body.child(banner(err, true, c));
        }

        // Automatic update checks toggle
        let update_checks = snapshot.update_checks;
        body = body.child(card_box(
            row()
                .w_full()
                .padding(12.)
                .gap(10.)
                .items_center()
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(txt("Check for provider updates", LABEL, c.text))
                        .child(txt(
                            "Periodically check whether newer provider CLIs are available.",
                            META,
                            c.secondary,
                        )),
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
                )),
            c,
            10.,
        ));

        let mut list = col().w_full().gap(8.);
        for provider in &snapshot.providers {
            let pid = provider.instance_id.clone();
            let pid_toggle = pid.clone();
            let pid_apps = pid.clone();
            let enabled = provider.enabled;
            let confirming_update =
                s.provider_confirm_update_id.as_deref() == Some(pid.as_str());
            let confirming_remove =
                s.provider_confirm_remove_id.as_deref() == Some(pid.as_str());

            let status_bg = match provider.status.as_str() {
                "ready" => c.working_bg,
                "warning" => c.paused_bg,
                "error" => c.waiting_bg,
                _ => c.pill,
            };
            let status_fg = match provider.status.as_str() {
                "ready" => c.working,
                "warning" => c.paused,
                "error" => c.waiting,
                _ => c.muted,
            };

            let mut title_row = row()
                .gap(6.)
                .items_center()
                .child(txt(
                    if provider.name.is_empty() {
                        &provider.instance_id
                    } else {
                        &provider.name
                    },
                    LABEL,
                    c.text,
                ))
                .child(badge_pill(&provider.driver, c.pill, c.secondary))
                .child(badge_pill(&provider.status, status_bg, status_fg));
            if let Some(ver) = &provider.version {
                title_row = title_row.child(badge_pill(ver, c.pill, c.muted));
            }
            if provider.in_use {
                title_row = title_row.child(badge_pill("In use", c.working_bg, c.working));
            }

            let mut subtitle_parts = Vec::new();
            if let Some(auth_label) = &provider.auth_label {
                subtitle_parts.push(auth_label.clone());
            } else if !provider.auth.is_empty() {
                subtitle_parts.push(provider.auth.clone());
            }
            if let Some(msg) = &provider.message {
                subtitle_parts.push(msg.clone());
            }

            let mut controls = row().gap(6.).items_center();
            let editing = s.provider_editing_id.as_deref() == Some(pid.as_str());
            let row_for_edit = provider.clone();
            controls = controls.child(secondary_button(
                format!("provider-configure-{}", provider.instance_id),
                if editing { "Close" } else { "Configure" },
                editing,
                false,
                c,
                move |root: &mut S| write(root).toggle_provider_edit(row_for_edit.clone()),
            ));
            controls = controls.child(secondary_button(
                format!("provider-open-apps-{}", provider.instance_id),
                "Apps",
                false,
                !provider.installed,
                c,
                move |root: &mut S| write(root).open_apps_for_provider(pid_apps.clone()),
            ));
            if provider.can_trigger_update() {
                let pid_upd = pid.clone();
                controls = controls.child(secondary_button(
                    format!("provider-update-{}", provider.instance_id),
                    "Update…",
                    confirming_update,
                    !scopes.can_t3_connect || busy,
                    c,
                    move |root: &mut S| {
                        write(root).provider_confirm_update_id = Some(pid_upd.clone());
                    },
                ));
            }
            if provider.is_removable(scopes.can_host_control) {
                let pid_rem = pid.clone();
                controls = controls.child(secondary_button(
                    format!("provider-remove-{}", provider.instance_id),
                    "Remove",
                    confirming_remove,
                    busy,
                    c,
                    move |root: &mut S| {
                        write(root).provider_confirm_remove_id = Some(pid_rem.clone());
                    },
                ));
            }
            controls = controls.child(toggle_pill(
                format!("provider-enable-{}", provider.instance_id),
                "Enable provider",
                enabled,
                !scopes.can_write_settings || busy || (enabled && provider.in_use),
                c,
                move |root: &mut S| write(root).set_provider_enabled(pid_toggle.clone(), !enabled),
            ));

            let mut card = col()
                .key(format!("provider-row-{}", provider.instance_id))
                .w_full()
                .padding(12.)
                .gap(8.)
                .child(
                    row()
                        .w_full()
                        .gap(10.)
                        .items_center()
                        .child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .gap(2.)
                                .child(title_row)
                                .child(
                                    txt(&subtitle_parts.join(" · "), META, c.secondary)
                                        .w_full()
                                        .wrap(),
                                ),
                        )
                        .child(controls),
                );

            if editing {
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

                let mut drawer = col()
                    .key(format!("provider-edit-panel-{}", provider.instance_id))
                    .w_full()
                    .padding(10.)
                    .gap(8.)
                    .child(
                        row()
                            .w_full()
                            .gap(10.)
                            .items_center()
                            .child(txt(
                                &format!("Instance: {}", provider.instance_id),
                                META,
                                c.muted,
                            ))
                            .child(el().grow(1.))
                            .child(txt(
                                provider.installation_method.as_deref().unwrap_or(""),
                                META,
                                c.muted,
                            )),
                    )
                    .child(
                        col()
                            .w_full()
                            .gap(4.)
                            .child(txt("Name", META, c.secondary))
                            .child(input_field(
                                format!("provider-edit-name-{}", provider.instance_id),
                                &s.provider_edit_name,
                                "Provider name",
                                &provider.driver,
                                c,
                                move |root: &mut S| &mut write(root).provider_edit_name,
                            )),
                    );

                if scopes.can_host_control {
                    let bin_placeholder = provider_driver_label(&provider.driver).to_lowercase();
                    drawer = drawer
                        .child(
                            col()
                                .w_full()
                                .gap(4.)
                                .child(txt("Binary path", META, c.secondary))
                                .child(input_field(
                                    format!("provider-edit-binary-{}", provider.instance_id),
                                    &s.provider_edit_binary,
                                    "Binary path",
                                    &bin_placeholder,
                                    c,
                                    move |root: &mut S| &mut write(root).provider_edit_binary,
                                )),
                        )
                        .child(
                            col()
                                .w_full()
                                .gap(4.)
                                .child(txt("Home or config directory", META, c.secondary))
                                .child(input_field(
                                    format!("provider-edit-home-{}", provider.instance_id),
                                    &s.provider_edit_home,
                                    "Home or config directory",
                                    "Default",
                                    c,
                                    move |root: &mut S| &mut write(root).provider_edit_home,
                                )),
                        )
                        .child(
                            col()
                                .w_full()
                                .gap(4.)
                                .child(txt("Launch arguments", META, c.secondary))
                                .child(input_field(
                                    format!("provider-edit-args-{}", provider.instance_id),
                                    &s.provider_edit_args,
                                    "Launch arguments",
                                    "None",
                                    c,
                                    move |root: &mut S| &mut write(root).provider_edit_args,
                                )),
                        );
                } else {
                    drawer = drawer
                        .child(
                            txt(
                                &format!(
                                    "Binary path: {} · Home directory: {}",
                                    if initial_binary.is_empty() {
                                        "Default"
                                    } else {
                                        initial_binary
                                    },
                                    if initial_home.is_empty() {
                                        "Default"
                                    } else {
                                        initial_home
                                    }
                                ),
                                META,
                                c.muted,
                            )
                            .w_full()
                            .wrap(),
                        )
                        .child(
                            txt(
                                "Paths change only from Tot on the host computer.",
                                META,
                                c.secondary,
                            )
                            .w_full()
                            .wrap(),
                        );
                }

                if provider.managed_by.is_some() {
                    drawer = drawer.child(
                        txt(
                            "This host runs an older Tot that still syncs this provider from T3 Code.",
                            META,
                            c.muted,
                        )
                        .w_full()
                        .wrap(),
                    );
                }
                if provider.config.is_none() {
                    drawer = drawer.child(
                        txt(
                            "Built in. Saving creates this provider’s settings on the host.",
                            META,
                            c.muted,
                        )
                        .w_full()
                        .wrap(),
                    );
                }
                if let Some(cfg) = cfg
                    && (cfg.custom_models > 0 || !cfg.environment.is_empty())
                {
                    let mut notes = Vec::new();
                    if cfg.custom_models > 0 {
                        notes.push(format!(
                            "{} custom {}",
                            cfg.custom_models,
                            if cfg.custom_models == 1 {
                                "model"
                            } else {
                                "models"
                            }
                        ));
                    }
                    if !cfg.environment.is_empty() {
                        notes.push(format!("environment {}", cfg.environment.join(", ")));
                    }
                    drawer = drawer.child(
                        txt(
                            &format!("{} stay unchanged.", notes.join(" · ")),
                            META,
                            c.muted,
                        )
                        .w_full()
                        .wrap(),
                    );
                }

                let row_for_save = provider.clone();
                drawer = drawer.child(
                    row()
                        .w_full()
                        .gap(8.)
                        .justify_end()
                        .child(primary_button(
                            format!("provider-save-{}", provider.instance_id),
                            "Save changes",
                            !scopes.can_write_settings || busy || !dirty,
                            c,
                            move |root: &mut S| write(root).save_provider_edit(row_for_save.clone()),
                        )),
                );
                card = card.child(well_box(drawer, c, 8.));
            }

            if confirming_update && let Some(target_ver) = provider.update_target_version() {
                let pid_go = provider.instance_id.clone();
                let ver_go = target_ver.to_owned();
                card = card.child(confirm_bar(
                    &format!("provider-update-confirm-{}", provider.instance_id),
                    &format!(
                        "Update {} to {} on the Tot host?",
                        provider.name, target_ver
                    ),
                    "Update provider",
                    "Cancel",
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
                    &format!(
                        "Remove \"{}\"'s settings from the host? Its login stays.",
                        provider.name
                    ),
                    "Remove",
                    "Keep",
                    true,
                    busy,
                    c,
                    move |root: &mut S| write(root).provider_confirm_remove_id = None,
                    move |root: &mut S| write(root).confirm_remove_provider(pid_go.clone()),
                ));
            }

            list = list.child(card_box(card, c, 10.));
        }
        body = body.child(list);

        // Data-backed provider creation (host-local only, matching web `local && view.drivers.length > 0`)
        if scopes.can_host_control && !snapshot.drivers.is_empty() {
            let mut add_card = col()
                .key("provider-add-card")
                .w_full()
                .padding(12.)
                .gap(10.)
                .child(
                    row()
                        .w_full()
                        .gap(10.)
                        .items_center()
                        .child(
                            col()
                                .grow(1.)
                                .shrink()
                                .min_w(0.)
                                .gap(2.)
                                .child(txt("Add a provider", LABEL, c.text))
                                .child(
                                    txt(
                                        "Another instance of a supported provider, such as a second account home.",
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
                let selected_driver = if !s.provider_add_driver.is_empty() {
                    s.provider_add_driver.as_str()
                } else {
                    snapshot.drivers.first().map(String::as_str).unwrap_or("")
                };
                let mut driver_picker = row().w_full().gap(6.).items_center();
                for driver in &snapshot.drivers {
                    let drv = driver.clone();
                    let label = provider_driver_label(driver);
                    let active = selected_driver == driver.as_str();
                    driver_picker = driver_picker.child(secondary_button(
                        format!("provider-add-driver-{driver}"),
                        &label,
                        active,
                        busy,
                        c,
                        move |root: &mut S| write(root).select_provider_add_driver(drv.clone()),
                    ));
                }
                let id_placeholder = if selected_driver.is_empty() {
                    "provider_work".to_owned()
                } else {
                    format!("{selected_driver}_work")
                };
                let can_submit = !busy
                    && scopes.can_write_settings
                    && !selected_driver.is_empty()
                    && !s.provider_add_instance_id.text.trim().is_empty();

                add_card = add_card.child(well_box(
                    col()
                        .key("provider-add-form")
                        .w_full()
                        .padding(10.)
                        .gap(8.)
                        .child(txt("Provider", META, c.secondary))
                        .child(driver_picker)
                        .child(
                            row()
                                .w_full()
                                .gap(8.)
                                .items_center()
                                .child(input_field(
                                    "provider-add-instance-id",
                                    &s.provider_add_instance_id,
                                    "Instance ID",
                                    &id_placeholder,
                                    c,
                                    move |root: &mut S| &mut write(root).provider_add_instance_id,
                                ))
                                .child(input_field(
                                    "provider-add-display-name",
                                    &s.provider_add_display_name,
                                    "Provider name",
                                    "Display name (optional)",
                                    c,
                                    move |root: &mut S| &mut write(root).provider_add_display_name,
                                ))
                                .child(primary_button(
                                    "provider-add-submit",
                                    "Add provider",
                                    !can_submit,
                                    c,
                                    move |root: &mut S| write(root).submit_create_provider(),
                                )),
                        ),
                    c,
                    8.,
                ));
            }

            body = body.child(card_box(add_card, c, 10.));
        }
    } else if busy {
        body = body.child(txt("Loading providers…", BODY, c.secondary));
    }

    body
}

fn lead_model_section<S: 'static>(
    s: &DesktopSurfacesState,
    write: fn(&mut S) -> &mut DesktopSurfacesState,
    c: &ThemeColors,
    busy: bool,
) -> El {
    let can_write = s.client.scopes().can_write_settings;
    let mut section = col()
        .w_full()
        .gap(8.)
        .child(txt("MODEL", SECTION_TITLE, c.muted));

    let Some(lm) = &s.lead_model_data else {
        return section.child(card_box(
            row()
                .w_full()
                .padding(12.)
                .child(txt(
                    if busy {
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
    let current_label = if lm.is_coordinator_managed() {
        if lm.coordinator_backend.as_deref() == Some("paused") {
            "Coordinator paused".to_owned()
        } else {
            lm.coordinator_selection_label
                .clone()
                .unwrap_or_else(|| "Coordinator choice required".into())
        }
    } else if let Some(sel) = &lm.selection {
        let matched = ready
            .iter()
            .find(|p| p.provider_instance_id == sel.provider_id)
            .and_then(|p| p.models.iter().find(|m| m.id == sel.model_id));
        if let Some(m) = matched {
            m.display_label().to_owned()
        } else {
            let title = if sel.model_title.is_empty() {
                &sel.model_id
            } else {
                &sel.model_title
            };
            format!("{title} (unavailable)")
        }
    } else if !ready.is_empty() {
        "Choose a model".to_owned()
    } else {
        "No ready models in Tot".to_owned()
    };

    let locked_reason = if lm.is_coordinator_managed() {
        Some("Managed by the Tot coordinator in Host & devices.")
    } else if lm.active_work {
        Some("Locked while work is running. Finish or reconcile the current work first.")
    } else if !can_write {
        Some("Changing the lead model requires settings:write access.")
    } else {
        None
    };

    let picker_disabled = busy || locked_reason.is_some() || ready.is_empty();

    let mut card = col()
        .key("lead-model-card")
        .w_full()
        .padding(12.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .gap(10.)
                .items_center()
                .child(
                    col()
                        .grow(1.)
                        .shrink()
                        .min_w(0.)
                        .gap(2.)
                        .child(txt("Lead model", LABEL, c.text))
                        .child(
                            txt(
                                locked_reason
                                    .unwrap_or("Model that leads Tot’s main conversation."),
                                META,
                                c.secondary,
                            )
                            .w_full()
                            .wrap(),
                        ),
                )
                .child(secondary_button(
                    "lead-model-picker-toggle".into(),
                    &current_label,
                    s.lead_model_picker_open,
                    picker_disabled,
                    c,
                    move |root: &mut S| write(root).toggle_lead_model_picker(),
                )),
        );

    if s.lead_model_picker_open && !picker_disabled {
        let query = s.lead_model_search.text.trim().to_lowercase();
        let mut picker_box = col()
            .key("lead-model-picker-list")
            .w_full()
            .padding(10.)
            .gap(8.)
            .child(input_field(
                "lead-model-search",
                &s.lead_model_search,
                "Find a model",
                "Filter models…",
                c,
                move |root: &mut S| &mut write(root).lead_model_search,
            ));

        let mut any_opt = false;
        for provider in &ready {
            let matching: Vec<_> = provider
                .models
                .iter()
                .filter(|m| {
                    query.is_empty()
                        || m.id.to_lowercase().contains(&query)
                        || m.display_label().to_lowercase().contains(&query)
                        || provider.title().to_lowercase().contains(&query)
                        || provider.driver_kind.to_lowercase().contains(&query)
                })
                .collect();
            if matching.is_empty() {
                continue;
            }
            any_opt = true;
            let mut group = col()
                .w_full()
                .gap(4.)
                .child(txt(provider.title(), META, c.muted));
            let mut chips = row().w_full().gap(6.).items_center();
            for model in matching {
                let is_current = lm.selection.as_ref().is_some_and(|sel| {
                    sel.provider_id == provider.provider_instance_id && sel.model_id == model.id
                });
                let pid = provider.provider_instance_id.clone();
                let mid = model.id.clone();
                let lbl = model.display_label().to_owned();
                let lbl_click = lbl.clone();
                chips = chips.child(secondary_button(
                    format!("lead-model-opt-{}-{}", provider.provider_instance_id, model.id),
                    &lbl,
                    is_current,
                    busy,
                    c,
                    move |root: &mut S| {
                        write(root).choose_lead_model(pid.clone(), mid.clone(), lbl_click.clone());
                    },
                ));
            }
            group = group.child(chips);
            picker_box = picker_box.child(group);
        }
        if !any_opt {
            picker_box = picker_box.child(txt("No models found.", META, c.muted));
        }
        card = card.child(well_box(picker_box, c, 8.));
    }

    section = section.child(card_box(card, c, 10.));
    section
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
    let busy = s.apps_load.is_pending() || s.plugins_load.is_pending() || s.mutation.is_pending();

    let subtab_row = row()
        .w_full()
        .gap(8.)
        .items_center()
        .child(secondary_button(
            "apps-subtab-provider".into(),
            "Provider apps",
            s.apps_subtab == AppsSubTab::ProviderApps,
            false,
            c,
            move |root: &mut S| write(root).set_apps_subtab(AppsSubTab::ProviderApps),
        ))
        .child(secondary_button(
            "apps-subtab-direct".into(),
            "Direct connections",
            s.apps_subtab == AppsSubTab::DirectConnections,
            false,
            c,
            move |root: &mut S| write(root).set_apps_subtab(AppsSubTab::DirectConnections),
        ))
        .child(el().grow(1.))
        .child(secondary_button(
            "apps-refresh".into(),
            if busy { "Loading…" } else { "Refresh" },
            false,
            busy,
            c,
            move |root: &mut S| write(root).request_apps_load(),
        ));

    body = body.child(subtab_row);

    match s.apps_subtab {
        AppsSubTab::ProviderApps => {
            if let Some(providers) = &s.providers_data
                && !providers.providers.is_empty()
            {
                let mut picker = row().w_full().gap(6.).items_center();
                for p in &providers.providers {
                    let id = p.instance_id.clone();
                    let selected = s.apps_provider_id.as_deref() == Some(p.instance_id.as_str());
                    picker = picker.child(secondary_button(
                        format!("apps-provider-{}", p.instance_id),
                        if p.name.is_empty() { &p.instance_id } else { &p.name },
                        selected,
                        false,
                        c,
                        move |root: &mut S| write(root).select_apps_provider(id.clone()),
                    ));
                }
                body = body.child(picker);
            }

            if let Some(view) = &s.plugins_data {
                if !view.notice.is_empty() {
                    body = body.child(banner(&view.notice, false, c));
                }
                if view.entries.is_empty() {
                    body = body.child(card_box(
                        col()
                            .w_full()
                            .padding(14.)
                            .child(txt("No provider apps or plugins reported.", META, c.secondary)),
                        c,
                        10.,
                    ));
                } else {
                    let mut list = col().w_full().gap(8.);
                    for entry in &view.entries {
                        let name = entry.name.as_deref().unwrap_or(&entry.id);
                        let mut actions = row().gap(6.).items_center();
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
                        list = list.child(card_box(
                            row()
                                .key(format!("plugin-row-{}", entry.id))
                                .w_full()
                                .padding(12.)
                                .gap(10.)
                                .items_center()
                                .child(
                                    col()
                                        .grow(1.)
                                        .shrink()
                                        .min_w(0.)
                                        .gap(2.)
                                        .child(
                                            row()
                                                .gap(6.)
                                                .items_center()
                                                .child(txt(name, LABEL, c.text))
                                                .child(badge_pill(&entry.kind, c.pill, c.secondary))
                                                .child(badge_pill(&entry.state, c.pill, c.muted)),
                                        )
                                        .child(
                                            txt(
                                                entry.description.as_deref().unwrap_or(""),
                                                META,
                                                c.secondary,
                                            )
                                            .w_full()
                                            .wrap(),
                                        ),
                                )
                                .child(actions),
                            c,
                            10.,
                        ));
                    }
                    body = body.child(list);
                }
            } else if busy {
                body = body.child(txt("Loading provider apps…", BODY, c.secondary));
            } else {
                body = body.child(card_box(
                    col()
                        .w_full()
                        .padding(14.)
                        .child(txt(
                            "Select a provider above to inspect its apps and plugins.",
                            META,
                            c.secondary,
                        )),
                    c,
                    10.,
                ));
            }
        }
        AppsSubTab::DirectConnections => {
            body = body.child(txt(
                "Connect an HTTPS MCP service directly to Tot and choose which conversations can use it.",
                META,
                c.secondary,
            ));

            // Add custom service form
            let url_ok = valid_https_url(&s.app_conn_url.text).is_some();
            body = body.child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(8.)
                    .child(txt("CONNECT A CUSTOM SERVICE", SECTION_TITLE, c.muted))
                    .child(
                        row()
                            .w_full()
                            .gap(8.)
                            .items_center()
                            .child(input_field(
                                "app-conn-name",
                                &s.app_conn_name,
                                "Service name",
                                "Service name",
                                c,
                                move |root: &mut S| &mut write(root).app_conn_name,
                            ))
                            .child(input_field(
                                "app-conn-url",
                                &s.app_conn_url,
                                "MCP HTTPS address",
                                "https://service.example/mcp",
                                c,
                                move |root: &mut S| &mut write(root).app_conn_url,
                            ))
                            .child(primary_button(
                                "app-conn-add",
                                "Add service",
                                !can_write
                                    || busy
                                    || s.app_conn_name.text.trim().is_empty()
                                    || !url_ok,
                                c,
                                move |root: &mut S| write(root).submit_create_app_connection(),
                            )),
                    ),
                c,
                10.,
            ));

            if let Some(view) = &s.app_connections_data {
                if let Some(err) = &view.session_error {
                    body = body.child(banner(err, true, c));
                }
                for conn in &view.connections {
                    let cid = conn.id.clone();
                    let cid_connect = cid.clone();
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
                                .child(
                                    col()
                                        .grow(1.)
                                        .shrink()
                                        .min_w(0.)
                                        .gap(2.)
                                        .child(
                                            row()
                                                .gap(6.)
                                                .items_center()
                                                .child(txt(&conn.name, LABEL, c.text))
                                                .child(badge_pill(&conn.status, c.pill, c.secondary)),
                                        )
                                        .child(txt(&conn.detail, META, c.secondary).w_full().wrap()),
                                )
                                .child(secondary_button(
                                    format!("app-conn-connect-{}", conn.id),
                                    if conn.status == "disconnected" {
                                        "Connect"
                                    } else {
                                        "Reconnect"
                                    },
                                    false,
                                    !can_write || busy,
                                    c,
                                    move |root: &mut S| {
                                        write(root).connect_app_connection(cid_connect.clone());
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

                    if let Some((sign_id, auth_url)) = &s.app_conn_signin_url
                        && sign_id == &conn.id
                    {
                        card = card.child(
                            row()
                                .w_full()
                                .gap(8.)
                                .items_center()
                                .child(txt("Finish OAuth sign-in in your browser:", META, c.secondary).grow(1.))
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
                            &format!("Disconnect and remove \"{}\"?", conn.name),
                            "Remove",
                            "Cancel",
                            true,
                            busy,
                            c,
                            move |root: &mut S| write(root).app_conn_confirm_remove_id = None,
                            move |root: &mut S| {
                                write(root).confirm_disconnect_app_connection(cid_go.clone());
                            },
                        ));
                    }

                    if !view.sessions.is_empty() {
                        card = card.child(el().w_full().h(1.).fill(c.edge_soft));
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
                                            .child(txt(&session.title, META, c.text))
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

                    body = body.child(card_box(card, c, 10.));
                }
            } else if busy {
                body = body.child(txt("Loading connections…", BODY, c.secondary));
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
    let (status_badge, status_detail, is_ok) = match cap {
        Capability::Embedded => (
            "Ready",
            "Native embedded WebKit browser is available in this Rune desktop session.".to_owned(),
            true,
        ),
        Capability::Unsupported(reason) => ("Unavailable", reason, false),
    };

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("BROWSER SESSIONS", SECTION_TITLE, c.muted))
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(10.)
                    .child(
                        row()
                            .w_full()
                            .gap(8.)
                            .items_center()
                            .child(txt("Embedded browser runtime", LABEL, c.text).grow(1.))
                            .child(badge_pill(
                                status_badge,
                                if is_ok { c.working_bg } else { c.paused_bg },
                                if is_ok { c.working } else { c.paused },
                            )),
                    )
                    .child(txt(&status_detail, META, c.secondary).w_full().wrap())
                    .child(el().w_full().h(1.).fill(c.edge_soft))
                    .child(
                        col()
                            .w_full()
                            .gap(2.)
                            .child(txt("Tot on this device", LABEL, c.text))
                            .child(
                                txt(
                                    "Every Tot browser tab on this computer shares one sign-in profile. Other computers keep their own.",
                                    META,
                                    c.secondary,
                                )
                                .w_full()
                                .wrap(),
                            ),
                    )
                    .child(el().w_full().h(1.).fill(c.edge_soft))
                    .child(
                        col()
                            .w_full()
                            .gap(2.)
                            .child(txt("Saved passwords & passkeys", LABEL, c.text))
                            .child(
                                txt(
                                    "Sign in directly inside the Work area browser or open external portals in your system browser. Credentials stay on this device.",
                                    META,
                                    c.secondary,
                                )
                                .w_full()
                                .wrap(),
                            ),
                    ),
                c,
                10.,
            )),
    );

    body = body.child(
        col()
            .w_full()
            .gap(8.)
            .child(txt("COOKIE IMPORT", SECTION_TITLE, c.muted))
            .child(card_box(
                col()
                    .w_full()
                    .padding(12.)
                    .gap(6.)
                    .child(txt("Native cookie import not yet bridged", LABEL, c.text))
                    .child(
                        txt(
                            "Importing cookies from Chrome, Brave, Firefox, or Safari currently relies on the Electron desktop bridge and is not yet wired to native Rune WebKit. Sign in directly in Tot’s browser tabs instead.",
                            META,
                            c.secondary,
                        )
                        .w_full()
                        .wrap(),
                    ),
                c,
                10.,
            )),
    );

    body
}
