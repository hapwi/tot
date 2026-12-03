//! The main conversation composer's model picker: Tot's lead model, read and changed through
//! the same state, catalog and checks as Settings › Providers.

use super::{Colors, selected_fill, well};
use crate::{Page, State, activity, icons};
use rune::{Cursor, El, Key, TextStyle, col, el, icon, row, text, text_input};

const CHIP: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
const GROUP: TextStyle = TextStyle::new(11., 500.).lh(14.);
const ROW: TextStyle = TextStyle::new(13., 400.).lh(18.);

/// Only Tot's main conversation runs on the lead model. A project's conversation and a
/// worker run on their own provider sessions, which this client can't switch, so those
/// routes get no picker rather than one that would quietly change Tot's model instead.
pub(crate) fn shows_picker(s: &State) -> bool {
    !s.embedded && s.can_chat && s.page == Page::Main && s.surfaces.lead_model_data.is_some()
}

/// Tot's own turn in progress: its session keeps the model it started with.
fn turn_lock(s: &State) -> Option<&'static str> {
    let replying = s.outbox.is_sending(&Page::Main)
        || activity::active_thread_working(
            &Page::Main,
            &s.catalog,
            &s.decisions,
            s.activity.coordinator_session(),
        );
    replying.then_some("Tot is replying. Change the model once this turn finishes.")
}

/// The composer with its model row under it, and the model list above it while open.
/// Routes without a picker get the composer back untouched.
pub(crate) fn with_model_strip(s: &State, c: &Colors, width: f32, composer: El) -> El {
    if s.embedded || !s.can_chat {
        return if let Some(preview) = super::message_actions::preview(s, c) {
            col().w(width).child(preview).child(composer)
        } else { composer };
    }
    let mut stack = col().key("composer-stack").w(width).items_center().gap(6.);
    if let Some(preview) = super::message_actions::preview(s, c) { stack = stack.child(preview); }
    let model = shows_picker(s);
    if s.stash.open {
        stack = stack.child(super::composer_stash::panel(s, c));
    } else if model && s.surfaces.composer_model_open {
        stack = stack.child(model_list(s, c));
    }
    let mut tools = if model { model_strip(s, c) } else { row().w_full().px(6.) };
    tools = tools.child(super::composer_stash::chip(c));
    if let Some(stop) = super::turn_control::button(s, c) {
        tools = tools.child(el().grow(1.)).child(stop);
    }
    if let Some(message) = super::turn_control::error(s) {
        stack = stack.child(text(message.to_owned()).font(META).color(c.waiting).wrap());
    }
    stack.child(composer).child(tools)
}

fn model_strip(s: &State, c: &Colors) -> El {
    let surfaces = &s.surfaces;
    let full_label = surfaces.lead_model_label().unwrap_or_default();
    let label = super::short_model_label(&full_label);
    let driver = surfaces.lead_model_data.as_ref().and_then(|lm| {
        let selection = lm.selection.as_ref()?;
        lm.providers.iter().find(|p| p.provider_instance_id == selection.provider_id).map(|p| p.driver_kind.as_str()).or(Some(selection.provider_id.as_str()))
    });
    let managed = surfaces
        .lead_model_data
        .as_ref()
        .is_some_and(|lm| lm.is_coordinator_managed());
    let no_models = surfaces
        .lead_model_data
        .as_ref()
        .is_some_and(|lm| lm.selection.is_none() && lm.ready_providers().is_empty());
    let no_write = !surfaces.scopes().can_write_settings;
    let switching = surfaces.composer_model_switching;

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
            Some("Changing the lead model requires settings:write access.")
        } else if no_models {
            Some("Set up a provider in Settings › Providers to choose a model.")
        } else {
            None
        };
        let disabled = static_lock.is_some() || switching;
        let open = surfaces.composer_model_open;
        let help = static_lock.unwrap_or("Tot’s lead model for this conversation");
        let mut chip = row()
            .key("composer-model")
            .h(26.)
            .px(9.)
            .gap(6.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .fill(if open { c.active } else { c.card })
            .border_gradient(1., c.edge_top, c.edge)
            .role("button")
            .label(format!("Model: {full_label}"))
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
    } else if let Some(err) = &surfaces.composer_model_error {
        Some((err.clone(), c.waiting))
    } else {
        None
    };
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

/// Ready providers' models, grouped and filterable, in the panel's recessed well.
fn model_list(s: &State, c: &Colors) -> El {
    let surfaces = &s.surfaces;
    let Some(lm) = &surfaces.lead_model_data else {
        return el();
    };
    let query = surfaces.composer_model_search.text.trim().to_lowercase();
    let mut list = col().w_full().gap(2.);
    if query.is_empty() && let Some((selection, model)) = lm.current_model() {
        let mut access = row().w_full().flex_wrap().items_center().gap(4.).child(text("Access").font(GROUP).color(c.muted));
        for (id, name) in lm.access_modes() {
            access = access.child(crate::desktop_surfaces::ui::secondary_button(
                format!("composer-access-{id}"), name, selection.runtime_mode.as_deref() == Some(id),
                surfaces.lead_model_lock().is_some() || turn_lock(s).is_some() || surfaces.composer_model_switching,
                c, move |s: &mut State| s.surfaces.set_composer_access(id)));
        }
        list = list.child(access);
        list = list.child(row().w_full().items_center().gap(8.).child(text("Hapstack workflow").font(META).color(c.secondary)).child(crate::desktop_surfaces::ui::toggle_pill("composer-hapstack", "Hapstack workflow",
            surfaces.host_prefs.hapstack, !surfaces.scopes().can_write_settings, c,
            |s: &mut State| s.surfaces.toggle_hapstack()).label("Hapstack workflow")));
        if lm.active_work && surfaces.scopes().can_operate {
            list = list.child(crate::desktop_surfaces::ui::secondary_button("composer-reconcile".into(),
                "Reconcile activity", false, surfaces.composer_model_switching, c, |s: &mut State| s.surfaces.reconcile_model_activity()));
        }
        for option in &model.options {
            let choices: Vec<_> = match option.kind.as_str() {
                "boolean" => vec![(serde_json::Value::Bool(false), "Off"), (serde_json::Value::Bool(true), "On")],
                "select" => option.options.iter().map(|c| (serde_json::Value::String(c.id.clone()), c.label.as_str())).collect(),
                _ => continue,
            };
            if choices.is_empty() { continue; }
            let mut group = row().w_full().flex_wrap().items_center().gap(4.).child(text(option.label.clone()).font(GROUP).color(c.muted));
            let current = option.value(&selection.options);
            for (value, name) in choices {
                let selected = current.as_ref() == Some(&value);
                let id = option.id.clone();
                let mut choice = row().key(format!("composer-option/{id}/{value}"))
                    .min_h(26.).px(8.).items_center().radius(6.)
                    .role("button").label(format!("{}, {name}", option.label))
                    .focusable(true).cursor(Cursor::Pointer).disabled(surfaces.composer_model_switching || surfaces.lead_model_lock().is_some())
                    .hover_fill(c.well_hover)
                    .child(text(name.to_owned()).font(ROW).color(c.text).grow(1.))
                    .on_press(move |s: &mut State| {
                        if let Some(reason) = turn_lock(s) {
                            s.surfaces.composer_model_error = Some(reason.to_owned());
                        } else {
                            s.surfaces.choose_composer_option(&id, value.clone());
                        }
                    });
                if selected {
                    choice = selected_fill(choice, c).child(text("Current").font(META).color(c.muted));
                }
                group = group.child(choice);
            }
            list = list.child(group);
        }
    }
    let mut filters = row().w_full().flex_wrap().gap(4.);
    let mut sections = vec![(None, "All"), (Some(String::new()), "Favorites")];
    sections.extend(lm.ready_providers().into_iter().map(|p| (Some(p.provider_instance_id.clone()), p.title())));
    for (id, name) in sections {
        let selected = surfaces.composer_provider_filter == id;
        filters = filters.child(crate::desktop_surfaces::ui::secondary_button(format!("models-section/{name}"),
            name, selected, false, c, move |s: &mut State| s.surfaces.composer_provider_filter = id.clone()));
    }
    let mut any = false;
    for provider in lm.ready_providers() {
        let models: Vec<_> = provider
            .models
            .iter()
            .filter(|m| {
                let visible = match surfaces.composer_provider_filter.as_deref() {
                    None => true,
                    Some("") => lm.favorite(&provider.provider_instance_id, &m.id),
                    Some(id) => id == provider.provider_instance_id,
                };
                visible && (query.is_empty()
                    || m.id.to_lowercase().contains(&query)
                    || m.display_label().to_lowercase().contains(&query)
                    || provider.title().to_lowercase().contains(&query)
                    || provider.driver_kind.to_lowercase().contains(&query))
            })
            .collect();
        if models.is_empty() {
            continue;
        }
        any = true;
        list = list.child(
            text(provider.title().to_owned())
                .font(GROUP)
                .color(c.muted)
                .px(10.)
                .pt(6.)
                .pb(2.),
        );
        for model in models {
            let current = lm.selection.as_ref().is_some_and(|sel| {
                sel.provider_id == provider.provider_instance_id && sel.model_id == model.id
            });
            let (pid, mid, name) = (
                provider.provider_instance_id.clone(),
                model.id.clone(),
                model.display_label().to_owned(),
            );
            let favorite = lm.favorite(&pid, &mid);
            let fav_id = pid.clone();
            let fav_model = mid.clone();
            let star = crate::desktop_surfaces::ui::secondary_button(format!("model-star/{pid}/{mid}"),
                if favorite { "★" } else { "☆" }, favorite, surfaces.composer_model_switching || !surfaces.scopes().can_write_settings, c,
                move |s: &mut State| s.surfaces.favorite_model(fav_id.clone(), fav_model.clone()))
                .label(format!("{} {name}", if favorite { "Unfavorite" } else { "Favorite" }));
            let mut option = row()
                .key(format!("composer-model-opt/{pid}/{mid}"))
                .w_full()
                .min_h(30.)
                .px(10.)
                .gap(8.)
                .items_center()
                .radius(7.)
                .continuous_corners()
                .role("button")
                .label(if current { format!("{name}, current") } else { name.clone() })
                .focusable(true)
                .hover_fill(if current { c.active } else { c.well_hover })
                .cursor(Cursor::Pointer)
                .child(super::provider_mark(s, Some(&provider.driver_kind), 15., c))
                .child(
                    text(super::short_model_label(&name))
                        .font(ROW)
                        .color(if current { c.text } else { c.secondary })
                        .max_lines(1)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                )
                .on_press(move |s: &mut State| {
                    if let Some(reason) = turn_lock(s) {
                        s.surfaces.composer_model_error = Some(reason.to_owned());
                    } else {
                        s.surfaces.choose_composer_model(pid.clone(), mid.clone(), name.clone());
                    }
                });
            if current {
                option = selected_fill(option, c).child(text("Current").font(META).color(c.muted));
            }
            list = list.child(row().w_full().gap(4.).items_center().child(option.grow(1.).min_w(0.)).child(star));
        }
    }
    if !any {
        list = list.child(text("No models found").font(META).color(c.muted).padding(10.));
    }

    let search = text_input(&surfaces.composer_model_search, ROW)
        .key("composer-model-search")
        .w_full()
        .h(30.)
        .px(10.)
        .color(c.text)
        .label("Find a model")
        .placeholder("Find a model…", c.muted)
        .on_edit(|s: &mut State| &mut s.surfaces.composer_model_search)
        .on_input_key(|s: &mut State, ev, tx| {
            if ev.key == Key::Escape {
                s.surfaces.close_composer_model_picker();
                tx.focus_when_shown("message", true);
                return true;
            }
            false
        });

    well(
        col()
            .key("composer-model-list")
            .w_full()
            .max_h(280.)
            .padding(4.)
            .gap(4.)
            .clip_rounded(12.)
            .child(filters)
            .child(search.border_sides([0., 0., 1., 0.], c.edge_soft))
            .child(col().w_full().shrink().min_h(0.).scroll(rune::ScrollSpec { stick_bottom: false }).child(list)),
        c,
        12.,
    )
}

#[cfg(test)]
mod tests {
    use super::super::view;
    use crate::{Page, State, desktop_surfaces::DesktopClient, host::{Connection, Host}};
    use rune::{Env, Runtime};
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
                let reply = if method == "GET" && path == "/api/state" {
                    state.lock().unwrap().clone()
                } else {
                    if method == "POST" && path.starts_with("/api/") {
                        posts.lock().unwrap().push((path.clone(), body.clone()));
                    }
                    if path == "/api/chat/selection" {
                        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
                        let next = host_state("tot-t3", v["modelId"].as_str().unwrap(), "[]");
                        *state.lock().unwrap() = next;
                    }
                    r#"{"ok":true}"#.to_owned()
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
        let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
        rt.frame(0.);
        rt
    }

    /// Runs the surfaces' background requests until `done`, rendering as the app does.
    fn pump(rt: &mut Runtime<State>, done: impl Fn(&State) -> bool) {
        let start = Instant::now();
        loop {
            rt.state.surfaces.poll(start.elapsed().as_secs_f64());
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
        assert!(rt.state.surfaces.composer_model_switching);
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
        assert!(!rt.state.surfaces.composer_model_open);
        assert!(element(&rt, "composer-model-list").is_none());
        assert_eq!(element(&rt, "composer-model").unwrap().label.as_deref(), Some("Model: GPT-5 Mini"));
        // Settings › Providers reads the same choice.
        assert_eq!(rt.state.surfaces.lead_model_label().as_deref(), Some("GPT-5 Mini"));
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
    fn only_the_main_desktop_conversation_offers_the_lead_model() {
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
        // Nor on the embedded iPhone view, nor before the host's state has been read.
        let phone = runtime(&origin, Page::Main, true);
        assert!(element(&phone, "composer-model").is_none());
        rt.state.page = Page::Main;
        rt.state.surfaces.lead_model_data = None;
        rt.invalidate();
        for _ in 0..30 {
            rt.frame(1. / 60.);
        }
        assert!(element(&rt, "composer-model").is_none());
    }
}
