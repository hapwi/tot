//! The composer model picker for Main Tot, project bot and persona conversations.

use super::{Colors, selected_fill, well};
use crate::desktop_surfaces::ui::{picker_heading, picker_row as choice_row, picker_well, PickerState};
use crate::desktop_surfaces::{LeadModelOption, LeadModelProvider, LeadModelSnapshot};
use crate::host::ProjectModel;
use crate::{Page, State, activity, icons};
use rune::{Align, Anim, Cursor, El, Key, Shadow, Side, TextStyle, Transition, col, el, icon, row, text, text_input};

const CHIP: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
const ROW: TextStyle = TextStyle::new(13., 400.).lh(18.);
const ROW_SELECTED: TextStyle = TextStyle::new(13., 500.).lh(18.);

/// A project bot or persona whose own model the picker sets.
#[derive(Clone, Copy)]
struct Bound<'a> {
    id: &'a String,
    model: &'a Option<ProjectModel>,
    persona: bool,
}

fn owner(bot: Bound<'_>) -> &'static str { if bot.persona { "Persona" } else { "Project bot" } }

fn project(s: &State) -> Option<Bound<'_>> {
    if s.surfaces.lead_model_picker_open || s.surfaces.worker_model_picker_open || !s.catalog.project_model_picker { return None; }
    match &s.page {
        Page::Project(id) => s.catalog.project_bots.iter().find(|bot| &bot.id == id)
            .map(|bot| Bound { id: &bot.id, model: &bot.model, persona: false }),
        Page::ProjectThread { project, thread } => s.project_thread(project, thread)
            .map(|entry| Bound { id: &entry.thread_id, model: &entry.model, persona: false }),
        Page::Persona { id, .. } => s.catalog.personas.iter().find(|persona| &persona.id == id)
            .map(|persona| Bound { id: &persona.id, model: &persona.model, persona: true }),
        _ => None,
    }
}

pub(crate) fn shows_picker(s: &State) -> bool {
    s.can_chat && s.surfaces.lead_model_data.is_some() && (s.page == Page::Main || project(s).is_some())
}

fn project_catalog_model<'a>(lm: &'a LeadModelSnapshot, selection: &ProjectModel) -> Option<(&'a LeadModelProvider, &'a LeadModelOption)> {
    let provider = lm.ready_providers().into_iter().find(|p| p.provider_instance_id == selection.provider_id)?;
    let model = provider.models.iter().find(|m| m.id == selection.model_id)?;
    Some((provider, model))
}

fn save_project_model(s: &mut State, model: Option<ProjectModel>) {
    if s.project_model_save.is_pending() || !s.surfaces.scopes().can_write_settings { return; }
    let Some(bot) = project(s) else { return };
    if *bot.model == model {
        return;
    }
    let id = bot.id.clone();
    let client = s.surfaces.client.clone();
    s.surfaces.composer_model_error = None;
    s.project_model_save.request(id, move |id| {
        let result = client.write_project_model(&id, model.as_ref());
        (id, result)
    });
}

pub(crate) fn project_model_poll(s: &mut State) -> bool {
    let Some((id, result)) = s.project_model_save.take() else { return false };
    let showing = matches!(&s.page, Page::Project(open) | Page::ProjectThread { thread: open, .. } | Page::Persona { id: open, .. } if open == &id);
    match result {
        Ok(model) => {
            if let Some(bot) = s.catalog.project_bots.iter_mut().find(|bot| bot.id == id) {
                bot.model = model;
            } else if let Some(chat) = s.catalog.project_bots.iter_mut()
                .flat_map(|p| &mut p.threads).find(|t| t.thread_id == id) {
                chat.model = model;
            } else if let Some(persona) = s.catalog.personas.iter_mut().find(|persona| persona.id == id) {
                persona.model = model;
            }
            s.refresh_catalog();
        }
        Err(error) if showing => s.surfaces.composer_model_error = Some(error),
        Err(_) => {}
    }
    true
}

fn choose_model(s: &mut State, provider_id: String, model_id: String, label: String) {
    if s.surfaces.worker_model_picker_open {
        let selection = s.surfaces.lead_model_data.as_ref().and_then(|lm| lm.worker_model.as_ref())
            .filter(|model| model.provider_id == provider_id && model.model_id == model_id)
            .cloned()
            .unwrap_or_else(|| ProjectModel { provider_id, model_id, options: Default::default() });
        s.surfaces.composer_model_options_pane = true;
        s.surfaces.save_worker_model(Some(selection));
    } else if let Some(bot) = project(s) {
        let selection = bot.model.as_ref()
            .filter(|model| model.provider_id == provider_id && model.model_id == model_id)
            .cloned()
            .unwrap_or_else(|| ProjectModel { provider_id, model_id, options: Default::default() });
        let has_reasoning = s.surfaces.lead_model_data.as_ref()
            .and_then(|lm| project_catalog_model(lm, &selection))
            .is_some_and(|(_, model)| model.reasoning().is_some());
        s.surfaces.composer_model_options_pane = has_reasoning;
        save_project_model(s, Some(selection));
    } else if s.page == Page::Main || s.surfaces.lead_model_picker_open {
        s.surfaces.choose_composer_model(provider_id, model_id, label);
    }
}

/// Tot's own turn in progress: its session keeps the model it started with.
fn main_reply_in_progress(s: &State) -> bool {
    s.outbox.is_sending(&Page::Main)
        || activity::active_thread_working(
            &Page::Main,
            &s.catalog,
            &s.decisions,
            s.activity.coordinator_session(),
        )
}

pub(super) fn context_button(s: &State, c: &Colors, chrome: bool, show_value: bool) -> Option<El> {
    let (used, limit) = s.context_meter.reading.filter(|&(_, max)| max > 0)?;
    let percent = 100. * used as f32 / limit as f32;
    let tone = if percent >= 90. { c.error } else if percent >= 80. { c.waiting } else { c.secondary };
    let open = s.work_area && s.work_area_state.picker.is_none()
        && matches!(s.work_area_state.active_tab().map(|t| &t.kind), Some(crate::work_area::WorkTabKind::Context(_)));
    let help = format!("Context · {used} / {limit} tokens ({percent:.1}%)");
    let mut meter = row().key(if chrome { "chrome-context" } else { "composer-context" })
        .h(26.).px(6.).gap(5.).items_center().radius(7.)
        .role("button").label(&help).help(help).focusable(true).cursor(Cursor::Pointer)
        .hover_fill(c.panel.mix(c.text, 0.065)).press_fill(c.active)
        .on_press(move |s: &mut State| {
            if chrome && open {
                s.close_work_area();
            } else {
                if !s.work_area { s.open_work_area(); }
                s.work_area_state.open_context();
            }
        }).child(crate::desktop_surfaces::ui::meter_arc(percent, 14., 2., tone, c));
    if chrome {
        meter = meter.no_window_drag().expanded(open).w(68.).justify_center();
        if open { meter = meter.fill(c.active); }
    }
    if show_value {
        meter = meter.child(text(format!("{percent:.0}%")).font(META).color(tone));
    }
    Some(meter)
}

/// The composer with its model row under it. The model list and saved prompts float above
/// the composer as anchored popovers (see [`overlays`]), so opening one never moves the chat.
pub(crate) fn with_model_strip(s: &State, c: &Colors, width: f32, desktop_footer: bool, composer: El) -> El {
    if !s.can_chat {
        return if let Some(preview) = super::message_actions::preview(s, c) {
            col().w(width).child(preview).child(composer)
        } else { composer };
    }
    let mut stack = col().key("composer-stack").w(width).items_center().gap(6.);
    if let Some(preview) = super::message_actions::preview(s, c) { stack = stack.child(preview); }
    let model = shows_picker(s);
    let mut tools = if model { model_strip(s, c) } else { row().w_full().px(6.) };
    tools = tools.child(super::composer_stash::chip(s, c));
    if let Some(meter) = context_button(s, c, false, width >= 400.) {
        tools = tools.child(el().grow(1.)).child(meter);
    }
    if let Some(message) = super::turn_control::error(s) {
        stack = stack.child(text(message.to_owned()).font(META).color(c.waiting).wrap());
    }
    if desktop_footer {
        tools = tools.min_h(super::DESKTOP_FOOTER_ROW).items_center();
    }
    stack.child(composer).child(tools)
}

/// The open composer popover (model picker or saved prompts) with its light-dismiss layer,
/// attached at the window root so no panel clips it.
pub(crate) fn overlays(s: &State, c: &Colors, window: (f32, f32)) -> Vec<El> {
    let settings = s.surfaces.lead_model_picker_open || s.surfaces.worker_model_picker_open;
    if !settings && !s.can_chat {
        return Vec::new();
    }
    let popover = if s.recovery.open && super::worker_transcript_shown(s) {
        super::recovery::panel(s, c, window)
    } else if settings {
        model_list(s, c, window)
    } else if s.stash.open {
        super::composer_stash::panel(s, c, window)
    } else if shows_picker(s) && s.surfaces.composer_model_open {
        model_list(s, c, window)
    } else {
        return Vec::new();
    };
    let scrim = el()
        .key("composer-popover-scrim")
        .pin(Some(0.), Some(0.), Some(0.), Some(0.))
        // Gone the moment the popover closes, so it never eats the next click while the
        // card fades out.
        .transition(Transition::none())
        .transition_motion(rune::Anim::INSTANT, rune::Anim::INSTANT)
        .hover_passes_below()
        .press_focuses_below()
        .wheel_dismiss_below(true)
        .on_background_press(close_popovers);
    vec![scrim, popover]
}

fn close_popovers(s: &mut State) {
    s.recovery.open = false;
    s.stash.open = false;
    s.surfaces.close_composer_model_picker();
    s.browser.popover(None);
}

/// A floating card anchored above the composer. Reports its layout rect so native web
/// views cut a rounded hole for the popover when opened from Mini Chat.
pub(super) fn floating(node: El, c: &Colors, radius: f32) -> El {
    node.fill(if c.dark { c.card } else { c.panel })
        .radius(radius)
        .continuous_corners()
        .clip_rounded(radius)
        .border_gradient(1., c.edge_top, c.edge)
        .box_shadow(Shadow { x: 0., y: 12., blur: 32., spread: 0., color: c.shadow.alpha(if c.dark { 0.62 } else { 0.16 }), inset: false })
        .role("dialog")
        .anchored_fit("composer", Side::Top, Align::Start, 8.)
        .on_layout(|s: &mut State, rect| s.browser.popover(Some(rect)))
        .instant_changes()
        .transition(Transition::offset(0., 5.).combined(Transition::opacity()))
        .transition_motion(rune::Curve::tween(0.14, rune::Easing::EASE_OUT), Anim::INSTANT)
        .enter_in_instant()
        .on_escape(|s: &mut State, tx| {
            let anchor = s.surfaces.model_picker_anchor();
            close_popovers(s);
            tx.focus_when_shown(anchor, true);
        })
}

fn model_strip(s: &State, c: &Colors) -> El {
    let surfaces = &s.surfaces;
    let bot = project(s);
    let project_model = bot.and_then(|bot| bot.model.as_ref());
    let full_label = if let Some(choice) = project_model {
        surfaces.lead_model_data.as_ref().and_then(|lm| lm.providers.iter()
            .find(|p| p.provider_instance_id == choice.provider_id))
            .and_then(|p| p.models.iter().find(|model| model.id == choice.model_id))
            .map_or_else(|| choice.model_id.clone(), |model| model.display_label().to_owned())
    } else if bot.is_some_and(|bot| bot.persona) {
        "Default".into()
    } else if bot.is_some() {
        "Follow Tot".into()
    } else {
        surfaces.lead_model_label().unwrap_or_default()
    };
    let label = super::short_model_label(&full_label);
    let driver = surfaces.lead_model_data.as_ref().and_then(|lm| {
        let provider = project_model.map(|model| model.provider_id.as_str())
            .or_else(|| surfaces.pending_model.as_ref().filter(|_| bot.is_none()).map(|(id, _)| id.as_str()))
            .or_else(|| lm.selection.as_ref().map(|sel| sel.provider_id.as_str()))?;
        lm.providers.iter().find(|p| p.provider_instance_id == provider).map(|p| p.driver_kind.as_str()).or(Some(provider))
    });
    let managed = bot.is_none() && surfaces
        .lead_model_data
        .as_ref()
        .is_some_and(|lm| lm.is_coordinator_managed());
    let no_models = bot.is_none() && surfaces
        .lead_model_data
        .as_ref()
        .is_some_and(|lm| lm.selection.is_none() && !lm.providers.iter().any(|p| p.can_run_child_task));
    let no_write = !surfaces.scopes().can_write_settings;
    let switching = if bot.is_some() { s.project_model_save.is_pending() } else { surfaces.composer_model_switching };
    let reasoning = surfaces.lead_model_data.as_ref().and_then(|lm| {
        if let Some(selection) = project_model {
            let setting = project_catalog_model(lm, selection)?.1.reasoning()?;
            return setting.choice_label(selection.options.get(&setting.id)?).map(str::to_owned);
        }
        if bot.is_some() || surfaces.pending_model.is_some() { return None; }
        let (setting, value) = lm.current_reasoning()?;
        setting.choice_label(value.as_ref()?).map(str::to_owned)
    });

    let mut strip = row()
        .key("composer-model-strip")
        .w_full()
        .min_h(26.)
        .px(6.)
        .gap(8.)
        .items_center();

    let chip = if managed {
        // The coordinator owns this choice: say what it is, without a dead control.
        row()
            .key("composer-model")
            .h(26.)
            .px(8.)
            .gap(6.)
            .items_center()
            .label(format!("Model: {full_label}. Managed by the Tot coordinator in Host & devices."))
            .help("Managed by the Tot coordinator in Host & devices.")
            .child(super::provider_mark(s, driver, 15., c))
            .child(text(label).font(CHIP).color(c.secondary).max_lines(1).shrink().min_w(0.))
    } else {
        let static_lock = if no_write {
            Some("Changing the model requires settings:write access.")
        } else if no_models {
            Some("Set up a provider in Settings › Providers to choose a model.")
        } else {
            None
        };
        let disabled = static_lock.is_some() || switching;
        let open = surfaces.composer_model_open;
        let help = static_lock.unwrap_or(if bot.is_some_and(|bot| bot.persona) {
            "Change this persona’s model"
        } else if bot.is_some() {
            "Change this project bot’s model"
        } else if s.page == Page::Main && main_reply_in_progress(s)
            && surfaces.lead_model_data.as_ref().is_some_and(|lm| lm.is_tot_t3() && !lm.active_work)
        {
            "Model changes apply to the next turn"
        } else {
            "Tot’s lead model for this conversation"
        });
        let mut chip = row()
            .key("composer-model")
            .h(26.)
            .px(9.)
            .gap(6.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .gradient(if open { c.active } else { c.raised }, c.card)
            .shadow(1., 2., c.shadow.alpha(if c.dark { 0.35 } else { 0.09 }))
            .border_gradient(1., c.edge_top, c.edge)
            .role("button")
            .label(match (&reasoning, bot) {
                (Some(effort), Some(bot)) => format!("{} model: {full_label}, reasoning {effort}", owner(bot)),
                (_, Some(bot)) => format!("{} model: {full_label}", owner(bot)),
                (Some(effort), None) => format!("Model: {full_label}, reasoning {effort}"),
                (None, None) => format!("Model: {full_label}"),
            })
            .help(help)
            .focusable(true)
            .disabled(disabled)
            .cursor(if disabled { Cursor::Default } else { Cursor::Pointer })
            .on_press_tx(|s: &mut State, tx| {
                s.stash.open = false;
                s.surfaces.toggle_composer_model_picker();
                if s.surfaces.composer_model_open {
                    tx.focus_when_shown("composer-model-search", true);
                }
            })
            .child(super::provider_mark(s, driver, 15., c))
            .child(
                text(label)
                    .font(CHIP)
                    .color(if disabled { c.muted } else { c.secondary })
                    .max_lines(1)
                    .shrink()
                    .min_w(0.),
            )
            .children(reasoning.map(|effort| text(effort).key("composer-model-reasoning").font(META).color(c.muted).max_lines(1)))
            .child(
                icon(if open { &icons::CHEVRON_UP } else { &icons::CHEVRON_DOWN }, 11.)
                    .color(c.muted),
            );
        if !disabled {
            chip = chip.hover_fill(if open { c.active } else { c.hover });
        }
        chip
    };
    strip = strip.child(chip.max_w(260.).shrink());

    let status = if switching {
        Some(("Switching model…".to_owned(), c.muted))
    } else if let Some(error) = &surfaces.composer_model_error {
        Some((error.clone(), c.waiting))
    } else { None };
    if let Some((message, color)) = status {
        strip = strip.child(
            text(message)
                .key("composer-model-status")
                .font(META)
                .color(color)
                .max_lines(1)
                .shrink()
                .min_w(0.),
        );
    }
    strip
}

const PICKER_W: f32 = 584.;
const PICKER_H: f32 = 480.;
const RAIL_W: f32 = 46.;
const SIDE_W: f32 = 208.;
/// Below this width the options pane trades places with the list instead of sitting beside it.
const WIDE_W: f32 = 520.;

fn normalize_search_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_space = true;
    for ch in input.chars().flat_map(char::to_lowercase) {
        if ch.is_whitespace() || matches!(ch, '-' | '_' | '/') {
            if !last_space {
                out.push(' ');
                last_space = true;
            }
        } else {
            out.push(ch);
            last_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

/// Matches a model against a search query across its displayed short label, full label, id, and
/// provider name/kind while treating displayed spacing and hyphens interchangeably.
fn matches_model_search(
    model_id: &str,
    display_label: &str,
    provider_title: &str,
    driver_kind: &str,
    raw_query: &str,
) -> bool {
    let query = raw_query.trim();
    if query.is_empty() {
        return true;
    }
    let short = super::short_model_label(display_label);
    let norm_query = normalize_search_text(query);
    if norm_query.is_empty() {
        let lower = query.to_lowercase();
        return [model_id, display_label, short.as_str(), provider_title, driver_kind]
            .iter()
            .any(|field| field.to_lowercase().contains(&lower));
    }
    let haystack = [short.as_str(), display_label, model_id, provider_title, driver_kind]
        .into_iter()
        .map(normalize_search_text)
        .collect::<Vec<_>>()
        .join(" ");
    let haystack_tokens: Vec<&str> = haystack.split(' ').filter(|t| !t.is_empty()).collect();
    let query_tokens: Vec<&str> = norm_query.split(' ').filter(|t| !t.is_empty()).collect();
    let last_idx = query_tokens.len().saturating_sub(1);
    query_tokens.iter().enumerate().all(|(i, token)| {
        let exact_number = i < last_idx && token.bytes().all(|b| b.is_ascii_digit());
        if exact_number {
            haystack_tokens.contains(token)
        } else {
            haystack_tokens.iter().any(|ht| ht.contains(token))
        }
    })
}

/// A labelled switch in the options pane's "More" well.
fn toggle_row(label: &str, toggle: El, c: &Colors) -> El {
    row().w_full().min_h(28.).pl(8.).pr(2.).gap(8.).items_center()
        .child(text(label.to_owned()).font(ROW).color(c.secondary).max_lines(1).grow(1.).shrink().min_w(0.))
        .child(toggle)
}

/// The selected model's controls, each group sunk in its own well: which model they apply
/// to, its advertised choices (reasoning first), then the workflow switches.
fn side_column(s: &State, c: &Colors) -> Option<El> {
    let surfaces = &s.surfaces;
    let lm = surfaces.lead_model_data.as_ref()?;
    let bot = project(s);
    let project_model = bot.and_then(|bot| bot.model.as_ref());
    let (model, values, driver, locked) = if surfaces.worker_model_picker_open {
        let selection = lm.worker_model.as_ref()?;
        let (provider, model) = project_catalog_model(lm, selection)?;
        if model.options.is_empty() { return None; }
        (model, &selection.options, Some(provider.driver_kind.as_str()), surfaces.worker_model_locked())
    } else if bot.is_some() {
        let selection = project_model?;
        let (provider, model) = project_catalog_model(lm, selection)?;
        model.reasoning()?;
        (model, &selection.options, Some(provider.driver_kind.as_str()),
            s.project_model_save.is_pending() || !surfaces.scopes().can_write_settings)
    } else {
        let (selection, model) = lm.current_model()?;
        let driver = lm.providers.iter().find(|p| p.provider_instance_id == selection.provider_id).map(|p| p.driver_kind.as_str());
        (model, &selection.options, driver, surfaces.lead_model_lock().is_some() || surfaces.composer_model_switching)
    };
    let mut side = col().key("composer-model-options").w_full().gap(10.).padding(8.)
        .child(
            row().key("composer-model-current").w_full().min_h(22.).px(4.).gap(7.).items_center()
                .label(format!("Options for {}", model.display_label()))
                .child(super::provider_mark(s, driver, 13., c))
                .child(text(model.display_label().to_owned()).font(CHIP).color(c.text).max_lines(1).shrink().min_w(0.)),
        );
    let mut selects: Vec<_> = if bot.is_some() { model.reasoning().into_iter().collect() } else {
        model.options.iter().filter(|o| o.kind == "select" && !o.options.is_empty()).collect()
    };
    selects.sort_by_key(|o| !o.is_reasoning());
    for option in selects {
        let current = if bot.is_some() { values.get(&option.id).cloned() } else { option.value(values) };
        let rows = option.options.iter().map(|choice| {
            let value = serde_json::Value::String(choice.id.clone());
            let selected = current.as_ref() == Some(&value);
            let id = option.id.clone();
            choice_row(format!("composer-option/{id}/{value}"), format!("{}, {}", option.label, choice.label),
                &choice.label, None, PickerState { selected, disabled: locked, in_well: true }, c)
                .on_press(move |s: &mut State| {
                    if s.surfaces.worker_model_picker_open {
                        s.surfaces.save_worker_option(&id, value.clone());
                    } else if let Some(mut model) = project(s).and_then(|bot| bot.model.clone()) {
                        model.options.insert(id.clone(), value.clone());
                        save_project_model(s, Some(model));
                    } else if s.page != Page::Main && !s.surfaces.lead_model_picker_open {
                    } else {
                        s.surfaces.choose_composer_option(&id, value.clone());
                    }
                })
        }).collect();
        side = side.child(picker_well(&option.label, rows, c));
    }
    if bot.is_some() { return Some(side); }
    let mut more = Vec::new();
    for option in model.options.iter().filter(|o| o.kind == "boolean") {
        let on = option.value(values).as_ref() == Some(&serde_json::Value::Bool(true));
        let id = option.id.clone();
        more.push(toggle_row(&option.label,
            crate::desktop_surfaces::ui::toggle_pill(format!("composer-option/{id}"), &option.label, on, locked, c,
                move |s: &mut State| {
                    if s.surfaces.worker_model_picker_open {
                        s.surfaces.save_worker_option(&id, serde_json::Value::Bool(!on));
                    } else {
                        s.surfaces.choose_composer_option(&id, serde_json::Value::Bool(!on));
                    }
                })
                .label(option.label.clone()), c));
    }
    if surfaces.worker_model_picker_open {
        if !more.is_empty() { side = side.child(picker_well("More", more, c)); }
        return Some(side);
    }
    let (selection, _) = lm.current_model()?;
    if let Some(mode) = selection.runtime_mode.as_deref().filter(|mode| *mode != "full-access") {
        let name = match mode {
            "approval-required" => "Supervised",
            "auto-accept-edits" => "Auto-accept edits",
            "auto" => "Auto",
            other => other,
        };
        side = side.child(text(format!("{name} access")).font(META).color(c.secondary).px(4.));
    }
    more.push(toggle_row("Hapstack workflow",
        crate::desktop_surfaces::ui::toggle_pill("composer-hapstack", "Hapstack workflow",
            surfaces.host_prefs.hapstack, !surfaces.scopes().can_write_settings, c,
            |s: &mut State| s.surfaces.toggle_hapstack()).label("Hapstack workflow"), c));
    side = side.child(picker_well("More", more, c));
    if lm.active_work && surfaces.scopes().can_operate {
        side = side.child(
            crate::desktop_surfaces::ui::secondary_button("composer-reconcile".into(), "Reconcile activity", false,
                surfaces.composer_model_switching, c, |s: &mut State| s.surfaces.reconcile_model_activity())
                .w_full(),
        );
    }
    Some(side)
}

/// Favorites and a shortcut for each available provider.
fn rail_button(key: String, name: &str, selected: bool, mark: El, c: &Colors, section: String) -> El {
    let node = el()
        .key(key)
        .size(32., 32.)
        .center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(name)
        .help(name)
        .checked(selected)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .hover_fill(if selected { c.active } else { c.hover })
        .focus_fill(if selected { c.active } else { c.hover })
        .child(mark)
        .on_press(move |s: &mut State| {
            s.surfaces.composer_model_search = rune::TextEdit::new("");
            s.surfaces.composer_provider_filter = Some(section.clone());
        });
    if selected { selected_fill(node, c) } else { node }
}

/// Ready providers' models in an anchored popover: a section rail, the searchable list, and
/// the current model's settings in their own column (below the list in a narrow window).
fn model_list(s: &State, c: &Colors, window: (f32, f32)) -> El {
    let surfaces = &s.surfaces;
    let Some(lm) = &surfaces.lead_model_data else {
        return el();
    };
    let width = PICKER_W.min(window.0 - 16.).max(1.);
    let wide = width >= WIDE_W;
    let raw_query = &surfaces.composer_model_search.text;
    let query_empty = raw_query.trim().is_empty();
    let visible: Vec<_> = lm.providers.iter().filter(|provider| {
        provider.can_run_child_task &&
        !surfaces.providers_data.as_ref().is_some_and(|snapshot| snapshot.providers.iter()
            .any(|row| row.instance_id == provider.provider_instance_id && !row.enabled))
    }).collect();
    let selected = if surfaces.worker_model_picker_open { lm.worker_model.as_ref() }
        else { project(s).and_then(|bot| bot.model.as_ref()) }
        .map(|m| m.provider_id.as_str())
        .or_else(|| lm.selection.as_ref().map(|m| m.provider_id.as_str()));
    let available = |id: &&str| visible.iter().any(|p| p.provider_instance_id == *id);
    let filter = surfaces.composer_provider_filter.as_deref()
        .filter(|id| id.is_empty() || available(id))
        .or_else(|| selected.filter(available))
        .or_else(|| visible.iter().find(|p| p.is_ready()).or_else(|| visible.first()).map(|p| p.provider_instance_id.as_str())).unwrap_or("");
    let favorites = filter.is_empty() && query_empty;
    let mut rail = col().w(RAIL_W).items_center().gap(4.).py(8.)
        .border_sides([0., 1., 0., 0.], c.edge_soft)
        .child(rail_button("models-section/Favorites".into(), "Favorites", favorites,
            icon(&icons::STAR_FILLED, 15.).color(if favorites { c.paused } else { c.secondary }), c, String::new()))
        .child(el().w(22.).h(1.).my(2.).fill(c.edge_soft));
    for provider in &visible {
        let id = provider.provider_instance_id.clone();
        rail = rail.child(rail_button(format!("models-section/{}", provider.title()), provider.title(),
            query_empty && filter == id, super::provider_mark(s, Some(&provider.driver_kind), 16., c), c, id));
    }

    let mut groups = Vec::new();
    let mut match_keys: Vec<String> = Vec::new();
    let mut first_match: Option<(String, String, String)> = None;
    let pending = visible.iter().find(|p| query_empty && filter == p.provider_instance_id && p.models.is_empty()).copied();
    for provider in visible {
        let models: Vec<_> = provider
            .models
            .iter()
            .filter(|m| {
                // Search across enabled providers. Clearing it restores the previous section.
                let visible = !query_empty || if favorites {
                    lm.favorite(&provider.provider_instance_id, &m.id)
                } else { filter == provider.provider_instance_id };
                visible
                    && matches_model_search(
                        &m.id,
                        m.display_label(),
                        provider.title(),
                        &provider.driver_kind,
                        raw_query,
                    )
            })
            .collect();
        if models.is_empty() {
            continue;
        }
        for model in &models {
            if first_match.is_none() {
                first_match = Some((
                    provider.provider_instance_id.clone(),
                    model.id.clone(),
                    model.display_label().to_owned(),
                ));
            }
            match_keys.push(format!("composer-model-opt/{}/{}", provider.provider_instance_id, model.id));
        }
        groups.push((provider, models));
    }

    let bot = project(s);
    let mut list = col().w_full().gap(1.).padding(6.);
    let any = !groups.is_empty();
    let mut option_idx = 0usize;
    for (group_idx, (provider, models)) in groups.into_iter().enumerate() {
        if group_idx > 0 {
            list = list.child(el().h(4.));
        }
        list = list.child(picker_heading(provider.title(), c).pt(4.));
        for model in models {
            let current = if surfaces.worker_model_picker_open {
                lm.worker_model.as_ref().is_some_and(|choice| choice.provider_id == provider.provider_instance_id && choice.model_id == model.id)
            } else if let Some(bot) = bot {
                bot.model.as_ref().is_some_and(|choice| choice.provider_id == provider.provider_instance_id && choice.model_id == model.id)
            } else {
                lm.selection.as_ref().is_some_and(|sel| sel.provider_id == provider.provider_instance_id && sel.model_id == model.id)
            };
            let (pid, mid, name) = (
                provider.provider_instance_id.clone(),
                model.id.clone(),
                model.display_label().to_owned(),
            );
            let favorite = lm.favorite(&pid, &mid);
            let star_off = !surfaces.scopes().can_write_settings;
            let (fav_id, fav_model) = (pid.clone(), mid.clone());
            let prev_key = if option_idx == 0 {
                Some("composer-model-search".to_owned())
            } else {
                match_keys.get(option_idx - 1).cloned()
            };
            let next_key = match_keys.get(option_idx + 1).cloned();
            option_idx += 1;
            let star = el()
                .key(format!("model-star/{pid}/{mid}"))
                .size(24., 24.)
                .center()
                .radius(6.)
                .role("button")
                .label(format!("{} {name}", if favorite { "Unfavorite" } else { "Favorite" }))
                .help(if favorite { "Remove from favorites" } else { "Add to favorites" })
                .focusable(true)
                .disabled(star_off)
                .cursor(if star_off { Cursor::Default } else { Cursor::Pointer })
                .hover_fill(c.hover)
                .focus_fill(c.hover)
                .child(icon(if favorite { &icons::STAR_FILLED } else { &icons::STAR }, 12.)
                    .color(if favorite { c.paused } else { c.muted }))
                .on_press(move |s: &mut State| s.surfaces.favorite_model(fav_id.clone(), fav_model.clone()));
            let mut option = row()
                .key(format!("composer-model-opt/{pid}/{mid}"))
                .grow(1.).shrink().min_w(0.)
                .min_h(30.)
                .pl(8.)
                .pr(8.)
                .gap(8.)
                .items_center()
                .radius(7.)
                .continuous_corners()
                .role("button")
                .label(if current { format!("{name}, current") } else { name.clone() })
                .help(name.clone())
                .checked(current)
                .focusable(true)
                .hover_fill(if current { c.active } else { c.hover })
                .focus_fill(if current { c.active } else { c.hover })
                .cursor(Cursor::Pointer)
                .children((favorites || !query_empty).then(|| super::provider_mark(s, Some(&provider.driver_kind), 15., c)))
                .child(
                    text(super::short_model_label(&name))
                        .font(if current { ROW_SELECTED } else { ROW })
                        .color(if current { c.text } else { c.secondary })
                        .max_lines(1)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                );
            if current {
                option = selected_fill(option.child(icon(&icons::CHECK, 12.).color(c.text)), c);
            }
            option = option
                .on_key(move |_: &mut State, ev, tx| {
                    if ev.mods.cmd || ev.mods.ctrl || ev.mods.alt || ev.mods.shift {
                        return false;
                    }
                    match ev.key {
                        Key::Down => {
                            if let Some(key) = &next_key {
                                tx.focus(key.clone(), true);
                                return true;
                            }
                            false
                        }
                        Key::Up => {
                            if let Some(key) = &prev_key {
                                tx.focus(key.clone(), true);
                                return true;
                            }
                            false
                        }
                        _ => false,
                    }
                })
                .on_press(move |s: &mut State| {
                    choose_model(s, pid.clone(), mid.clone(), name.clone());
                });
            list = list.child(row().w_full().gap(2.).items_center().child(option).child(star));
        }
    }
    if let Some(provider) = pending {
        list = list.child(picker_heading(provider.title(), c))
            .child(text("No models reported yet. Check sign-in in Settings › Providers.").font(META).color(c.secondary).padding(8.).wrap());
        if surfaces.scopes().can_write_settings {
            let busy = surfaces.mutation.is_pending();
            list = list.child(crate::desktop_surfaces::ui::secondary_button(
                "composer-refresh-providers".into(), if busy { "Checking…" } else { "Refresh models" },
                false, busy, c, |s: &mut State| s.surfaces.trigger_check_providers(),
            ));
        }
    } else if !any {
        let empty = if favorites { "Star a model to keep it here." } else { "No models found" };
        list = list.child(text(empty).font(META).color(c.muted).padding(10.).wrap());
    }

    let side = if pending.is_some() { None } else { side_column(s, c) };
    let options_pane = !wide && surfaces.composer_model_options_pane && side.is_some();
    let first_key = if options_pane { None } else { match_keys.first().cloned() };
    let focus_return = surfaces.model_picker_anchor();
    let submit_match = first_match;
    let search_empty = surfaces.composer_model_search.text.is_empty();
    let mut search_field = well(
        row()
            .key("composer-model-search-field")
            .w_full()
            .h(32.)
            .pr(if search_empty { 10. } else { 4. })
            .items_center(),
        c,
        8.,
    )
    .child(
        row()
            .key("composer-model-search-icon")
            .h(30.)
            .pl(10.)
            .pr(8.)
            .items_center()
            .cursor(Cursor::Text)
            .on_press_tx(|_: &mut State, tx| tx.focus("composer-model-search", true))
            .child(icon(&icons::SEARCH, 14.).color(c.muted)),
    )
    .child(
        text_input(&surfaces.composer_model_search, ROW)
            .single_line()
            .key("composer-model-search")
            .grow(1.)
            .shrink()
            .min_w(0.)
            .h(30.)
            .align_y(Align::Center)
            .color(c.text)
            .label("Find a model")
            .placeholder("Find a model…", c.muted)
            .on_edit(|s: &mut State| {
                // Searching is about models: a narrow picker shows the list again.
                s.surfaces.composer_model_options_pane = false;
                &mut s.surfaces.composer_model_search
            })
            .on_submit(move |s: &mut State, tx| {
                if !s.surfaces.composer_model_search.text.trim().is_empty()
                    && let Some((pid, mid, name)) = &submit_match
                {
                    choose_model(s, pid.clone(), mid.clone(), name.clone());
                    if !s.surfaces.composer_model_open { tx.focus_when_shown(focus_return, false); }
                }
            })
            .on_input_key(move |s: &mut State, ev, tx| {
                if ev.mods.cmd || ev.mods.ctrl || ev.mods.alt || ev.mods.shift {
                    return false;
                }
                match ev.key {
                    Key::Escape => {
                        if !s.surfaces.composer_model_search.text.is_empty() {
                            s.surfaces.composer_model_search = rune::TextEdit::new("");
                            s.surfaces.composer_model_search.focused = true;
                            tx.focus("composer-model-search", true);
                            return true;
                        }
                        s.surfaces.close_composer_model_picker();
                        tx.focus_when_shown(focus_return, true);
                        true
                    }
                    Key::Down => {
                        if let Some(key) = &first_key {
                            tx.focus(key.clone(), true);
                            return true;
                        }
                        false
                    }
                    _ => false,
                }
            }),
    );
    if !search_empty {
        search_field = search_field.child(
            el().key("composer-model-search-clear")
                .size(22., 22.)
                .center()
                .radius(6.)
                .hover_fill(c.hover)
                .focus_fill(c.hover)
                .role("button")
                .label("Clear model search")
                .focusable(true)
                .cursor(Cursor::Pointer)
                .child(icon(&icons::CLEAR, 11.).color(c.muted))
                .on_press_tx(|s: &mut State, tx| {
                    s.surfaces.composer_model_search = rune::TextEdit::new("");
                    s.surfaces.composer_model_search.focused = true;
                    tx.focus("composer-model-search", true);
                }),
        );
    }

    let search = row()
        .key("composer-model-search-header")
        .w_full()
        .px(10.)
        .py(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(search_field);

    let scroller = |node: El| col().min_h(0.).shrink().scroll_edge_fade(12.).scroll(rune::ScrollSpec { stick_bottom: false }).child(node);
    let models = scroller(list).grow(1.).min_w(0.);
    // Leave the title bar and its pinned usage meters clear above the search field.
    let body_height = (window.1 - if bot.is_some() || surfaces.worker_model_picker_open { 264. } else { 228. }).clamp(72., PICKER_H);
    let mut card = col()
        .key("composer-model-list")
        .label(match bot {
            Some(bot) if bot.persona => "Choose the persona model",
            Some(_) => "Choose the project bot model",
            None if surfaces.worker_model_picker_open => "Choose the worker model",
            None => "Choose Tot’s model",
        })
        .w(width)
        .min_h(0.)
        .child(search);
    if surfaces.worker_model_picker_open {
        let follow = choice_row("worker-model-follow".into(), "Follow Tot’s model".into(),
            "Follow Tot", None, PickerState { selected: !lm.worker_model_automatic && lm.worker_model.is_none(), disabled: surfaces.worker_model_locked(), in_well: true }, c)
            .on_press(|s: &mut State| s.surfaces.save_worker_model(None));
        card = card.child(col().w_full().px(8.).py(4.).border_sides([0., 0., 1., 0.], c.edge_soft).child(follow));
    } else if let Some(bot) = bot {
        let (label, title) = if bot.persona {
            ("Its skill’s model, or Tot’s".to_owned(), "Default".to_owned())
        } else {
            (surfaces.lead_model_label()
                .map_or_else(|| "Follow Tot".to_owned(), |model| format!("Follow Tot · {}", super::short_model_label(&model))),
             "Follow Tot’s model".to_owned())
        };
        let follow = choice_row("project-model-follow".into(), title,
            &label, None, PickerState { selected: bot.model.is_none(), disabled: s.project_model_save.is_pending() || !surfaces.scopes().can_write_settings, in_well: true }, c)
            .on_press(|s: &mut State| save_project_model(s, None));
        card = card.child(col().w_full().px(8.).py(4.).border_sides([0., 0., 1., 0.], c.edge_soft).child(follow));
    }
    if surfaces.lead_model_picker_open || surfaces.worker_model_picker_open {
        if let Some(error) = &surfaces.composer_model_error {
            card = card.child(
                text(error.clone()).key("settings-model-save-error").role("alert")
                    .font(META).color(c.error).px(10.).py(6.).w_full().wrap(),
            );
        } else if let Some(status) = surfaces.pending_model.as_ref()
            .map(|(_, label)| format!("Switching to {label}…"))
            .or_else(|| (surfaces.worker_model_picker_open && surfaces.mutation.is_pending())
                .then(|| "Saving worker model…".into()))
        {
            card = card.child(
                text(status)
                    .key("settings-model-save-status").role("status")
                    .font(META).color(c.secondary).px(10.).py(6.).w_full().wrap(),
            );
        }
    }
    let body = if wide {
        let mut body = row().w_full().h(body_height).shrink().min_h(0.).child(scroller(rail)).child(models);
        if let Some(side) = side {
            body = body.child(scroller(side).w(SIDE_W).fill(c.settings_group_fill()).border_sides([0., 0., 0., 1.], c.edge));
        }
        body
    } else if let Some(side) = side {
        // Narrow: one pane at a time, each with the whole height, so every option stays reachable.
        let options = surfaces.composer_model_options_pane;
        let pane = |key: &'static str, name: &'static str, on: bool| {
            crate::desktop_surfaces::ui::segment(key.into(), name, on == options, false, c,
                move |s: &mut State| s.surfaces.composer_model_options_pane = on)
                .h(24.).grow(1.)
        };
        card = card.child(
            row().w_full().px(10.).pt(8.).pb(2.).child(
                crate::desktop_surfaces::ui::segment_track("composer-model-panes", c).w_full()
                    .child(pane("composer-model-pane/models", "Models", false))
                    .child(pane("composer-model-pane/options", "Options", true)),
            ),
        );
        if options {
            row().w_full().h(body_height).shrink().min_h(0.).child(scroller(side).grow(1.).min_w(0.))
        } else {
            row().w_full().h(body_height).shrink().min_h(0.).child(scroller(rail)).child(models)
        }
    } else {
        row().w_full().h(body_height).shrink().min_h(0.).child(scroller(rail)).child(models)
    };

    let popover = floating(card.child(body), c, 14.);
    if surfaces.lead_model_picker_open || surfaces.worker_model_picker_open {
        popover.anchored_fit(surfaces.model_picker_anchor(), Side::Bottom, Align::End, 6.)
    } else { popover }
}

#[cfg(test)]
mod tests {
    use super::super::view;
    use super::matches_model_search;
    use crate::desktop_surfaces::ui::picker_text_color as choice_row_text_color;
    use crate::{
        Page, State,
        appearance::ThemeColors,
        desktop_surfaces::DesktopClient,
        host::{Connection, Host},
    };
    use rune::{Env, Key, KeyEvent, Runtime};
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        sync::{Arc, Mutex},
        thread,
        time::{Duration, Instant},
    };

    const MODELS: &str = r#""discovery":{"providers":[{"providerInstanceId":"codex","driverKind":"codex","displayName":"Codex","canRunChildTask":true,"models":[{"id":"gpt-5","label":"GPT-5"},{"id":"gpt-5-mini","label":"GPT-5 Mini"}]}]}"#;

    fn host_state(backend: &str, model: &str, work: &str) -> String {
        format!(
            r#"{{"coordinator":{{"backend":"{backend}","selection":{{"modelId":"opus"}}}},"work":{work},"selection":{{"providerId":"codex","modelId":"{model}","modelTitle":"{model}"}},{MODELS}}}"#
        )
    }

    /// A disposable local host: `/api/state` from `state`, and a lead model selection that
    /// records its body and moves the fixture's selection, as the host would.
    fn fixture(state: Arc<Mutex<String>>, posts: Arc<Mutex<Vec<(String, String)>>>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let mut parts = line.split_whitespace();
                let method = parts.next().unwrap_or("GET").to_owned();
                let path = parts.next().unwrap_or("/").to_owned();
                let mut len = 0;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
                        break;
                    }
                    if let Some((k, v)) = header.split_once(':')
                        && k.eq_ignore_ascii_case("content-length")
                    {
                        len = v.trim().parse().unwrap_or(0);
                    }
                }
                let mut body = vec![0; len];
                let _ = reader.read_exact(&mut body);
                let body = String::from_utf8_lossy(&body).into_owned();
                let reply = if method == "GET" && path.starts_with("/api/state?") {
                    state.lock().unwrap().clone()
                } else if method == "GET" && path == "/api/runtime/workers" {
                    let mut stored = state.lock().unwrap();
                    let mut current: serde_json::Value = serde_json::from_str(&stored).unwrap();
                    current["discovery"]["providers"][0]["canRunChildTask"] = true.into();
                    *stored = current.to_string();
                    current["discovery"].to_string()
                } else if method == "GET" && path.starts_with("/api/act-as") {
                    let stored: serde_json::Value = serde_json::from_str(&state.lock().unwrap()).unwrap();
                    stored["catalog"].to_string()
                } else {
                    if method == "POST" && path.starts_with("/api/") {
                        posts.lock().unwrap().push((path.clone(), body.clone()));
                    }
                    if path == "/api/preferences" {
                        let patch: serde_json::Value = serde_json::from_str(&body).unwrap();
                        let mut stored = state.lock().unwrap();
                        let mut current: serde_json::Value = serde_json::from_str(&stored).unwrap();
                        for (key, value) in patch.as_object().unwrap() {
                            current["preferences"][key] = value.clone();
                        }
                        *stored = current.to_string();
                    }
                    if path == "/api/project-chat/model" {
                        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
                        let mut stored = state.lock().unwrap();
                        let mut current: serde_json::Value = serde_json::from_str(&stored).unwrap();
                        if let Some(bots) = current["catalog"]["projectBots"].as_array_mut()
                            && let Some(bot) = bots.iter_mut().find(|bot| bot["id"] == v["id"])
                        {
                            bot["model"] = v["model"].clone();
                            *stored = current.to_string();
                        }
                        let reply = serde_json::json!({"model": v["model"]}).to_string();
                        let mut stream = stream;
                        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
                        continue;
                    }
                    if path == "/api/chat/selection" {
                        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
                        let mut current: serde_json::Value =
                            serde_json::from_str(&state.lock().unwrap()).unwrap();
                        current["selection"]["providerId"] = v["providerId"].clone();
                        current["selection"]["modelId"] = v["modelId"].clone();
                        current["selection"]["modelTitle"] = v["modelId"].clone();
                        if let Some(mode) = v.get("runtimeMode") {
                            current["selection"]["runtimeMode"] = mode.clone();
                        }
                        if let Some(opts) = v.get("options") {
                            current["selection"]["options"] = opts.clone();
                        }
                        *state.lock().unwrap() = current.to_string();
                    }
                    if path == "/api/preferences" { body } else { r#"{"ok":true}"#.to_owned() }
                };
                let mut stream = stream;
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                );
            }
        });
        format!("http://{addr}/")
    }

    fn runtime(origin: &str, page: Page, embedded: bool) -> Runtime<State> {
        runtime_sized(origin, page, embedded, (1180., 760.))
    }

    fn runtime_sized(origin: &str, page: Page, embedded: bool, size: (f32, f32)) -> Runtime<State> {
        let host = Host::new(
            Connection { endpoint: origin.into(), instance_id: String::new(), access_token: String::new() },
            None,
        )
        .unwrap();
        let client = DesktopClient::new(origin, "", "", None, None).unwrap();
        let mut s = State::new(host, client, embedded, true);
        s.page = page;
        let data = s.surfaces.client.fetch_lead_model_state().unwrap();
        s.surfaces.lead_model_data = Some(data);
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.frame(0.);
        rt
    }

    /// Runs the surfaces' background requests until `done`, rendering as the app does.
    fn pump(rt: &mut Runtime<State>, done: impl Fn(&State) -> bool) {
        let start = Instant::now();
        loop {
            rt.state.surfaces.poll(start.elapsed().as_secs_f64());
            super::project_model_poll(&mut rt.state);
            rt.invalidate();
            rt.frame(1. / 60.);
            if done(&rt.state) {
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(5), "fixture request did not finish");
            thread::sleep(Duration::from_millis(5));
        }
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
    }

    fn element(rt: &Runtime<State>, key: &str) -> Option<rune::ElementInfo> {
        rt.elements().into_iter().find(|e| !e.exiting && e.key.as_deref() == Some(key))
    }

    fn press(rt: &mut Runtime<State>, key: &str) {
        let [x, y, w, h] = element(rt, key).unwrap_or_else(|| panic!("no {key}")).rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(0.);
    }

    fn key(rt: &mut Runtime<State>, key: Key) {
        rt.key(KeyEvent { key, mods: Default::default() });
        rt.frame(0.);
    }

    fn focused_key(rt: &Runtime<State>) -> Option<String> {
        rt.elements().into_iter().find(|e| !e.exiting && e.focused).and_then(|e| e.key)
    }

    fn visible_model_keys(rt: &Runtime<State>) -> Vec<String> {
        let mut keys: Vec<_> = rt
            .elements()
            .into_iter()
            .filter(|e| !e.exiting)
            .filter_map(|e| {
                let key = e.key?;
                key.starts_with("composer-model-opt/").then_some((e.rect[1], key))
            })
            .collect();
        keys.sort_by(|a, b| a.0.total_cmp(&b.0));
        keys.into_iter().map(|(_, key)| key).collect()
    }

    fn rich_host_state(work: &str, runtime_mode: &str) -> String {
        serde_json::json!({
            "coordinator": {"backend": "tot-t3", "selection": {"modelId": "opus"}},
            "work": serde_json::from_str::<serde_json::Value>(work).unwrap(),
            "selection": {
                "providerId": "codex",
                "modelId": "gpt-6.1-terra",
                "modelTitle": "gpt-6.1-terra",
                "runtimeMode": runtime_mode,
                "options": {"effort": "high"}
            },
            "discovery": {
                "providers": [
                    {
                        "providerInstanceId": "codex",
                        "driverKind": "codex",
                        "displayName": "Codex",
                        "canRunChildTask": true,
                        "models": [
                            {"id": "gpt-6.2-sol", "label": "GPT-6.2-Sol"},
                            {
                                "id": "gpt-6.1-terra",
                                "options": [
                                    {
                                        "type": "select",
                                        "id": "effort",
                                        "label": "Reasoning",
                                        "options": [
                                            {"id": "low", "label": "Low"},
                                            {"id": "high", "label": "High"}
                                        ]
                                    }
                                ]
                            },
                            {"id": "gpt-6.1-sol", "label": "GPT-6.1-Sol"},
                            {"id": "gpt-6-sol", "label": "GPT-6-Sol"}
                        ]
                    },
                    {
                        "providerInstanceId": "claude",
                        "driverKind": "claudeAgent",
                        "displayName": "Claude",
                        "canRunChildTask": true,
                        "models": [
                            {"id": "claude-opus-5-5"}
                        ]
                    }
                ]
            }
        })
        .to_string()
    }

    #[test]
    fn reasoning_choice_keeps_the_runtime_mode_and_other_provider_options() {
        let mut value: serde_json::Value = serde_json::from_str(&host_state("tot-t3", "gpt-5", "[]")).unwrap();
        value["selection"]["runtimeMode"] = "approval-required".into();
        value["selection"]["options"] = serde_json::json!({"fast": true});
        value["discovery"]["providers"][0]["models"][0]["options"] = serde_json::json!([
            {"type":"select","id":"effort","label":"Reasoning effort","options":[{"id":"high","label":"High"},{"id":"low","label":"Low"}]},
            {"type":"boolean","id":"fast","label":"Fast mode","currentValue":false}
        ]);
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(value.to_string())), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        pump(&mut rt, |s| s.surfaces.lead_model_data.is_some());
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        press(&mut rt, "composer-option/effort/\"low\"");
        pump(&mut rt, |s| !s.surfaces.composer_model_switching);
        let writes = posts.lock().unwrap();
        let (_, body) = writes.iter().find(|(path, _)| path == "/api/chat/selection").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body, serde_json::json!({"providerId":"codex","modelId":"gpt-5",
            "runtimeMode":"approval-required","options":{"fast":true,"effort":"low"}}));
    }

    #[test]
    fn main_composer_picker_changes_the_lead_model_through_the_settings_path() {
        let state = Arc::new(Mutex::new(host_state("tot-t3", "gpt-5", "[]")));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(state.clone(), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);

        let chip = element(&rt, "composer-model").expect("the main composer shows its model");
        assert_eq!(chip.role, "button");
        assert_eq!(chip.label.as_deref(), Some("Model: GPT-5"));
        let composer = element(&rt, "composer").unwrap().rect;
        assert!(chip.rect[1] >= composer[1] + composer[3], "the model row sits below the composer row");

        press(&mut rt, "composer-model");
        assert!(rt.state.surfaces.composer_model_open);
        pump(&mut rt, |s| s.surfaces.lead_model_data.is_some() && !s.surfaces.lead_model_load.is_pending());
        assert!(element(&rt, "composer-model-list").is_some());
        assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("composer-model-search")));
        let current = element(&rt, "composer-model-opt/codex/gpt-5").unwrap();
        assert_eq!(current.label.as_deref(), Some("GPT-5, current"));

        press(&mut rt, "composer-model-opt/codex/gpt-5-mini");
        assert!(rt.state.surfaces.composer_model_open);
        // A fast local fixture can finish the change before the next frame.
        assert!(rt.state.surfaces.composer_model_switching
            || rt.state.surfaces.lead_model_label().as_deref() == Some("GPT-5 Mini"));
        pump(&mut rt, |s| s.surfaces.lead_model_label().as_deref() == Some("GPT-5 Mini"));
        let selections: Vec<_> = posts
            .lock()
            .unwrap()
            .iter()
            .filter(|(p, _)| p == "/api/chat/selection")
            .map(|(_, b)| serde_json::from_str::<serde_json::Value>(b).unwrap())
            .collect();
        assert_eq!(selections.len(), 1);
        assert_eq!(selections[0]["providerId"], "codex");
        assert_eq!(selections[0]["modelId"], "gpt-5-mini");
        assert!(rt.state.surfaces.composer_model_open);
        assert!(element(&rt, "composer-model-list").is_some());
        let [x, y, w, h] = element(&rt, "message").unwrap().rect;
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(0.);
        assert!(!rt.state.surfaces.composer_model_open);
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(), Some("Model: GPT-5 Mini"));
        // Settings › Providers reads the same choice.
        assert_eq!(rt.state.surfaces.lead_model_label().as_deref(), Some("GPT-5 Mini"));
    }

    #[test]
    fn main_picker_accepts_a_next_turn_model_during_a_reply() {
        let mut data: serde_json::Value = serde_json::from_str(&host_state("tot-t3", "gpt-5", "[]")).unwrap();
        data["coordinator"]["session"] = serde_json::json!({"state": "running"});
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(data.to_string())), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        rt.update(|s, _| s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
            id: "main".into(), state: "running".into(), thread_id: Some("thread".into()),
            active_run_id: Some("run".into()), ..Default::default()
        })));
        rt.frame(0.);
        assert!(super::main_reply_in_progress(&rt.state));
        assert!(element(&rt, "composer-model-status").is_none());
        press(&mut rt, "composer-model");
        press(&mut rt, "composer-model-opt/codex/gpt-5-mini");
        pump(&mut rt, |s| s.surfaces.lead_model_label().as_deref() == Some("GPT-5 Mini"));
        assert_eq!(selection_posts(&posts).len(), 1);
        assert!(rt.state.surfaces.composer_model_open);
        assert!(rt.state.surfaces.composer_model_error.is_none());
    }

    #[test]
    fn stars_save_without_selecting_a_model_and_survive_reopening() {
        let state = Arc::new(Mutex::new(host_state("tot-t3", "gpt-5", "[]")));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(state, posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        press(&mut rt, "composer-model");
        for id in ["gpt-5", "gpt-5-mini", "gpt-5"] {
            press(&mut rt, &format!("model-star/codex/{id}"));
        }
        assert!(rt.state.surfaces.composer_model_open);
        let mini = "model-star/codex/gpt-5-mini";
        assert!(element(&rt, mini).unwrap().label.unwrap().starts_with("Unfavorite"));
        pump(&mut rt, |s| s.surfaces.saving_favorites.is_none() && !s.surfaces.lead_model_load.is_pending());
        press(&mut rt, "composer-model");
        press(&mut rt, "composer-model");
        press(&mut rt, "models-section/Favorites");
        assert_eq!(visible_model_keys(&rt), ["composer-model-opt/codex/gpt-5-mini"]);
        let calls = posts.lock().unwrap();
        assert!(!calls.iter().any(|(p, _)| p == "/api/chat/selection" || p == "/api/chat/catalog"));
        let last = calls.iter().rev().find(|(p, _)| p == "/api/preferences").unwrap();
        let body: serde_json::Value = serde_json::from_str(&last.1).unwrap();
        assert_eq!(body["favoriteModels"], serde_json::json!([{"providerId":"codex","modelId":"gpt-5-mini"}]));
    }

    #[test]
    fn running_work_and_the_coordinator_lock_the_picker_and_send_nothing() {
        let state = Arc::new(Mutex::new(host_state("tot-t3", "gpt-5", r#"[{"status":"running"}]"#)));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(state.clone(), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        assert!(element(&rt, "composer-model-status").is_none());
        press(&mut rt, "composer-model");
        assert!(rt.state.surfaces.composer_model_open);
        assert!(element(&rt, "composer-model-list").is_some());
        rt.state.surfaces.close_composer_model_picker();
        rt.invalidate();
        rt.frame(0.);

        // Work finishes: the next press opens on fresh state.
        *state.lock().unwrap() = host_state("tot-t3", "gpt-5", r#"[{"status":"interrupted"}]"#);
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| s.surfaces.composer_model_open);

        // A coordinator-managed model reads as plain text, never a control.
        *state.lock().unwrap() = host_state("tot-provider", "gpt-5", "[]");
        rt.state.surfaces.close_composer_model_picker();
        rt.state.surfaces.request_lead_model_load();
        pump(&mut rt, |s| s.surfaces.lead_model_data.as_ref().is_some_and(|lm| lm.is_coordinator_managed()));
        let chip = element(&rt, "composer-model").unwrap();
        assert_ne!(chip.role, "button");
        assert!(chip.label.unwrap().contains("Managed by the Tot coordinator"));
        press(&mut rt, "composer-model");
        assert!(!rt.state.surfaces.composer_model_open);
        assert!(!posts.lock().unwrap().iter().any(|(p, _)| p.ends_with("/selection")));
    }

    #[test]
    fn main_conversation_offers_the_lead_model_on_desktop_and_phone() {
        let state = Arc::new(Mutex::new(host_state("tot-t3", "gpt-5", "[]")));
        let origin = fixture(state, Arc::new(Mutex::new(Vec::new())));
        let mut rt = runtime(&origin, Page::Main, false);
        assert!(element(&rt, "composer-model").is_some());
        // A project conversation runs on its own provider session: no picker there.
        rt.state.catalog = serde_json::from_value(serde_json::json!({
            "projectBots": [{"id": "project", "name": "Field Notes", "threadId": "bot-thread"}]
        }))
        .unwrap();
        rt.state.page = Page::Project("project".into());
        rt.invalidate();
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert!(element(&rt, "composer").is_some(), "the project conversation keeps its composer");
        assert!(element(&rt, "composer-model").is_none());
        // The phone uses the same scoped lead model.
        let phone = runtime(&origin, Page::Main, true);
        assert!(element(&phone, "composer-model").is_some());
        rt.state.page = Page::Main;
        rt.state.surfaces.lead_model_data = None;
        rt.invalidate();
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert!(element(&rt, "composer-model").is_none());
    }

    #[test]
    fn inset_search_field_is_aligned_and_focusable_from_icon() {
        let state = Arc::new(Mutex::new(rich_host_state("[]", "full-access")));
        let origin = fixture(state, Arc::new(Mutex::new(Vec::new())));
        let mut rt = runtime(&origin, Page::Main, false);

        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());

        let list = element(&rt, "composer-model-list").unwrap().rect;
        let field = element(&rt, "composer-model-search-field").unwrap().rect;
        let icon = element(&rt, "composer-model-search-icon").unwrap().rect;
        let input = element(&rt, "composer-model-search").unwrap().rect;

        // Inset inside the popover header rather than flush with the popover edge.
        assert!(field[0] >= list[0] + 8., "field left inset: field={field:?} list={list:?}");
        assert!(field[0] + field[2] <= list[0] + list[2] - 8., "field right inset: field={field:?} list={list:?}");
        assert!(field[1] >= list[1] + 6., "field top inset: field={field:?} list={list:?}");

        // Search icon and single-line text input share the same vertical centerline inside the well.
        let field_cy = field[1] + field[3] / 2.;
        let icon_cy = icon[1] + icon[3] / 2.;
        let input_cy = input[1] + input[3] / 2.;
        assert!((icon_cy - field_cy).abs() <= 0.5, "icon_cy={icon_cy} field_cy={field_cy}");
        assert!((input_cy - field_cy).abs() <= 0.5, "input_cy={input_cy} field_cy={field_cy}");
        assert!((icon_cy - input_cy).abs() <= 0.5, "icon_cy={icon_cy} input_cy={input_cy}");
        assert!(input[3] >= 28., "search input fills the vertical hit area: {input:?}");

        // Moving focus to another control and clicking the icon returns focus to the search input.
        press(&mut rt, "models-section/Codex");
        assert_ne!(focused_key(&rt).as_deref(), Some("composer-model-search"));
        press(&mut rt, "composer-model-search-icon");
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"));
    }

    #[test]
    fn model_search_matches_displayed_spacing_and_hyphens_and_supports_keyboard() {
        // Direct matcher assertions for displayed spacing, hyphens, versions, and providers.
        assert!(matches_model_search("gpt-6.1-terra", "gpt-6.1-terra", "Codex", "codex", "6.1 Terra"));
        assert!(matches_model_search("gpt-6.1-terra", "gpt-6.1-terra", "Codex", "codex", "6.1-terra"));
        assert!(matches_model_search("gpt-6.2-sol", "GPT-6.2-Sol", "Codex", "codex", "6.2 sol"));
        assert!(matches_model_search("gpt-6.2-sol", "GPT-6.2-Sol", "Codex", "codex", "6.2-Sol"));
        assert!(matches_model_search("gpt-6-sol", "GPT-6-Sol", "Codex", "codex", "6-sol"));
        assert!(matches_model_search("gpt-6-sol", "GPT-6-Sol", "Codex", "codex", "6 sol"));
        assert!(!matches_model_search("gpt-6.2-sol", "GPT-6.2-Sol", "Codex", "codex", "6-sol"));
        assert!(!matches_model_search("gpt-6.1-sol", "GPT-6.1-Sol", "Codex", "codex", "6 sol"));
        assert!(matches_model_search("claude-opus-5-5", "claude-opus-5-5", "Claude", "claudeAgent", "Opus 5.5"));
        assert!(matches_model_search("claude-opus-5-5", "claude-opus-5-5", "Claude", "claudeAgent", "opus-5-5"));
        assert!(matches_model_search("gpt-6.1-terra", "gpt-6.1-terra", "Codex", "codex", "codex terra"));

        let state = Arc::new(Mutex::new(rich_host_state("[]", "full-access")));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(state, posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);

        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"));

        // Typing a displayed space-separated label finds the hyphenated id.
        key(&mut rt, Key::Text("6.1 Terra".into()));
        assert_eq!(visible_model_keys(&rt), ["composer-model-opt/codex/gpt-6.1-terra"]);
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"), "still focused after typing");

        // First Escape clears the search query without closing the picker and keeps focus.
        key(&mut rt, Key::Escape);
        assert!(rt.state.surfaces.composer_model_open);
        assert!(rt.state.surfaces.composer_model_search.text.is_empty());
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"));
        assert_eq!(visible_model_keys(&rt).len(), 4);

        // Space instead of displayed hyphen matches 6.2-Sol, and clear keeps focus.
        key(&mut rt, Key::Text("6.2 sol".into()));
        assert_eq!(visible_model_keys(&rt), ["composer-model-opt/codex/gpt-6.2-sol"]);
        press(&mut rt, "composer-model-search-clear");
        assert!(rt.state.surfaces.composer_model_search.text.is_empty());
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"));

        // Displayed version formatting ("Opus 5.5" from "claude-opus-5-5") matches.
        key(&mut rt, Key::Text("opus 5.5".into()));
        assert_eq!(visible_model_keys(&rt), ["composer-model-opt/claude/claude-opus-5-5"]);
        key(&mut rt, Key::Escape);

        // Down/Up moves between the search input and visible model rows.
        key(&mut rt, Key::Down);
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-opt/codex/gpt-6.2-sol"));
        key(&mut rt, Key::Down);
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-opt/codex/gpt-6.1-terra"));
        key(&mut rt, Key::Up);
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-opt/codex/gpt-6.2-sol"));
        key(&mut rt, Key::Up);
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"));

        // Enter in search selects the top matching model.
        key(&mut rt, Key::Text("6.2 sol".into()));
        key(&mut rt, Key::Enter);
        pump(&mut rt, |s| !s.surfaces.composer_model_switching);
        assert!(rt.state.surfaces.composer_model_open);
        let selections: Vec<_> = posts
            .lock()
            .unwrap()
            .iter()
            .filter(|(p, _)| p == "/api/chat/selection")
            .map(|(_, b)| serde_json::from_str::<serde_json::Value>(b).unwrap())
            .collect();
        assert_eq!(selections.len(), 1);
        assert_eq!(selections[0]["modelId"], "gpt-6.2-sol");

        // Escape clears the search before dismissing the picker.
        key(&mut rt, Key::Escape);
        assert!(rt.state.surfaces.composer_model_open);
        assert_eq!(focused_key(&rt).as_deref(), Some("composer-model-search"));
        key(&mut rt, Key::Escape);
        assert!(!rt.state.surfaces.composer_model_open);
        assert_eq!(focused_key(&rt).as_deref(), Some("message"));
    }

    #[test]
    fn picker_keeps_options_open_without_access_controls() {
        // Selected option label stays primary readable ink in both light and dark themes, even
        // when disabled/locked, while unselected disabled items dim to muted.
        for dark in [true, false] {
            let c = ThemeColors::new(dark);
            assert_eq!(choice_row_text_color(true, false, &c), c.text);
            assert_eq!(choice_row_text_color(true, true, &c), c.text);
            assert_eq!(choice_row_text_color(false, false, &c), c.secondary);
            assert_eq!(choice_row_text_color(false, true, &c), c.muted);
        }

        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(rich_host_state("[]", "full-access"))), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        assert!(!rt.elements().iter().any(|e| e.key.as_deref().is_some_and(|k| k.starts_with("composer-access-"))));
        for effort in ["low", "high"] {
            press(&mut rt, &format!(r#"composer-option/effort/"{effort}""#));
            pump(&mut rt, |s| !s.surfaces.composer_model_switching);
            assert!(rt.state.surfaces.composer_model_open);
            assert_eq!(selection_posts(&posts).last().unwrap()["options"]["effort"], effort);
        }
    }

    fn selection_posts(posts: &Arc<Mutex<Vec<(String, String)>>>) -> Vec<serde_json::Value> {
        posts.lock().unwrap().iter()
            .filter(|(p, _)| p == "/api/chat/selection")
            .map(|(_, b)| serde_json::from_str(b).unwrap())
            .collect()
    }

    fn open_providers_settings(rt: &mut Runtime<State>) {
        rt.state.open_surface(crate::desktop_surfaces::DesktopSurface::Settings);
        rt.state.surfaces.select_settings_tab(crate::desktop_surfaces::SettingsTab::Providers);
        pump(rt, |s| !s.surfaces.lead_model_load.is_pending() && !s.surfaces.providers_load.is_pending());
    }

    /// A chosen row or segment is drawn lifted on the active fill.
    fn chosen(rt: &Runtime<State>, key: &str) -> bool {
        let fill = element(rt, key).unwrap_or_else(|| panic!("no {key}")).fill;
        [true, false].into_iter().any(|dark| fill == ThemeColors::new(dark).active)
    }

    fn close_surface(rt: &mut Runtime<State>) {
        rt.state.surfaces.active = None;
        rt.invalidate();
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
    }

    #[test]
    fn settings_worker_model_is_independent_of_an_active_lead() {
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(rich_host_state(r#"[{"status":"running"}]"#, "full-access"))), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        open_providers_settings(&mut rt);
        press(&mut rt, "worker-model-picker-toggle");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        press(&mut rt, "composer-model-opt/codex/gpt-6.1-terra");
        pump(&mut rt, |s| !s.surfaces.worker_model_locked());
        assert!(element(&rt, "composer-access-full-access").is_none());
        press(&mut rt, r#"composer-option/effort/"low""#);
        pump(&mut rt, |s| !s.surfaces.worker_model_locked());
        let lm = rt.state.surfaces.lead_model_data.as_ref().unwrap();
        assert_eq!(lm.worker_model.as_ref().unwrap().options["effort"], "low");
        assert_eq!(lm.selection.as_ref().unwrap().options["effort"], "high");
        press(&mut rt, "worker-model-follow");
        pump(&mut rt, |s| !s.surfaces.worker_model_locked());
        assert!(rt.state.surfaces.worker_model_picker_open);
        assert!(rt.state.surfaces.lead_model_data.as_ref().unwrap().worker_model.is_none());
        assert!(selection_posts(&posts).is_empty());
    }

    #[test]
    fn settings_uses_the_shared_picker_and_targets_main_over_a_project() {
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(rich_host_state("[]", "full-access"))), posts.clone());
        let mut rt = runtime(&origin, Page::Project("field-notes".into()), false);
        rt.state.catalog = serde_json::from_value(serde_json::json!({
            "projectModelPicker": true, "projectBots": [{"id":"field-notes","name":"Field Notes"}]
        })).unwrap();
        open_providers_settings(&mut rt);
        press(&mut rt, "lead-model-picker-toggle");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        assert!(element(&rt, "composer-model-list").is_some());
        assert!(element(&rt, "project-model-follow").is_none());
        assert!(element(&rt, "models-section/All").is_none());
        assert_eq!(visible_model_keys(&rt).len(), 4);
        press(&mut rt, "models-section/Favorites");
        assert!(visible_model_keys(&rt).is_empty());
        press(&mut rt, "models-section/Claude");
        assert_eq!(visible_model_keys(&rt), ["composer-model-opt/claude/claude-opus-5-5"]);
        press(&mut rt, "composer-model-opt/claude/claude-opus-5-5");
        pump(&mut rt, |s| !s.surfaces.composer_model_switching);
        assert_eq!(selection_posts(&posts)[0]["modelId"], "claude-opus-5-5");
        assert!(rt.state.catalog.project_bots[0].model.is_none());
    }

    #[test]
    fn settings_reasoning_persists_the_selected_models_value_and_stays_in_step_with_the_composer() {
        let state = Arc::new(Mutex::new(rich_host_state("[]", "full-access")));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(state.clone(), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(),
            Some("Model: gpt-6.1-terra, reasoning High"));

        open_providers_settings(&mut rt);
        let toggle = element(&rt, "lead-model-picker-toggle").unwrap();
        assert_eq!(toggle.label.as_deref(), Some("Lead model: gpt-6.1-terra"));
        assert!(chosen(&rt, "lead-reasoning/high"));
        assert!(!chosen(&rt, "lead-reasoning/low"));

        press(&mut rt, "lead-reasoning/low");
        pump(&mut rt, |s| !s.surfaces.composer_model_switching && !s.surfaces.mutation.is_pending()
            && s.surfaces.lead_model_data.as_ref().and_then(|lm| lm.current_reasoning())
                .is_some_and(|(_, v)| v == Some(serde_json::json!("low"))));
        // The exact provider-advertised value for the exact selected model, keeping access.
        assert_eq!(selection_posts(&posts), [serde_json::json!({"providerId":"codex","modelId":"gpt-6.1-terra",
            "runtimeMode":"full-access","options":{"effort":"low"}})]);
        // The host's saved main selection (what the next main turn uses) now carries it.
        let saved: serde_json::Value = serde_json::from_str(&state.lock().unwrap()).unwrap();
        assert_eq!(saved["selection"]["options"], serde_json::json!({"effort": "low"}));
        assert!(chosen(&rt, "lead-reasoning/low"));
        // Choosing the already-selected value sends nothing more.
        press(&mut rt, "lead-reasoning/low");
        assert_eq!(selection_posts(&posts).len(), 1);

        // The composer reads the same setting, and its own change shows up in Settings.
        close_surface(&mut rt);
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(),
            Some("Model: gpt-6.1-terra, reasoning Low"));
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        assert!(chosen(&rt, "composer-option/effort/\"low\""));
        press(&mut rt, "composer-option/effort/\"high\"");
        pump(&mut rt, |s| !s.surfaces.composer_model_switching
            && s.surfaces.lead_model_data.as_ref().and_then(|lm| lm.current_reasoning())
                .is_some_and(|(_, v)| v == Some(serde_json::json!("high"))));
        assert_eq!(selection_posts(&posts)[1]["options"], serde_json::json!({"effort": "high"}));
        rt.state.surfaces.close_composer_model_picker();
        open_providers_settings(&mut rt);
        assert!(chosen(&rt, "lead-reasoning/high"));
    }

    #[test]
    fn settings_reasoning_handles_models_without_it_and_locks_with_the_lead_model() {
        let mut value: serde_json::Value = serde_json::from_str(&rich_host_state("[]", "full-access")).unwrap();
        value["selection"]["modelId"] = "gpt-6.2-sol".into();
        value["selection"]["options"] = serde_json::json!({});
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(value.to_string())), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(), Some("Model: GPT-6.2-Sol"));
        open_providers_settings(&mut rt);
        assert!(element(&rt, "lead-reasoning-row").is_none());
        assert!(!rt.elements().iter().any(|e| e.key.as_deref().is_some_and(|k| k.starts_with("lead-reasoning/"))));
        // Values a model doesn't advertise are never written.
        rt.state.surfaces.choose_lead_reasoning(serde_json::json!("low"));
        assert!(selection_posts(&posts).is_empty());

        // Running work locks reasoning just like the model itself.
        let locked = Arc::new(Mutex::new(rich_host_state(r#"[{"status":"running"}]"#, "full-access")));
        let locked_posts = Arc::new(Mutex::new(Vec::new()));
        let mut rt = runtime(&fixture(locked, locked_posts.clone()), Page::Main, false);
        open_providers_settings(&mut rt);
        assert!(!element(&rt, "lead-reasoning/low").unwrap().focusable);
        press(&mut rt, "lead-reasoning/low");
        rt.state.surfaces.choose_lead_reasoning(serde_json::json!("low"));
        assert!(selection_posts(&locked_posts).is_empty());
    }

    #[test]
    fn switching_models_carries_reasoning_only_when_the_new_model_offers_it() {
        let mut value: serde_json::Value = serde_json::from_str(&rich_host_state("[]", "auto")).unwrap();
        value["selection"]["options"] = serde_json::json!({"effort": "low"});
        value["discovery"]["providers"][1]["models"] = serde_json::json!([
            {"id": "claude-opus-5-5", "options": [
                {"type":"select","id":"thought_level","label":"Thinking level","options":[{"id":"low","label":"Low"},{"id":"max","label":"Max"}]},
                {"type":"boolean","id":"thinking","label":"Thinking","currentValue":true}
            ]},
            {"id": "claude-haiku-5-5", "options": [
                {"type":"select","id":"effort","label":"Effort","options":[{"id":"medium","label":"Medium"}]}
            ]}
        ]);
        let state = Arc::new(Mutex::new(value.to_string()));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let mut rt = runtime(&fixture(state.clone(), posts.clone()), Page::Main, false);

        // Across providers: the same advertised value carries, other options keep their defaults.
        rt.state.surfaces.choose_lead_model("claude".into(), "claude-opus-5-5".into(), "Opus".into());
        pump(&mut rt, |s| !s.surfaces.composer_model_switching);
        assert_eq!(selection_posts(&posts)[0], serde_json::json!({"providerId":"claude","modelId":"claude-opus-5-5",
            "options":{"thought_level":"low","thinking":true}}));
        rt.state.surfaces.request_lead_model_load();
        pump(&mut rt, |s| s.surfaces.lead_model_data.as_ref().and_then(|lm| lm.selection.as_ref())
            .is_some_and(|sel| sel.model_id == "claude-opus-5-5") && !s.surfaces.lead_model_load.is_pending());

        // An unsupported value isn't forced: the host applies the new model's own default.
        rt.state.surfaces.choose_lead_model("claude".into(), "claude-haiku-5-5".into(), "Haiku".into());
        pump(&mut rt, |s| !s.surfaces.composer_model_switching);
        assert_eq!(selection_posts(&posts)[1], serde_json::json!({"providerId":"claude","modelId":"claude-haiku-5-5"}));
    }

    #[test]
    fn composer_keeps_connected_providers_visible_while_models_are_missing() {
        let mut value: serde_json::Value = serde_json::from_str(&rich_host_state("[]", "approval-required")).unwrap();
        value["discovery"]["providers"].as_array_mut().unwrap().push(serde_json::json!({
            "providerInstanceId": "antigravity", "driverKind": "antigravity", "displayName": "Antigravity",
            "canRunChildTask": true, "models": []
        }));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(Arc::new(Mutex::new(value.to_string())), posts.clone());
        let mut rt = runtime(&origin, Page::Main, false);
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        press(&mut rt, "models-section/Antigravity");
        assert!(visible_model_keys(&rt).is_empty());
        assert!(element(&rt, "composer-refresh-providers").is_some());
        assert!(selection_posts(&posts).is_empty());
    }

    #[test]
    fn picker_recovers_selected_provider_while_another_is_ready() {
        let mut state: serde_json::Value = serde_json::from_str(&host_state("tot-t3", "gpt-5", "[]")).unwrap();
        state["discovery"]["providers"][0]["canRunChildTask"] = false.into();
        state["discovery"]["providers"].as_array_mut().unwrap().push(serde_json::json!({
            "providerInstanceId": "claudeAgent", "canRunChildTask": true, "models": [{"id": "opus"}]
        }));
        state["catalog"] = serde_json::json!({
            "projectModelPicker": true, "projectBots": [{"id": "notes", "name": "Notes"}]
        });
        let origin = fixture(Arc::new(Mutex::new(state.to_string())), Default::default());
        let mut rt = runtime_sized(&origin, Page::Project("notes".into()), true, (1100., 734.));
        rt.state.catalog = rt.state.host.catalog(false, Some("notes")).unwrap();
        rt.invalidate();
        rt.frame(0.);
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| s.surfaces.lead_model_data.as_ref().unwrap().current_model().is_some());
        assert!(element(&rt, "composer-model-opt/codex/gpt-5").is_some());
    }

    #[test]
    fn project_model_picker_saves_levels_and_can_follow_tot_again() {
        let mut value: serde_json::Value = serde_json::from_str(&rich_host_state("[]", "approval-required")).unwrap();
        value["discovery"]["providers"].as_array_mut().unwrap().push(serde_json::json!({
            "providerInstanceId": "antigravity", "driverKind": "antigravity", "displayName": "Antigravity", "canRunChildTask": true,
            "models": [{"id": "gemini-4-neon", "label": "Gemini 4 Neon", "options": [
                {"type":"select","id":"thought_level","label":"Thinking level","currentValue":"low",
                 "options":[{"id":"low","label":"Low"},{"id":"high","label":"High"}]},
                {"type":"select","id":"mode","label":"Mode","options":[{"id":"yolo","label":"YOLO"}]}
            ]}]
        }));
        value["catalog"] = serde_json::json!({
            "projectModelPicker": true,
            "projectBots": [{"id":"field-notes","name":"Field Notes"},{"id":"shop","name":"Shop"}]
        });
        let state = Arc::new(Mutex::new(value.to_string()));
        let posts = Arc::new(Mutex::new(Vec::new()));
        let origin = fixture(state, posts.clone());
        let page = Page::Project("field-notes".into());
        let mut rt = runtime_sized(&origin, page.clone(), true, (390., 650.));
        rt.state.catalog = rt.state.host.catalog(false, Some("field-notes")).unwrap();
        rt.invalidate();
        rt.frame(0.);
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(), Some("Project bot model: Follow Tot"));
        press(&mut rt, "composer-model");
        assert!(element(&rt, "project-model-follow").is_some());
        press(&mut rt, "models-section/Antigravity");
        press(&mut rt, "composer-model-opt/antigravity/gemini-4-neon");
        pump(&mut rt, |s| s.catalog.project_bots[0].model.as_ref().is_some_and(|m| m.model_id == "gemini-4-neon"));
        assert!(!chosen(&rt, "composer-option/thought_level/\"high\""));
        assert!(element(&rt, "composer-option/mode/\"yolo\"").is_none());
        assert!(element(&rt, "composer-access-full-access").is_none());
        press(&mut rt, "composer-option/thought_level/\"high\"");
        pump(&mut rt, |s| s.catalog.project_bots[0].model.as_ref().is_some_and(|m| m.options.get("thought_level").and_then(|v| v.as_str()) == Some("high")));
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(),
            Some("Project bot model: Gemini 4 Neon, reasoning High"));
        assert!(rt.state.catalog.project_bots[1].model.is_none());

        let mut reopened = runtime(&origin, page, false);
        reopened.state.catalog = reopened.state.host.catalog(false, Some("field-notes")).unwrap();
        reopened.invalidate();
        reopened.frame(0.);
        press(&mut reopened, "composer-model");
        assert!(chosen(&reopened, "composer-option/thought_level/\"high\""));
        press(&mut reopened, "models-section/Codex");
        press(&mut reopened, "composer-model-opt/codex/gpt-6.1-terra");
        pump(&mut reopened, |s| s.catalog.project_bots[0].model.as_ref().is_some_and(|m| m.model_id == "gpt-6.1-terra"));
        assert!(element(&reopened, "composer-option/thought_level/\"high\"").is_none());
        press(&mut reopened, "composer-option/effort/\"low\"");
        pump(&mut reopened, |s| s.catalog.project_bots[0].model.as_ref().is_some_and(|m| m.options.get("effort").and_then(|v| v.as_str()) == Some("low")));
        assert!(reopened.state.surfaces.composer_model_open);
        press(&mut reopened, "project-model-follow");
        pump(&mut reopened, |s| s.catalog.project_bots[0].model.as_ref().is_none());
        assert_eq!(element(&reopened, "composer-model").unwrap().label.as_deref(), Some("Project bot model: Follow Tot"));
        assert_eq!(reopened.state.surfaces.lead_model_data.as_ref().unwrap().selection.as_ref().unwrap().options["effort"], "high");
        let writes = posts.lock().unwrap();
        let project_writes: Vec<serde_json::Value> = writes.iter().filter(|(path, _)| path == "/api/project-chat/model")
            .map(|(_, body)| serde_json::from_str(body).unwrap()).collect();
        assert_eq!(project_writes, [
            serde_json::json!({"id":"field-notes","model":{"providerId":"antigravity","modelId":"gemini-4-neon"}}),
            serde_json::json!({"id":"field-notes","model":{"providerId":"antigravity","modelId":"gemini-4-neon","options":{"thought_level":"high"}}}),
            serde_json::json!({"id":"field-notes","model":{"providerId":"codex","modelId":"gpt-6.1-terra"}}),
            serde_json::json!({"id":"field-notes","model":{"providerId":"codex","modelId":"gpt-6.1-terra","options":{"effort":"low"}}}),
            serde_json::json!({"id":"field-notes","model":null}),
        ]);
        assert!(!writes.iter().any(|(path, _)| path == "/api/chat/selection"));
    }

    #[test]
    fn narrow_picker_reaches_every_option_in_its_own_pane() {
        let state = Arc::new(Mutex::new(rich_host_state("[]", "full-access")));
        let origin = fixture(state, Arc::new(Mutex::new(Vec::new())));
        let mut rt = runtime_sized(&origin, Page::Main, true, (390., 560.));
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        assert!(element(&rt, "composer-model-opt/codex/gpt-6.1-terra").is_some());
        assert!(element(&rt, "composer-access-auto").is_none());

        press(&mut rt, "composer-model-pane/options");
        assert!(element(&rt, "composer-model-opt/codex/gpt-6.1-terra").is_none());
        let list = element(&rt, "composer-model-list").unwrap().rect;
        assert!(list[0] >= 0. && list[0] + list[2] <= 390., "popover fits the width: {list:?}");
        for key in ["composer-option/effort/\"low\""] {
            let row = element(&rt, key).unwrap_or_else(|| panic!("no {key}")).rect;
            assert!(row[1] >= list[1] && row[1] + row[3] <= list[1] + list[3], "{key} is visible: {row:?} in {list:?}");
        }

        // Searching returns to the model list.
        press(&mut rt, "composer-model-search-icon");
        key(&mut rt, Key::Text("sol".into()));
        assert!(!rt.state.surfaces.composer_model_options_pane);
        assert!(element(&rt, "composer-model-opt/codex/gpt-6.2-sol").is_some());
    }

    #[test]
    fn wide_picker_keeps_options_beside_the_list_on_one_surface() {
        let state = Arc::new(Mutex::new(rich_host_state("[]", "full-access")));
        let mut rt = runtime_sized(&fixture(state, Arc::new(Mutex::new(Vec::new()))), Page::Main, false, (1180., 520.));
        press(&mut rt, "composer-model");
        pump(&mut rt, |s| !s.surfaces.lead_model_load.is_pending());
        assert!(element(&rt, "composer-model-panes").is_none());
        let list = element(&rt, "composer-model-list").unwrap().rect;
        let current = element(&rt, "composer-model-current").unwrap();
        assert_eq!(current.label.as_deref(), Some("Options for gpt-6.1-terra"));
        let option = element(&rt, r#"composer-option/effort/"low""#).unwrap().rect;
        let model = element(&rt, "composer-model-opt/codex/gpt-6.1-terra").unwrap().rect;
        assert!(option[0] > model[0] + model[2], "options sit right of the list");
        assert!(option[0] + option[2] <= list[0] + list[2]);
        crate::tests::settle(&mut rt);
        assert!(element(&rt, "composer-model-search").unwrap().rect[1] >= 52.);
        crate::tests::capture_surface(&mut rt, "models", 1180, 520);
    }
}
