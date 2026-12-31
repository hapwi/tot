use super::*;
use rune::{Env, Runtime};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
    time::Instant,
};

#[path = "tests/sender_identity.rs"]
mod sender_identity;

fn catalog() -> Catalog {
    serde_json::from_value(json!({
        "projectBots":[{"id":"project","name":"Field Notes","threadId":"bot-thread","attention":"approval",
            "workers":[{"threadId":"child","title":"Check the panel with a long task title","status":"running","driverKind":"Codex"}]}],
        "personas":[{"id":"editor","name":"Editor"}]
    })).unwrap()
}
pub(crate) fn state(endpoint: &str, embedded: bool) -> State {
    let host = Host::new(
        Connection {
            endpoint: endpoint.into(),
            instance_id: String::new(),
            access_token: String::new(),
        },
        None,
    )
    .unwrap();
    let client = desktop_surfaces::DesktopClient::new(endpoint, "", "", None, None).unwrap();
    let mut state = State::new(host, client, embedded, true);
    state.catalog = catalog();
    // Project interaction fixtures start with the drawer visible.
    state.insights.projects_open = !embedded;
    state
}
fn item(v: Value, project: bool) -> Option<(String, String)> {
    let message = serde_json::from_value::<transcript::ThreadItem>(v)
        .unwrap()
        .present(project)?;
    let catalog = catalog();
    let (who, body) = message.presentation(&catalog, "Field Notes", catalog.project_bots.first())?;
    Some((who.into(), body.into()))
}

#[test]
fn quiet_hosts_back_the_update_feed_with_a_slow_read() {
    let mut s = state("http://127.0.0.1:9", false);
    s.chat_updates = Some(host::chat_updates::ChatUpdates::detached_for_test(true));
    // The fixture project has a running worker, which keeps the 5s read.
    assert!(!quiet_with_live_feed(&s));
    s.catalog.project_bots[0].workers.clear();
    assert!(quiet_with_live_feed(&s));
    s.catalog.activity_workers_current = Some(false);
    assert!(!quiet_with_live_feed(&s));
    s.catalog.activity_workers_current = Some(true);
    assert!(quiet_with_live_feed(&s));
    s.catalog.project_bots[0].working = true;
    assert!(!quiet_with_live_feed(&s));
    s.catalog.project_bots[0].working = false;
    s.chat_updates = Some(host::chat_updates::ChatUpdates::detached_for_test(false));
    assert!(!quiet_with_live_feed(&s));
    s.chat_updates = None;
    assert!(!quiet_with_live_feed(&s));
}

#[test]
fn submitted_question_answer_renders_as_separate_fields() {
    let question = "Which scope should the change cover?";
    let answer = "Only the affected screen.\nKeep the preview intact.";
    let text = format!("{question}\n{answer}");
    for (width, structured) in [(1100., false), (1100., true), (390., true)] {
        let mut s = state("http://127.0.0.1:1", width < 500.);
        let mut row = json!({"role":"user","id":"async-answer:fixture","text":text});
        if structured {
            row["questionAnswers"] = json!([{"question":question,"answer":answer}]);
        }
        s.messages = vec![serde_json::from_value(row).unwrap()];
        let mut rt = Runtime::new(s, view, (width, 720.), Env::new(true, 1.));
        settle(&mut rt);
        let elements = rt.elements();
        let visible = |text| elements.iter().find(|el| !el.exiting && el.text.as_deref() == Some(text));
        if structured {
            let prompt = visible(question).expect("Question is its own text");
            let reply = visible(answer).expect("Multiline answer is its own text");
            assert!(prompt.rect[1] < reply.rect[1]);
            assert!(reply.rect[0] >= 0. && reply.rect[0] + reply.rect[2] <= width);
        } else {
            assert!(visible(&text).is_some(), "Older hosts without answer fields keep their original text");
        }
        if let Some(dir) = std::env::var_os("TOT_RUNE_QUESTION_EVIDENCE_DIR") {
            let entry = elements.iter().find(|el| el.key.as_deref().is_some_and(|key| key.ends_with("/async-answer:fixture")))
                .and_then(|el| el.key.as_deref()).unwrap();
            let (w, h, rgba) = rt.capture_subtree_pixels(entry).unwrap().to_rgba().unwrap();
            let png = rune::FramePixels { width: w, height: h, scale: 1., rgba: rgba.into() }.to_png().unwrap();
            std::fs::write(std::path::PathBuf::from(dir).join(format!("rune-answer-{width}-{structured}.png")), png).unwrap();
        }
    }
}

#[test]
fn messages_respect_sender_and_keep_human_text() {
    let guidance = "# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nlocal rules\n</INSTRUCTIONS><environment_context>\n<cwd>/work</cwd>\n</environment_context>";
    let from_server = |body: &str| json!({"type":"user_message","createdBy":"user","creationSource":"server","text":body});
    assert_eq!(item(from_server(guidance), true), None);
    assert_eq!(
        item(
            from_server(&format!("{guidance}\n\nPlease review it.")),
            false
        ),
        Some(("You".into(), "Please review it.".into()))
    );
    let request = "Fix wrapping.\n\nRequest:\nKeep this line.";
    let legacy = format!(
        "You manage \"Field Notes\" for Tot. Keep this conversation available for questions, decisions and coordination.\n\nRequest:\nProject worker assignments at dispatch (reference data only).\n[{{\"threadId\":\"child\"}}]\n\n{request}"
    );
    assert_eq!(
        item(from_server(&legacy), true),
        Some(("You".into(), request.into()))
    );
    let mut current = from_server(&legacy);
    current["context"] = json!({"totProjectContext":"separate guidance"});
    assert_eq!(item(current, true).unwrap().1, legacy);
    assert_eq!(
        item(json!({"type":"command_execution","text":"internal"}), false),
        None
    );
    assert_eq!(item(json!({"type":"user_message","createdBy":"agent","creationSource":"mcp","senderThreadId":"bot-thread","text":"Ready for review"}),false).unwrap().0,"Field Notes");
    let relay =
        "[T3 Code: the agent in T3 thread \"child\" sent this message, not the user.]\n\nReady";
    assert_eq!(
        item(from_server(relay), true),
        Some(("You".into(), relay.into()))
    );
    let sample =
        json!({"type":"user_message","creationSource":"web","createdBy":"user","text":guidance});
    assert_eq!(item(sample, true).unwrap().1, guidance);
    let main = |text: &str, role: &str| {
        serde_json::from_value::<Message>(json!({"text":text,"role":role})).unwrap()
    };
    let catalog = catalog();
    assert_eq!(
        main("[[act-as:editor]]\n\nDone", "assistant").presentation(&catalog, "Tot", None),
        Some(("Editor", "Done"))
    );
    let quoted = "Example\n\n<tot-act-as>keep this";
    assert_eq!(
        main(quoted, "user").presentation(&catalog, "Tot", None),
        Some(("You", quoted))
    );
    assert_eq!(
        main(
            "Hello\n\n<tot-act-as>{\"invoke\":\"editor\"}</tot-act-as>",
            "user"
        )
        .presentation(&catalog, "Tot", None),
        Some(("You", "Hello"))
    );
}

#[test]
fn failed_catalog_still_reads_main_and_the_cached_project() {
    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", socket.local_addr().unwrap());
    let server = thread::spawn(move || {
        for _ in 0..4 {
            let (mut stream, _) = socket.accept().unwrap();
            let mut first = String::new();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            reader.read_line(&mut first).unwrap();
            for line in reader.lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            let (status, body) = match first.split_whitespace().nth(1).unwrap() {
                "/api/act-as" | "/api/act-as?settledProject=project" => ("503 Unavailable", "{}"),
                "/api/messages?limit=10&view=native" => (
                    "200 OK",
                    r#"{"messages":[{"role":"assistant","text":"Main"}]}"#,
                ),
                "/api/agent?threadId=bot-thread&view=messages&window=recent" => (
                    "200 OK",
                    r#"{"items":[{"type":"assistant_message","text":"Project"}]}"#,
                ),
                path => panic!("Unexpected path {path}"),
            };
            write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    let mut state = state(&endpoint, false);
    for (page, body) in [
        (Page::Main, "Main"),
        (Page::Project("project".into()), "Project"),
    ] {
        state.page = page;
        state.refresh_catalog();
        state.load();
        let start = Instant::now();
        loop {
            if let Some(result) = state.refresh.take(|| panic!("catalog read disconnected")) {
                state.refreshed(result);
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(state.catalog.project_bots.len(), 1);
        assert!(state.catalog_error.is_some());
        let start = Instant::now();
        loop {
            let result = state.worker_history.take(|| panic!("history read disconnected")).or_else(|| state.history.take());
            if let Some(result) = result {
                assert_eq!(result.unwrap().messages[0].text, body);
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            thread::sleep(Duration::from_millis(5));
        }
    }
    server.join().unwrap();
}

#[test]
fn drafts_and_deliveries_follow_their_original_channel() {
    let mut s = state("http://127.0.0.1:1", false);
    let project = Page::Project("project".into());
    s.messages =
        serde_json::from_value(json!([{"role":"assistant","text":"Last main reply"}])).unwrap();
    s.editor = TextEdit::new("Main draft");
    assert!(s.send());
    let main_id = s.outbox.entries(&Page::Main)[0].id.clone();
    s.outbox.clear_in_flight(&Page::Main);
    s.editor = TextEdit::new("Main draft");
    s.editor.set_caret(5);
    s.editor.insert("next ");
    s.editor.set_selection(9, 5);
    s.editor.focused = true;
    s.open(project.clone());
    s.editor = TextEdit::new("Project draft");
    s.outbox
        .apply_result(&Page::Main, &main_id, Err("Couldn't send".into()), &s.host, None);
    assert!(s.outbox.first_error(&project).is_none());
    s.open(Page::Main);
    assert_eq!(s.editor.text, "Main next draft");
    assert_eq!((s.editor.anchor, s.editor.focus), (9, 5));
    assert!(!s.editor.focused);
    s.editor.undo();
    assert_eq!(s.editor.text, "Main draft");
    assert_eq!(s.messages[0].text, "Last main reply");
    assert_eq!(s.outbox.first_error(&Page::Main), Some("Couldn't send"));
    s.open(project);
    assert_eq!(s.editor.text, "Project draft");
    s.open(Page::Main);
    s.editor.redo();
    assert_eq!(s.editor.text, "Main next draft");
}

#[test]
fn paired_scope_and_approved_origin_are_validated() {
    let record = |origin: &str, scopes: Value| {
        serde_json::from_value::<PairedConnection>(json!({
            "endpoint":"https://host.example","instanceId":"fixture","accessToken":"fixture",
            "origin":origin, "scopes":scopes
        }))
        .unwrap()
    };
    let (_, _, _, can_answer, can_chat, can_operate) =
        record("https://client.example:8443", json!(["read"]))
            .host()
            .unwrap();
    assert!(!can_answer && !can_chat && !can_operate);
    let (_, _, _, can_answer, can_chat, can_operate) = record(
        "https://client.example",
        json!(["read", "chat:write", "approvals:answer", "agents:operate"]),
    )
    .host()
    .unwrap();
    assert!(can_answer && can_chat && can_operate);
    let (_, _, _, can_answer, can_chat, can_operate) =
        record("https://client.example", json!(["read", "chat:write"]))
            .host()
            .unwrap();
    assert!(!can_answer && can_chat && !can_operate);
    assert!(
        record("https://client.example", json!(["chat:write"]))
            .host()
            .is_err()
    );
    for bad in [
        "http://client.example",
        "https://client.example/private",
        "https://user@client.example",
        "https://client.example/private/..",
    ] {
        assert!(record(bad, json!(["read"])).host().is_err());
    }
}

#[test]
fn persona_directory_opens_from_one_sidebar_button_and_preserves_in_flight() {
    for (size, embedded) in [((1180., 500.), false), ((600., 480.), false), ((390., 844.), true)] {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.catalog.personas[0].preview = Some("Your draft is ready.".into());
        s.catalog.personas.push(serde_json::from_value(json!({
            "id": "reviewer", "name": "Reviewer", "threadId": "persona-thread", "working": true, "preview": "I checked the changes and found two issues.",
            "threads": [
                {"threadId": "persona-thread", "title": "Act As · Reviewer"},
                {"threadId": "persona-routine", "title": "Scheduled review", "working": true},
                {"threadId": "old-review", "title": "Act As · Reviewer"}
            ]
        })).unwrap());
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        if embedded {
            press(&mut rt, "open-channels");
            settle(&mut rt);
        }
        if find(&rt, "open-personas").is_none() {
            press(&mut rt, "sidebar-toggle");
            settle(&mut rt);
        }
        assert!(find(&rt, "persona/reviewer").is_none());
        assert!(find(&rt, "persona/editor").is_none());
        press(&mut rt, "open-personas");
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Your draft is ready.")));
        let [px, py, pw, ph] = find(&rt, "persona-directory").unwrap();
        assert!(px >= 0. && px + pw <= size.0 && py + ph <= size.1, "directory outside the window: {px}, {py}, {pw}, {ph}");
        for key in ["persona/editor", "persona/reviewer"] {
            let [x, y, w, h] = find(&rt, key).unwrap();
            assert!(x >= px && x + w <= px + pw && y >= py && y + h <= py + ph && h >= 48.);
        }
        assert!(find(&rt, "message").is_none());
        assert!(find(&rt, "persona/persona-routine").is_none());
        assert!(find(&rt, "persona-history/editor").is_none());
        assert!(find(&rt, "persona-history/reviewer").is_none());
        rt.pointer_move(px + pw - 6., py + ph - 6.);
        settle(&mut rt);
        let persona_fill = |rt: &Runtime<State>| rt.elements().iter().find(|e|
            e.key.as_deref() == Some("open-personas")).map(|e| e.fill);
        let directory_fill = persona_fill(&rt);
        if size.0 > 1000. {
            capture_surface(&mut rt, "Persona directory", size.0 as u32, size.1 as u32);
        }
        press(&mut rt, "persona/reviewer");
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Persona { id: "reviewer".into(), thread: None });
        assert!(matches!(rt.state.target(), History::Thread(ref thread) if thread == "persona-thread"));
        assert!(find(&rt, "message").is_some());
        let split = size.0 > 1000.;
        let title = find(&rt, "conversation-title").unwrap();
        if split {
            let list = find(&rt, "persona-directory").unwrap();
            assert!(list[0] + list[2] <= title[0] && find(&rt, "persona-back").is_none());
            assert!(find(&rt, "persona/editor").is_some());
        } else {
            assert!(!overlaps(find(&rt, "persona-back").unwrap(), title));
        }
        if !embedded {
            let [_, y, _, h] = find(&rt, "conversation-header").unwrap();
            for key in ["persona-back", "conversation-persona-mark", "conversation-title", "conversation-meta"] {
                if split && key == "persona-back" { continue; }
                let [_, child_y, _, child_h] = find(&rt, key).unwrap();
                assert!((child_y + child_h / 2. - y - h / 2.).abs() <= 1., "{key} off center at {}", size.0);
            }
        }
        if size.0 > 1000. {
            assert_eq!(persona_fill(&rt), directory_fill, "Personas stays selected in its chat");
            capture_surface(&mut rt, "Persona ongoing chat", size.0 as u32, size.1 as u32);
        }
        rt.update(|s, _| s.editor = TextEdit::new("Keep this draft."));
        press(&mut rt, if split { "open-personas" } else { "persona-back" });
        settle(&mut rt);
        assert!(rt.state.show_personas && find(&rt, "persona-directory").is_some());
        assert!(find(&rt, "message").is_none());
        assert!(find(&rt, "persona/old-review").is_none());
        press(&mut rt, "persona/reviewer");
        settle(&mut rt);
        assert_eq!(rt.state.editor.text, "Keep this draft.");
        assert!(matches!(rt.state.target(), History::Thread(ref thread) if thread == "persona-thread"));
        press(&mut rt, if split { "open-personas" } else { "persona-back" });
        settle(&mut rt);
        rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Main);
        assert!(!rt.state.show_personas);
        if size.0 > 1000. {
            assert_ne!(persona_fill(&rt), directory_fill, "an inactive Persona is not selected in Main");
        }
        if embedded {
            press(&mut rt, "open-channels");
            settle(&mut rt);
        }
        if find(&rt, "open-personas").is_none() {
            press(&mut rt, "sidebar-toggle");
            settle(&mut rt);
        }
        rt.state.open(Page::Main);
        rt.invalidate();
        settle(&mut rt);
        press(&mut rt, "composer-activity");
        settle(&mut rt);
        press(&mut rt, "flight-persona/persona-routine");
        settle(&mut rt);
        assert_eq!(rt.state.page, Page::Persona { id: "reviewer".into(), thread: Some("persona-routine".into()) });
        assert!(matches!(rt.state.target(), History::Thread(ref thread) if thread == "persona-routine"));
        assert!(!rt.state.show_flight_inspector);
    }
}

#[test]
fn persona_directory_scrolls_without_displacing_the_split_work_area() {
    let mut s = state("http://127.0.0.1:1", false);
    for n in 0..14 {
        s.catalog.personas.push(serde_json::from_value(json!({
            "id": format!("persona-{n}"), "name": format!("Persona {n}")
        })).unwrap());
    }
    let mut rt = Runtime::new(s, view, (1400., 480.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "work-area");
    settle(&mut rt);
    press(&mut rt, "open-personas");
    settle(&mut rt);
    let directory = find(&rt, "persona-directory").unwrap();
    let work_area = find(&rt, "work-area-page").unwrap();
    assert!(directory[0] + directory[2] <= work_area[0]);
    let [x, y, w, h] = find(&rt, "persona-directory-scroll").unwrap();
    assert!(!rt.scroll_at_bottom("persona-directory-scroll").unwrap());
    rt.wheel(x + w / 2., y + h / 2., -1200.);
    settle(&mut rt);
    assert!(rt.scroll_at_bottom("persona-directory-scroll").unwrap());
    let [_, last_y, _, last_h] = find(&rt, "persona/persona-13").unwrap();
    assert!(last_y >= y && last_y + last_h <= y + h);
    press(&mut rt, "persona/persona-13");
    assert_eq!(rt.state.page, Page::Persona { id: "persona-13".into(), thread: None });
}

#[test]
fn agent_chat_shows_inline_images_using_the_exact_host_message() {
    for (page, message_id, linked) in [
        (Page::Main, "reply", false),
        (Page::Main, "reply", true),
        (Page::Project("project".into()), "bot-thread:reply", true),
    ] {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            for _ in 0..if linked { 2 } else { 1 } {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(std::time::Duration::from_secs(4))).unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let request = line.split_whitespace().nth(1).unwrap();
                let uri = reqwest::Url::parse(&format!("http://localhost{request}")).unwrap();
                assert_eq!(uri.path(), "/api/media");
                let args: std::collections::HashMap<_, _> = uri.query_pairs().into_owned().collect();
                assert_eq!(args["messageId"], message_id);
                assert_eq!(args["src"], "/tmp/finished-ui.png");
                loop {
                    line.clear();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" { break; }
                }
                let png = rune::FramePixels {
                    width: 64, height: 32, scale: 1., rgba: vec![255; 64 * 32 * 4].into(),
                }.to_png().unwrap();
                write!(stream, "HTTP/1.1 200 OK\r\ncontent-type: image/png\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", png.len()).unwrap();
                stream.write_all(&png).unwrap();
            }
        });
        let mut s = state(&endpoint, false);
        s.page = page;
        s.next_read = f64::MAX;
        s.messages = vec![serde_json::from_value(json!({
            "id": "reply", "role": "assistant", "text":
                format!("Finished UI\n\n{}[Screenshot](/tmp/finished-ui.png)\n\n![Remote](https://example.test/tracking.png)", if linked { "" } else { "!" })
        })).unwrap()];
        let mut rt = Runtime::new(s, view, (1000., 680.), Env::new(true, 1.));
        workspace_view::chat_media::load_visible(&mut rt.state);
        let start = Instant::now();
        while !workspace_view::chat_media::poll(&mut rt.state) {
            assert!(start.elapsed().as_secs() < 5, "image did not load");
            thread::sleep(std::time::Duration::from_millis(5));
        }
        settle(&mut rt);
        assert!(rt.state.media.inline_previews(message_id).any(|(_, image)| image.is_ready()),
            "{message_id}: host image did not decode");
        if linked {
            let tile = rt.elements().into_iter().find(|e| e.label.as_deref() == Some("Preview Screenshot")).unwrap();
            assert!(tile.rect[2] > 100. && tile.rect[3] > 80., "{:?}", tile.rect);
            if message_id == "reply" {
                press_link(&mut rt, "/tmp/finished-ui.png");
            } else {
                let [x, y, w, h] = tile.rect;
                rt.pointer_down(x + w / 2., y + h / 2.);
                rt.pointer_up(x + w / 2., y + h / 2.);
                settle(&mut rt);
            }
            assert_eq!(rt.state.media.viewer.as_ref().unwrap().name, "finished-ui.png");
            while rt.state.media.viewer.as_ref().unwrap().picture.is_none() {
                assert!(start.elapsed().as_secs() < 5, "full image did not load");
                workspace_view::chat_media::poll(&mut rt.state);
                thread::sleep(std::time::Duration::from_millis(5));
            }
        } else {
            let screenshot = rt.elements().into_iter()
                .find(|e| e.role == "image" && e.label.as_deref() == Some("Screenshot")).unwrap();
            assert_eq!([screenshot.rect[2], screenshot.rect[3]], [64., 32.], "{message_id}: decoded image must render at its intrinsic size");
        }
        assert_eq!(rt.state.media.inline_previews(message_id).count(), 1);
        server.join().unwrap();
    }
}

#[test]
fn narrow_layout_opens_worker_and_returns_to_its_project() {
    let mut rt = Runtime::new(
        state("http://127.0.0.1:1", true),
        view,
        (390., 844.),
        Env::new(true, 1.),
    );
    rt.frame(0.);
    let contains = |rt: &Runtime<State>, key: &str| {
        rt.elements()
            .iter()
            .any(|el| el.key.as_deref() == Some(key))
    };
    assert!(contains(&rt, "open-channels"));
    assert!(contains(&rt, "message"));
    let tap = |rt: &mut Runtime<State>, label: &str| {
        let button = rt
            .elements()
            .into_iter()
            .find(|e| e.role == "button" && e.label.as_deref() == Some(label))
            .unwrap_or_else(|| panic!("no {label} in {:?}", rt.elements().iter().filter_map(|e| e.label.as_ref()).collect::<Vec<_>>()));
        let [x, y, w, h] = button.rect;
        assert!(x >= 0. && x + w <= 390.1 && h >= 44.);
        rt.pointer_down(x + w / 2., y + h / 2.);
        rt.pointer_up(x + w / 2., y + h / 2.);
        rt.frame(1.);
    };
    tap(&mut rt, "Open channels");
    assert!(contains(&rt, "main"));
    assert!(!contains(&rt, "work-area"));
    tap(&mut rt, "Field Notes");
    settle(&mut rt);
    press(&mut rt, "open-team");
    settle(&mut rt);
    press(&mut rt, "team/child");
    settle(&mut rt);
    assert!(matches!(rt.state.page, Page::Worker { .. }));
    assert!(!contains(&rt, "message"));
    tap(&mut rt, "Open project Field Notes");
    assert_eq!(rt.state.page, Page::Project("project".into()));
    assert!(contains(&rt, "message"));
    rt.state.can_chat = false;
    rt.invalidate();
    rt.frame(1.);
    assert!(!contains(&rt, "message"));
}

#[test]
fn team_activity_uses_the_recorded_task_and_verified_worker() {
    let mut c: host::Channel = serde_json::from_value(json!({"id":"studio","name":"Studio",
        "workers":[{"threadId":"w","title":"Worker 1","status":"running"}],
        "teams":[{"owner":"lead","title":"Layout","assignments":[
            {"title":"Review margins","threadId":"w","run":{"status":"waiting","attention":"approval","title":"Layout worker"}},
            {"title":"Keyboard behavior","threadId":"kbd","run":{"status":"interrupted","paused":true}},
            {"title":"Unassigned work","run":null}]}]})).unwrap();
    c.merge_team_runs();
    assert_eq!(c.workers.len(), 2);
    assert_eq!(c.workers[0].title, "Review margins");
    assert_eq!(c.workers[0].name(), "Layout worker");
    assert_eq!(c.workers[0].run.activity(), Some("Approval needed"));
    assert_eq!(c.workers[1].run.activity(), Some("Paused"));
    assert_eq!(c.activity(), Some("Approval needed"));
}

#[test]
fn worker_names_skip_delegation_boilerplate_and_never_use_the_model() {
    let worker = |title: &str, run: Value| -> host::Worker {
        let mut value = json!({"threadId":"t","title":title,"status":"running"});
        value.as_object_mut().unwrap().extend(run.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    };
    let cut = worker(
        "Act as the implementation sub-agent for this task.\n\nCreate and integr...",
        json!({"model":"claude-opus-5-5","driverKind":"claudeAgent"}),
    );
    assert_eq!(cut.task_title(), "Create and…");
    assert_eq!(cut.role().as_deref(), Some("Implementation sub-agent"));
    let full = worker(
        "Act as the design sub-agent for this task.\n\nRefine the browser toolbar. Keep shortcuts working.",
        json!({}),
    );
    assert_eq!(full.task_title(), "Refine the browser toolbar");
    let bare = worker("Act as the implementation sub-agent for this task.", json!({"model":"gpt-6.2-sol"}));
    assert_eq!(bare.task_title(), "Untitled task");
    let plain = worker("Fix Tot icon regression", json!({"driverKind":"codex"}));
    assert_eq!(plain.task_title(), "Fix Tot icon regression");
    assert_eq!(plain.role(), None);
}

fn main_activity_fixture() -> State {
    let mut s = state("http://127.0.0.1:1", false);
    s.history_loaded = true;
    s.messages = numbered_replies(0, 45);
    s.editor = TextEdit::new("Keep this unsent draft");
    s.editor.set_caret(9);
    s.catalog.activity_workers = Some(serde_json::from_value(json!([
        {"threadId":"child","rootThreadId":"bot-thread","title":"Check the panel with a long task title"}
    ])).unwrap());
    s.catalog.unfinished_work = Some(vec![]);
    s
}

#[test]
fn chat_activity_keeps_scroll_and_composer_geometry_stable() {
    let snapshot_dir = std::env::var_os("TOT_CHAT_ACTIVITY_SNAPSHOT_DIR");
    let mut render = snapshot_dir.as_ref().map(|_| {
        let gpu = rune::Gpu::headless();
        let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        (gpu, renderer)
    });
    for (page, name) in [(Page::Main, "main"), (Page::Project("project".into()), "project")] {
        for (width, height, dark) in [(390., 650., false), (690., 620., true), (1180., 740., true)] {
            let mut s = main_activity_fixture();
            s.page = page.clone();
            s.transcript_windowed = Some(width > 400.);
            let mut main_workers = s.catalog.activity_workers.replace(vec![]);
            let mut project_workers = std::mem::take(&mut s.catalog.project_bots[0].workers);
            let mut toggle_activity = |s: &mut State, _: &mut rune::Tx| {
                std::mem::swap(&mut s.catalog.activity_workers, &mut main_workers);
                std::mem::swap(&mut s.catalog.project_bots[0].workers, &mut project_workers);
            };
            for (i, row) in s.messages.iter_mut().enumerate() {
                row.text = format!("Reply {i}. The transcript should keep flowing behind the worker activity card as you scroll through this conversation.");
            }
            let mut rt = Runtime::new(s, view, (width, height), Env::new(dark, 1.));
            for font in APP_FONTS {
                rt.add_font(*font);
            }
            rt.set_font_families(APP_FAMILIES.0, APP_FAMILIES.1);
            let mut snapshot = |rt: &mut Runtime<State>, active, position| {
                if let (Some(dir), Some((gpu, renderer))) = (&snapshot_dir, &mut render) {
                    let (w, h) = (width as u32, height as u32);
                    let target = rune::render::Offscreen::new(&gpu.device, w, h);
                    renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, rt);
                    let file = format!("{name}-{w}-{}-{position}.png", if active { "active" } else { "idle" });
                    let path = std::path::Path::new(dir).join(file);
                    rune::render::write_png(&path, w, h, &target.read(&gpu.device)).unwrap();
                }
            };
            let geometry = |rt: &Runtime<State>| {
                let [_, top, _, height] = find(rt, "transcript").unwrap();
                let rects = ["transcript", "composer", "jump-latest"]
                    .map(|key| find(rt, key));
                let rows = rt.elements().into_iter()
                    .filter(|e| !e.exiting && e.key.as_deref().is_some_and(|key| key.starts_with("entry/")))
                    .filter(|e| e.rect[1] < top + height && e.rect[1] + e.rect[3] > top)
                    .map(|e| (e.key, e.rect)).collect::<Vec<_>>();
                (rects, rows)
            };

            settle(&mut rt);
            press(&mut rt, "message");
            settle(&mut rt);
            for (at_latest, position) in [(true, "latest"), (false, "scrolling")] {
                let [x, y, w, h] = find(&rt, "transcript").unwrap();
                if !at_latest {
                    rt.wheel(x + w - 24., y + h - 5., 250.);
                    settle(&mut rt);
                }
                let idle = geometry(&rt);
                let [_, composer_y, _, _] = find(&rt, "composer").unwrap();
                assert!(composer_y - (y + h) <= 8., "there must be no strip outside the scroll surface");
                for active in [true, false] {
                    rt.update(&mut toggle_activity);
                    settle(&mut rt);
                    assert_eq!(rt.scroll_at_bottom("transcript"), Some(at_latest));
                    assert_eq!(find(&rt, "composer-activity").is_some(), active);
                    assert_eq!(find(&rt, "jump-latest").is_none(), at_latest);
                    assert_eq!(geometry(&rt), idle, "{name} {width} {position} active={active}: activity moved the chat");
                    assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("message")));
                    if at_latest {
                        last_entry_clear(&rt, "entry/reply-44", 12., "at latest");
                    }
                    if let Some([_, card_y, _, card_h]) = find(&rt, "composer-activity") {
                        assert!(card_y < y + h && card_y + card_h <= composer_y, "card must float over the transcript");
                        let [_, row_y, _, row_h] = find(&rt, if at_latest { "entry/reply-44" } else { "jump-latest" }).unwrap();
                        assert!(row_y + row_h <= card_y, "latest line and jump control must both clear activity");
                    }
                    snapshot(&mut rt, active, position);
                }
            }
            if dark {
                press(&mut rt, "jump-latest");
            } else {
                rt.update(&mut toggle_activity);
                rt.update(|_, tx| tx.focus("jump-latest", true));
                rt.frame(0.);
                assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("jump-latest")));
                rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            }
            settle(&mut rt);
            assert_eq!(rt.scroll_at_bottom("transcript"), Some(true));
            last_entry_clear(&rt, "entry/reply-44", 12., "after jumping to latest");

            if dark {
                rt.update(&mut toggle_activity);
                settle(&mut rt);
                press(&mut rt, "composer-activity");
            } else {
                rt.update(|_, tx| tx.focus("composer-activity", true));
                rt.frame(0.);
                assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("composer-activity")));
                rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
                rt.frame(0.);
            }
            assert!(if name == "main" { rt.state.show_flight_inspector } else { rt.state.show_team });
            assert_eq!(rt.state.editor.text, "Keep this unsent draft");
        }
    }
}

#[test]
fn main_activity_inspector_preserves_the_draft_and_transcript_position() {
    for (width, close) in [(390., "button"), (690., "escape"), (1280., "outside")] {
        let mut s = main_activity_fixture();
        s.catalog.project_bots.push(serde_json::from_value(json!({
            "id":"idle", "name":"Idle project", "threadId":"idle-thread"
        })).unwrap());
        if width == 390. {
            let workers: Vec<_> = (0..14).map(|i| serde_json::from_value(json!({
                "threadId":format!("child-{i}"), "title":format!("Verify worker {i}"),
                "status":"running", "driverKind":"Codex"
            })).unwrap()).collect();
            s.catalog.project_bots[0].workers.extend(workers);
        }
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        rt.update(|_, tx| tx.scroll_to_instant("transcript", 0., 360.));
        settle(&mut rt);
        assert_eq!(rt.scroll_at_bottom("transcript"), Some(false));
        let entries = |rt: &Runtime<State>| rt.elements().into_iter()
            .filter(|e| !e.exiting && e.key.as_deref().is_some_and(|key| key.starts_with("entry/")))
            .map(|e| (e.key, e.rect)).collect::<Vec<_>>();
        let before = entries(&rt);
        assert!(!before.is_empty());
        let composer = find(&rt, "composer");
        let assert_chat = |rt: &Runtime<State>| {
            assert_eq!(rt.state.page, Page::Main);
            assert_eq!(rt.state.editor.text, "Keep this unsent draft");
            assert_eq!((rt.state.editor.anchor, rt.state.editor.focus), (9, 9));
        };
        press(&mut rt, "composer-activity");
        settle(&mut rt);
        assert_chat(&rt);
        let [x, y, w, h] = find(&rt, "flight-inspector").expect("in-chat activity inspector");
        assert!(x >= 0. && y >= 0. && x + w <= width && y + h <= 760.);
        assert!(find(&rt, "worker/child").is_some());
        assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("close-flight-inspector")));
        assert!(find(&rt, "flight-project/project").is_some());
        assert!(find(&rt, "flight-project/idle").is_none());
        assert!(find(&rt, "message").is_some());
        if width == 390. {
            let done = find(&rt, "close-flight-inspector");
            let [x, y, w, h] = find(&rt, "flight-list").unwrap();
            assert_eq!(rt.scroll_at_bottom("flight-list"), Some(false));
            rt.wheel(x + w / 2., y + h / 2., -1600.);
            settle(&mut rt);
            assert_eq!(rt.scroll_at_bottom("flight-list"), Some(true));
            assert_eq!(find(&rt, "close-flight-inspector"), done);
        }
        match close {
            "button" => press(&mut rt, "close-flight-inspector"),
            "escape" => { rt.key(KeyEvent { key: Key::Escape, mods: Default::default() }); }
            _ => {
                rt.pointer_down(1., 1.);
                rt.pointer_up(1., 1.);
            }
        }
        settle(&mut rt);
        assert!(find(&rt, "flight-inspector").is_none());
        assert_chat(&rt);
        assert_eq!(find(&rt, "composer"), composer);
        assert_eq!(entries(&rt), before, "{width}: closing with {close} moved the transcript");
        assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("composer-activity")));
    }
}

#[test]
#[ignore]
fn main_activity_inspector_native_snapshots() {
    let Ok(dir) = std::env::var("TOT_FLIGHT_SNAP_DIR") else { return };
    let script = format!("{dir}/inspect.json");
    std::fs::write(&script, r#"[{"t":0.1,"type":"tap","key":"composer-activity"},{"t":0.7,"type":"tap","key":"close-flight-inspector"}]"#).unwrap();
    for (size, theme) in [("1280x760", "dark"), ("690x620", "light"), ("390x760", "dark")] {
        for (state, at) in [("open", "0.6"), ("closed", "1.0")] {
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS, families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Main chat activity fixture", (1280., 760.), main_activity_fixture, view)
            };
            let out = format!("{dir}/{size}-{state}.png");
            rune::App::new(spec)
                .args(["--script", &script, "--at", at, "--snap", &out, "--size", size, "--theme", theme].map(String::from))
                .try_run().unwrap();
        }
    }
}

#[test]
fn conversation_column_leaves_room_for_the_sidebar_toggle_in_the_heading() {
    for width in [390., 820., 1280.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.messages.push(
            serde_json::from_value(json!({"role":"assistant","text":"Here is the project."}))
                .unwrap(),
        );
        let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
        rt.frame(0.);
        let elements = rt.elements();
        let rect = |key| {
            elements
                .iter()
                .find(|e| e.key.as_deref() == Some(key))
                .unwrap()
                .rect
        };
        let [x, y, w, h] = rect("composer");
        let [left, _, size, _] = rect("entry/0");
        assert!(
            (left - x).abs() <= 1. && (size - w).abs() <= 1.,
            "{width}: message column {left} {size}, composer {x} {w}"
        );
        let [heading_x, heading_y, heading_w, heading_h] = rect("conversation-heading");
        // Wide project headers use 16 pt margins, while messages have 28.
        let header_extra = if width >= 720. { 12f32.min((720. - w).max(0.) / 2.) } else { 0. };
        let heading_start = find(&rt, "sidebar-toggle")
            .filter(|toggle| overlaps(*toggle, [x, heading_y, w, heading_h]))
            .map_or(x - header_extra, |[dock_x, _, dock_w, _]| dock_x + dock_w + 8.);
        assert!(
            (heading_x - heading_start).abs() <= 1. && (heading_x + heading_w - x - w - header_extra).abs() <= 1.,
            "{width}: heading {heading_x} {heading_w}, expected {heading_start} to {}", x + w
        );
        let [sx, sy, sw, sh] = rect(if cfg!(target_os = "ios") { "send-button" } else { "dictation-button" });
        assert!(sx >= x && sx + sw <= x + w && ((sy + sh / 2.) - (y + h / 2.)).abs() <= 1.);
        assert_eq!(
            elements
                .iter()
                .filter(|e| e.key.as_deref() == Some("project/project"))
                .count(),
            usize::from(width >= 720.)
        );
    }
}

#[test]
fn packaged_navigation_exposes_the_full_workbench_destinations() {
    let mut current = state("http://127.0.0.1:1", false);
    current.desktop_navigation = true;
    let mut rt = Runtime::new(current, view, (980., 720.), Env::new(true, 1.));
    rt.frame(0.);
    let elements = rt.elements();
    for (key, label) in [
        ("main", "Tot chat"),
        ("work-area", "Work area"),
        ("usage", "Usage"),
        ("settings", "Settings"),
    ] {
        assert!(
            elements
                .iter()
                .any(|e| e.key.as_deref() == Some(key) && e.label.as_deref() == Some(label))
        );
    }
}

#[test]
fn worker_threads_show_recorded_reasoning_without_a_composer() {
    for embedded in [false, true] {
        let mut s = state("http://127.0.0.1:1", embedded);
        s.can_operate = true;
        s.can_chat = true;
        let run = &mut s.catalog.project_bots[0].workers[0].run;
        run.active_run_id = Some("current-run".into());
        run.reasoning_label = Some("Medium".into());
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        let width = if embedded { 390. } else { 1280. };
        let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
        rt.frame(0.);
        let elements = rt.elements();
        assert!(elements.iter().any(|e| e.key.as_deref() == Some("worker-reasoning")
            && e.text.as_deref() == Some("Medium")));
        for key in ["composer", "message", "send-button", "dictation-button", "attach-files"] {
            assert!(find(&rt, key).is_none(), "{key} visible on a read-only worker");
        }
        rt.state.editor = TextEdit::new("Do not send");
        assert!(!rt.state.send());
        assert!(!rt.state.accepts_attachments());
        assert!(!rt.state.outbox.has_entries(&rt.state.page));
    }
}

#[test]
fn project_order_ignores_browsing_and_moves_projects_only_on_host_messages() {
    let mut s = state("http://127.0.0.1:1", false);
    let payload = |a, z, pinned_a| serde_json::from_value(json!({"projectBots": [
        {"id":"p1", "name":"Pinned 1", "pinned":true, "lastActivityAtMs":10},
        {"id":"p2", "name":"Pinned 2", "pinned":true, "lastActivityAtMs":pinned_a},
        {"id":"z", "name":"Z", "lastActivityAtMs":z},
        {"id":"a", "name":"A", "lastActivityAtMs":a}
    ]})).unwrap();
    let ids = |s: &crate::State| s.catalog.project_bots.iter().map(|p| p.id.clone()).collect::<Vec<_>>();
    s.refreshed(Ok(payload(0, 5, 0)));
    assert_eq!(ids(&s), ["p1", "p2", "z", "a"]);
    s.open(Page::Project("a".into()));
    s.open(Page::Project("p2".into()));
    s.open(Page::Worker { project: "a".into(), thread: "worker".into() });
    s.refreshed(Ok(payload(0, 5, 0)));
    assert_eq!(ids(&s), ["p1", "p2", "z", "a"]);
    s.refreshed(Ok(payload(15, 5, 0)));
    assert_eq!(ids(&s), ["p1", "p2", "a", "z"]);
    s.refreshed(Ok(payload(15, 5, 25)));
    assert_eq!(ids(&s), ["p2", "p1", "a", "z"]);
}

#[test]
fn stopped_worker_row_shows_model_and_stopped_status() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(json!({"serverTimeMs":900000, "projectBots":[
        {"id":"g","name":"Golf","workers":[{"threadId":"w","title":"Create course artwork",
        "driverKind":"claudeAgent","model":"claude-opus-5-5","status":"interrupted",
        "timing":{"startMs":1000,"endMs":85000}}]}
    ]})).unwrap();
    s.page = Page::Project("g".into());
    let mut rt = Runtime::new(s, view, (1180., 740.), Env::new(true, 1.));
    rt.frame(0.);
    let entries = rt.elements();
    let words: Vec<_> = entries.iter().filter_map(|e| e.text.as_deref()).collect();
    // A stopped worker shows its model and "Stopped" in place of a running clock.
    assert!(words.contains(&"Opus 5.5") && words.contains(&"Stopped"), "{words:?}");
    assert!(!words.contains(&"1:24") && !words.contains(&"Claude"), "{words:?}");
    let row = entries.iter().find(|e| e.key.as_deref() == Some("team/w")).unwrap();
    assert!(row.label.as_deref().unwrap().contains("Stopped"));
}

pub(crate) fn find(rt: &Runtime<State>, key: &str) -> Option<[f32; 4]> {
    rt.elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some(key))
        .map(|e| e.rect)
}
pub(crate) fn press(rt: &mut Runtime<State>, key: &str) {
    let [x, y, w, h] = find(rt, key).unwrap_or_else(|| panic!("no {key}"));
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    rt.frame(0.);
}
pub(crate) fn capture_surface<S: 'static>(rt: &mut Runtime<S>, name: &str, w: u32, h: u32) {
    let Some(dir) = std::env::var_os("TOT_SURFACE_SNAPSHOTS") else { return; };
    let gpu = rune::Gpu::headless();
    let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
    let target = rune::render::Offscreen::new(&gpu.device, w, h);
    renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, rt);
    rune::render::write_png(&std::path::PathBuf::from(dir).join(format!("{name}.png")), w, h, &target.read(&gpu.device)).unwrap();
}

pub(crate) fn settle(rt: &mut Runtime<State>) {
    // Advance a full second for delayed work. Motion tests sample individual frames separately.
    for _ in 0..30 {
        rt.frame(1. / 30.);
    }
}
fn chord(c: char) -> KeyEvent {
    KeyEvent { key: Key::Command(c), mods: rune::Mods { cmd: true, ..Default::default() } }
}

#[test]
fn desktop_sidebar_and_composer_controls_share_a_bottom_axis() {
    for (width, height) in [(1080., 860.), (800., 630.)] {
        let mut s = state("http://127.0.0.1:1", false);
        s.surfaces.lead_model_data = Some(desktop_surfaces::LeadModelSnapshot::default());
        let mut rt = Runtime::new(s, view, (width, height), Env::new(true, 1.));
        settle(&mut rt);
        let center_y = |key| {
            let [_, y, _, h] = find(&rt, key).unwrap_or_else(|| panic!("missing {key} at {width}"));
            y + h / 2.
        };
        let axis = center_y("settings");
        for key in ["usage", "composer-model", "composer-stash"] {
            let delta = (center_y(key) - axis).abs();
            assert!(delta <= 1., "{key} is {delta}px off at {width}");
        }
        capture_surface(&mut rt, &format!("footer-alignment-{width}"), width as u32, height as u32);
    }
}

#[test]
fn tot_chat_row_opens_main_and_every_project_uses_its_own_mark() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.project_bots.push(
        serde_json::from_value(json!({"id":"tot","name":"Tot","projectId":"tot-project","selfSource":true}))
            .unwrap(),
    );
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.frame(0.);
    let elements = rt.elements();
    let row = elements.iter().find(|e| e.key.as_deref() == Some("main")).unwrap();
    assert_eq!((&*row.role, row.label.as_deref()), ("button", Some("Tot chat")));
    assert!(!elements.iter().any(|e| e.text.as_deref() == Some("Main chat")));
    // Tot's own project falls back to its initial, not the Tot chat orb.
    let words: Vec<_> = elements.iter().filter_map(|e| e.text.as_deref()).collect();
    assert!(words.contains(&"T") && words.contains(&"FN"));
    press(&mut rt, "main");
    assert_eq!(rt.state.page, Page::Main);
}

#[test]
fn sidebar_toggles_by_button_and_chord() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(76.);
    rt.frame(0.);
    let [_, y, ..] = find(&rt, "sidebar-toggle").unwrap();
    assert_eq!(y, 12.);
    assert!(find(&rt, "channels").is_some());
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    let (rail, _) = rt.presented("channels").unwrap();
    assert!(rt.state.rail_hidden && rail[0] + rail[2] <= 0.5);
    assert_eq!(find(&rt, "sidebar-toggle").unwrap(), [86., 12., 32., 28.]);
    rt.key(chord('b'));
    settle(&mut rt);
    assert!(!rt.state.rail_hidden && find(&rt, "channels").is_some());
    rt.key(chord('b'));
    rt.key(chord('k'));
    rt.frame(0.);
    rt.frame(0.);
    assert!(rt.state.rail_hidden, "search leaves the sidebar collapsed");
    assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("project-palette-query")));
}

#[test]
fn sidebar_toggle_matches_the_rail_and_native_chrome_at_both_endpoints() {
    let toggle_nodes = |rt: &Runtime<State>| {
        rt.elements()
            .into_iter()
            .filter(|e| e.key.as_deref() == Some("sidebar-toggle"))
            .collect::<Vec<_>>()
    };

    let titlebar = crate::workspace_view::desktop_titlebar();
    assert_eq!(titlebar.height(), 52.);
    assert_eq!(titlebar.traffic_lights_origin(), Some((16., 19.)));

    // Simulate the native AppKit lights. The control follows the native lights.
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(76.);
    settle(&mut rt);

    let initial = toggle_nodes(&rt);
    assert_eq!(initial.len(), 1, "desktop must render exactly one sidebar toggle");
    assert_eq!(initial[0].role, "button");
    assert_eq!(initial[0].label.as_deref(), Some("Hide sidebar"));
    let rect = initial[0].rect;
    assert_eq!(rect, [86., 12., 32., 28.]);
    assert!(rect[2] >= 32. && rect[3] >= 28., "toggle hit target {:?} should stay comfortable", rect);
    let main = find(&rt, "main").unwrap();
    assert_eq!(rect[1] + rect[3] / 2., titlebar.height() / 2.);
    assert!(!overlaps(rect, main), "navigation and toggle have separate hit targets");

    // Close sidebar on chat.
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(rt.state.rail_hidden);
    let closed = toggle_nodes(&rt);
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0].label.as_deref(), Some("Show sidebar"));
    let pane = find(&rt, "conversation-pane").unwrap();
    assert_eq!(pane[0], 8., "the conversation reclaims the leading gutter");
    let collapsed = rect;
    assert_eq!(closed[0].rect, rect);

    // Open Work area with sidebar closed.
    rt.state.open_work_area();
    rt.invalidate();
    settle(&mut rt);
    let work_closed = toggle_nodes(&rt);
    assert_eq!(work_closed.len(), 1);
    assert_eq!(work_closed[0].label.as_deref(), Some("Show sidebar"));
    assert_eq!(work_closed[0].rect, collapsed, "Work area must not move the collapsed toggle");
    assert_eq!(find(&rt, "conversation-pane").unwrap()[0], 8.);

    // Reopen sidebar while Work area is open.
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(!rt.state.rail_hidden);
    let work_open = toggle_nodes(&rt);
    assert_eq!(work_open.len(), 1);
    assert_eq!(work_open[0].label.as_deref(), Some("Hide sidebar"));
    assert_eq!(work_open[0].rect, rect, "toggle must not shift when sidebar reopens in Work area");

    // Without traffic lights the trigger takes the leading gutter.
    let mut non_mac = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    non_mac.on_key = Some(on_key);
    non_mac.set_titlebar_inset(0.);
    settle(&mut non_mac);
    let no_lights = [8., 12., 32., 28.];
    assert_eq!(toggle_nodes(&non_mac)[0].rect, no_lights);
    press(&mut non_mac, "sidebar-toggle");
    settle(&mut non_mac);
    assert_eq!(toggle_nodes(&non_mac)[0].rect, no_lights);

    // Narrow desktop window: the same control remains in the titlebar.
    let mut narrow_rt = Runtime::new(state("http://127.0.0.1:1", false), view, (495., 760.), Env::new(true, 1.));
    narrow_rt.on_key = Some(on_key);
    narrow_rt.set_titlebar_inset(76.);
    settle(&mut narrow_rt);
    let narrow_closed = toggle_nodes(&narrow_rt);
    assert_eq!(narrow_closed.len(), 1);
    assert_eq!(narrow_closed[0].label.as_deref(), Some("Show sidebar"));
    assert_eq!(narrow_closed[0].rect, rect);
    press(&mut narrow_rt, "sidebar-toggle");
    settle(&mut narrow_rt);
    assert!(narrow_rt.state.sidebar);
    let narrow_open = toggle_nodes(&narrow_rt);
    assert_eq!(narrow_open.len(), 1);
    assert_eq!(narrow_open[0].label.as_deref(), Some("Hide sidebar"));
    assert_eq!(narrow_open[0].rect, [86., 12., rect[2], rect[3]], "narrow navigation keeps its titlebar trigger");

    // Embedded iPhone layout must not render the desktop sidebar toggle.
    let mut phone = Runtime::new(state("http://127.0.0.1:1", true), view, (390., 844.), Env::new(true, 1.));
    settle(&mut phone);
    assert!(toggle_nodes(&phone).is_empty(), "embedded iPhone layout should not render desktop sidebar-toggle");
}

fn many_projects(n: usize) -> State {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.project_bots = (0..n)
        .map(|i| serde_json::from_value(json!({"id": format!("p{i}"), "name": format!("Project {i}"), "threadId": format!("t{i}")})).unwrap())
        .collect();
    s
}

#[test]
fn sidebar_slides_chat_text_without_repeated_rewrapping() {
    // A narrow column rewraps, a wide one only recenters.
    for window_width in [1000., 1400.] {
        let mut s = many_projects(1);
        s.messages = numbered_replies(0, 2);
        s.messages[0].text = "A long reply that wraps as the sidebar moves. ".repeat(8);
        let mut rt = Runtime::new(s, view, (window_width, 760.), Env::new(true, 1.));
        rt.poll = Some(|s, now, tx| s.rail_reveal.poll(s.rail_hidden, now, tx));
        settle(&mut rt);
        let reply = |rt: &Runtime<State>| find(rt, "entry/reply-0").unwrap();
        for closing in [true, false] {
            let [start, _, width, _] = reply(&rt);
            press(&mut rt, "sidebar-toggle");
            let frames: Vec<_> = (0..45).map(|_| {
                rt.frame(1. / 60.);
                let (rail, _) = rt.presented("rail-slide").unwrap();
                let hidden = -rail[0] / rail[2];
                (reply(&rt), if closing { hidden } else { 1. - hidden })
            }).collect();
            settle(&mut rt);
            let [end, _, new_width, height] = reply(&rt);
            assert_eq!(width != new_width, window_width == 1000.);
            assert_ne!(start, end);
            for ([x, _, w, h], progress) in frames {
                assert_eq!([w, h], [new_width, height], "wrap once at the final width");
                let expected = start + (end - start) * progress;
                assert!((x - expected).abs() <= 2., "reply at {x}, expected {expected} at {progress}");
            }
        }
    }
}

#[test]
fn sidebar_rail_slides_while_the_toggle_stays_fixed() {
    for reduced in [false, true] {
        let mut rt = Runtime::new(many_projects(30), view, (1180., 760.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        rt.set_titlebar_inset(76.);
        rt.state.surfaces.pin_usage_for_test(vec!["claudeAgent".into()]);
        rt.state.surfaces.usage = Some(serde_json::from_value(json!({"accounts":[{
            "id":"claudeAgent","provider":"claudeAgent","label":"Claude",
            "windows":[{"label":"Session","usedPercent":42}]
        }]})).unwrap());
        if reduced {
            rt.set_system_reduced_motion(true);
        }
        settle(&mut rt);
        let toggle = find(&rt, "sidebar-toggle").unwrap();
        let pane = find(&rt, "conversation-pane").unwrap();
        let collapsed_x = toggle[0];
        let collapsed_y = toggle[1];
        let collapsed_pane_x = 8.;
        for close in [true, false] {
            press(&mut rt, "sidebar-toggle");
            let mut last_x = find(&rt, "conversation-pane").unwrap()[0];
            for frame in 0..40 {
                rt.frame(1. / 60.);
                let elements = rt.elements();
                let toggles: Vec<_> = elements.iter().filter(|e| e.key.as_deref() == Some("sidebar-toggle")).collect();
                assert_eq!(toggles.len(), 1, "frame {frame}: exactly one sidebar toggle");
                let [toggle_x, toggle_y, w, h] = toggles[0].rect;
                assert_eq!([w, h], [toggle[2], toggle[3]]);
                let panes: Vec<_> = elements.iter().filter(|e| e.key.as_deref() == Some("conversation-pane")).collect();
                assert_eq!(panes.len(), 1, "frame {frame}: the pane moves, it is never remounted or cross-faded");
                let [x, y, ..] = panes[0].rect;
                assert_eq!(y, pane[1], "frame {frame}: the pane's top edge never moves");
                assert!(if close { x <= last_x + 0.01 } else { x >= last_x - 0.01 }, "frame {frame}: pane travels one way ({last_x} -> {x})");
                last_x = x;
                if reduced {
                    // Reduce Motion: all three land at once, without a crossfade.
                    assert!((x - panes[0].target[0]).abs() <= 0.5, "frame {frame}: reduced motion lands the pane");
                    assert!((toggle_x - toggles[0].target[0]).abs() <= 0.5);
                    assert!((toggle_y - toggles[0].target[1]).abs() <= 0.5);
                }
                let (pins, _) = rt.presented("chrome-usage-pins").unwrap();
                let pin_min = collapsed_x + toggle[2] + 8.;
                let progress = (x - collapsed_pane_x) / (pane[0] - collapsed_pane_x);
                let expected = pin_min + progress * (pane[0] - pin_min);
                assert!((pins[0] - expected).abs() < 1.5,
                    "usage out of sync at frame {frame}: {pins:?}, expected {expected}, pane {x}");
                let (rail, alpha) = rt.presented("rail-slide").unwrap();
                assert_eq!(alpha, 1., "frame {frame}: rail stays opaque for the entire slide");
                assert_eq!(rt.presented("sidebar-toggle").unwrap().1, 1.);
                let rail_progress = (rail[0] + rail[2]) / rail[2];
                let seam = collapsed_pane_x + rail_progress * (pane[0] - collapsed_pane_x);
                assert!((seam - x).abs() <= 1.5, "frame {frame}: rail and pane travel together");
                assert_eq!([toggle_x, toggle_y], [collapsed_x, collapsed_y]);
            }
            settle(&mut rt);
            assert_eq!(rt.state.rail_hidden, close);
            if !close {
                assert_eq!(find(&rt, "conversation-pane").unwrap(), pane);
            }
        }
        if !reduced {
            press(&mut rt, "sidebar-toggle");
            for _ in 0..5 { rt.frame(1. / 60.); }
            let mid = find(&rt, "sidebar-toggle").unwrap();
            assert_eq!(mid, toggle);
            assert_eq!(mid[1], collapsed_y, "the toggle never slides");
            press(&mut rt, "sidebar-toggle");
            let reversed = find(&rt, "sidebar-toggle").unwrap();
            assert!((reversed[0] - mid[0]).abs() <= 1. && (reversed[1] - mid[1]).abs() <= 1.);
            settle(&mut rt);
            assert_eq!(find(&rt, "sidebar-toggle").unwrap(), toggle);
        }
    }
}

#[test]
fn settings_labels_fit_both_desktop_fonts_and_compact_windows() {
    for family in [APP_FAMILIES.0, "Inter"] {
        for (w, h) in [(1440., 960.), (1000., 750.), (780., 650.), (640., 600.), (375., 660.)] {
            let mut s = state("http://127.0.0.1:1", false);
            s.surfaces.select_settings_tab(desktop_surfaces::SettingsTab::Updates);
            s.surfaces.open(desktop_surfaces::DesktopSurface::Settings);
            let mut rt = Runtime::new(s, view, (w, h), Env::new(true, 1.));
            for font in APP_FONTS { rt.add_font(*font); }
            rt.set_font_families(family, APP_FAMILIES.1);
            settle(&mut rt);
            let [x, y, width, height] = find(&rt, "settings-workspace").unwrap();
            if w >= 1120. {
                assert_eq!(width, 1040.);
                assert!(x > 0. && y > crate::workspace_view::SETTINGS_CHROME_BAND_H && y + height < h);
            } else {
                assert_eq!([x, y, width, height], [0., crate::workspace_view::SETTINGS_CHROME_BAND_H, w, h - y]);
            }
            let [bx, _, bw, _] = find(&rt, "client-updates-check").unwrap();
            assert!(bw >= 138. && bx >= x && bx + bw <= x + width, "{family} at {w}: {bx} + {bw}");
            let close = find(&rt, "settings-close").unwrap();
            assert!(close[1] + close[3] < find(&rt, "client-updates-check").unwrap()[1]);
            // Every page in the sidebar keeps its whole name, inside its own row and in the window.
            if find(&rt, "settings-directory-toggle").is_some() {
                press(&mut rt, "settings-directory-toggle");
                settle(&mut rt);
            }
            let ui = rt.elements();
            let tabs: Vec<_> = ui.iter().filter(|e| e.role == "tab" && !e.exiting).collect();
            assert_eq!(tabs.len(), desktop_surfaces::SettingsTab::ALL.len(), "{family} at {w}");
            for tab in &tabs {
                let [tx, ty, tw, th] = tab.rect;
                assert!(tx >= x && tx + tw <= x + width, "{family} at {w}: {:?}", tab.key);
                let name = ui.iter().find(|e| e.role != "tab" && e.text.as_deref() == tab.label.as_deref()
                    && e.rect[0] >= tx - 1. && e.rect[1] >= ty - 1. && e.rect[1] < ty + th).expect("page name");
                assert!(!name.text_cut && name.rect[0] + name.rect[2] <= tx + tw + 1. && name.rect[3] < 24.,
                    "{family} at {w}: {:?} fits on one line", tab.key);
            }
        }
    }
}

#[test]
fn sidebar_dock_keeps_clear_of_expanded_work_area_actions() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.set_titlebar_inset(76.);
    settle(&mut rt);
    rt.state.open_work_area();
    rt.invalidate();
    settle(&mut rt);
    press(&mut rt, "work-area-size-toggle");
    settle(&mut rt);

    // The button shares the title bar with tools and leaves the expanded panel clear.
    for close in [true, false] {
        press(&mut rt, "sidebar-toggle");
        for _ in 0..40 {
            rt.frame(1. / 60.);
            let toggle = find(&rt, "sidebar-toggle").unwrap();
            let terminals = find(&rt, "chrome-agent-terminals").unwrap();
            assert!(!overlaps(toggle, terminals));
        }
        assert_eq!(rt.state.rail_hidden, close);
        if close {
            let pane = find(&rt, "work-area-page").unwrap();
            let toggle = find(&rt, "sidebar-toggle").unwrap();
            let content = find(&rt, "work-area-content").unwrap();
            assert!(toggle[1] + toggle[3] <= pane[1]);
            assert!(toggle[1] + toggle[3] < content[1]);
        }
    }

}

#[test]
fn settings_replaces_the_workspace_without_losing_thread_or_draft() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.state.editor = rune::TextEdit::new("Keep this draft");
    settle(&mut rt);
    let page = rt.state.page.clone();
    let pane = find(&rt, "conversation-pane").unwrap();

    press(&mut rt, "settings");
    settle(&mut rt);
    assert_eq!(rt.presented_focus_key(), Some("settings-search"));
    assert!(find(&rt, "settings-workspace").is_some());
    for key in ["settings-overlay", "settings-dialog"] {
        assert!(find(&rt, key).is_none(), "{key} must not appear in Settings");
    }
    for key in ["chrome-agent-terminals", "sidebar-toggle"] {
        assert!(rt.elements().iter().filter(|e| e.key.as_deref() == Some(key)).all(|e| e.inert),
            "{key} must not be interactive in Settings");
    }
    rt.pointer_down(1., 759.);
    rt.pointer_up(1., 759.);
    settle(&mut rt);
    assert!(rt.state.surfaces.is_open());

    press(&mut rt, "settings-close");
    settle(&mut rt);
    assert!(find(&rt, "settings-workspace").is_none());
    assert_eq!(find(&rt, "conversation-pane"), Some(pane));
    assert_eq!(rt.state.page, page);
    assert_eq!(rt.state.editor.text, "Keep this draft");
    assert_eq!(rt.presented_focus_key(), Some("settings"));
}

#[test]
fn settings_page_fills_the_window_below_native_chrome() {
    let band = crate::workspace_view::SETTINGS_CHROME_BAND_H;
    for (size, titlebar, revealed_top) in [
        ((1060., 760.), 76., 0.),
        ((495., 420.), 76., 0.),
        ((1180., 760.), 0., 72.),
        ((1100., 760.), 0., 0.),
    ] {
        let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, size, Env::new(true, 1.));
        rt.set_titlebar_inset(titlebar);
        rt.set_full_screen_top_inset(revealed_top);
        rt.state.surfaces.open(desktop_surfaces::DesktopSurface::Settings);
        rt.invalidate();
        settle(&mut rt);

        let expected_top = band + revealed_top;
        assert_eq!(find(&rt, "settings-workspace"), Some([0., expected_top, size.0, size.1 - expected_top]));
        let titlebar = find(&rt, "settings-titlebar").unwrap();
        assert_eq!(titlebar, [0., 0., size.0, expected_top]);
        let wide = size.0 >= desktop_surfaces::SETTINGS_WIDE_MIN_WIDTH;
        let [x, y, width, _] = find(&rt, if wide { "settings-header" } else { "settings-nav-narrow" }).unwrap();
        let rail = if wide { desktop_surfaces::SETTINGS_NAV_WIDTH } else { 0. };
        assert_eq!([x, y, width], [rail, expected_top, size.0 - rail], "the title bar of the page sits beside the sidebar");
        assert_eq!(find(&rt, "settings-nav-sidebar"), wide.then_some([0., expected_top, rail, size.1 - expected_top]));
        assert_eq!(find(&rt, "settings-titlebar-rail"), wide.then_some([0., 0., rail, expected_top]), "the sidebar's color runs to the top edge");
    }
}

#[test]
fn wide_settings_dialog_adapts_without_losing_the_tab_or_chat_draft() {
    let mut s = state("http://127.0.0.1:1", false);
    s.editor = TextEdit::new("Keep this draft");
    let mut rt = Runtime::new(s, view, (1440., 900.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(76.);
    settle(&mut rt);
    press(&mut rt, "settings");
    settle(&mut rt);
    let mode = |rt: &Runtime<State>| rt.elements().iter().find(|e|
        e.key.as_deref() == Some("settings-workspace") && !e.exiting).unwrap().role;
    assert_eq!(mode(&rt), "dialog");
    assert_eq!(find(&rt, "settings-workspace"), Some([200., 82., 1040., 780.]));
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("sidebar-toggle") && e.inert));
    let close = find(&rt, "settings-close").unwrap();
    assert_eq!([close[2], close[3]], [36., 36.]);
    assert!(close[1] >= crate::workspace_view::desktop_titlebar().height());
    press(&mut rt, "settings-tab-appearance");
    settle(&mut rt);
    rt.set_viewport((640., 690.), 1.);
    settle(&mut rt);
    assert_eq!(mode(&rt), "region");
    assert_eq!(rt.state.surfaces.settings_tab, desktop_surfaces::SettingsTab::Appearance);
    rt.set_viewport((1440., 900.), 1.);
    settle(&mut rt);
    assert_eq!(mode(&rt), "dialog");
    press(&mut rt, "settings-close");
    settle(&mut rt);
    assert!(!rt.state.surfaces.is_open());
    assert_eq!(rt.state.editor.text, "Keep this draft");
}

#[test]
fn settings_search_and_dialog_chrome_at_review_sizes() {
    for (name, w, h, dialog) in [("wide", 1360, 860, true), ("medium", 1000, 730, false), ("compact", 700, 660, false)] {
        let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (w as f32, h as f32), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        rt.set_titlebar_inset(76.);
        for font in crate::APP_FONTS { rt.add_font(*font); }
        rt.set_font_families("Inter", "OpenMono");
        settle(&mut rt);
        let sidebar = find(&rt, "sidebar-toggle").unwrap();
        let mut snapshot = std::env::var_os("TOT_SURFACE_SNAPSHOTS").map(|dir| {
            let gpu = rune::Gpu::headless();
            let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, w, h);
            (std::path::PathBuf::from(dir), gpu, renderer, target)
        });
        let mut capture = |rt: &mut Runtime<State>, file: &str| {
            if let Some((dir, gpu, renderer, target)) = &mut snapshot {
                for _ in 0..3 { renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt); }
                rune::render::write_png(&dir.join(format!("{file}.png")), w, h, &target.read(&gpu.device)).unwrap();
            }
        };
        if dialog { capture(&mut rt, "Tot - Normal window 1360x860"); }
        let command = |rt: &mut Runtime<State>, ch| {
            rt.key(rune::KeyEvent { key: rune::Key::Command(ch), mods: rune::Mods { cmd: true, ..Default::default() } });
            settle(rt);
        };
        command(&mut rt, ',');
        command(&mut rt, 'k');
        assert_eq!(rt.presented_focus_key(), Some("settings-search"));
        assert!(find(&rt, "settings-search-clear").is_none());
        assert_eq!(find(&rt, "settings-search-shortcut").is_some(), dialog);
        let close = find(&rt, "settings-close").unwrap();
        assert_eq!([close[2], close[3]], [36., 36.]);
        let face = find(&rt, "settings-close-face").unwrap();
        assert_eq!([face[2], face[3]], [28., 28.]);
        let search = find(&rt, "settings-search").unwrap();
        let field = find(&rt, "settings-search-box").unwrap();
        assert!(search[0] > field[0]);
        if !dialog { assert!(field[0] + field[2] - search[0] - search[2] < 12.); }
        let ui = rt.elements();
        assert_eq!(ui.iter().find(|e| e.key.as_deref() == Some("settings-workspace")).unwrap().role, if dialog { "dialog" } else { "region" });
        capture(&mut rt, &format!("Tot Settings - {name} {w}x{h}"));
        if dialog {
            let rail_hidden = rt.state.rail_hidden;
            let [x, y, w, h] = sidebar;
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            settle(&mut rt);
            assert_eq!(rt.state.rail_hidden, rail_hidden);
            assert!(rt.state.surfaces.is_open());
            assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("sidebar-toggle") && e.inert));
        }
        press(&mut rt, "settings-search");
        rt.key(rune::KeyEvent { key: rune::Key::Text("font".into()), mods: Default::default() });
        settle(&mut rt);
        assert!(find(&rt, "settings-result-settings-tab-appearance").is_some());
        assert!(find(&rt, "settings-search-shortcut").is_none());
        press(&mut rt, "settings-search-clear");
        assert!(rt.state.surfaces.settings_search.text.is_empty());
        assert_eq!(rt.presented_focus_key(), Some("settings-search"));
        if name == "compact" {
            // The drawer covers the page and its Close; Escape puts it away first.
            rt.key(rune::KeyEvent { key: rune::Key::Escape, mods: Default::default() });
            settle(&mut rt);
            assert!(rt.state.surfaces.is_open() && find(&rt, "settings-nav-sidebar").is_none());
        }
        rt.pointer_down(close[0] + 2., close[1] + close[3] / 2.);
        rt.pointer_up(close[0] + 2., close[1] + close[3] / 2.);
        settle(&mut rt);
        assert!(!rt.state.surfaces.is_open(), "the outer edge of the close button remains clickable");
    }
}

#[test]
fn embedded_settings_keeps_the_phone_safe_area() {
    let mut s = state("http://127.0.0.1:1", true);
    s.surfaces.open(desktop_surfaces::DesktopSurface::Settings);
    let mut rt = Runtime::new(s, view, (390., 760.), Env::new(true, 1.));
    settle(&mut rt);
    assert_eq!(find(&rt, "settings-workspace"), Some([0., 6., 390., 754.]));
}

#[test]
fn settings_open_with_every_page_on_the_left_and_the_keyboard_ready() {
    for size in [(1360., 860.), (900., 700.), (390., 700.)] {
        let narrow = size.0 < desktop_surfaces::SETTINGS_WIDE_MIN_WIDTH;
        let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        let key = |rt: &mut Runtime<State>, key: rune::Key| {
            let mods = rune::Mods { cmd: matches!(key, rune::Key::Command(_)), ..Default::default() };
            rt.key(rune::KeyEvent { key, mods });
            settle(rt);
        };
        let rows = |rt: &Runtime<State>| rt.elements().iter().filter(|e| e.role == "tab" && !e.exiting).count();
        key(&mut rt, rune::Key::Command(','));
        assert!(find(&rt, "settings-page").is_some());
        let shown = if narrow { 0 } else { desktop_surfaces::SettingsTab::ALL.len() };
        assert_eq!((rows(&rt), rt.presented_focus_key()),
            (shown, Some(if narrow { "settings-directory-toggle" } else { "settings-search" })), "{size:?}");

        // In a narrow window the drawer opens over the page, and Escape puts it away first.
        key(&mut rt, rune::Key::Command('k'));
        assert_eq!((rows(&rt), rt.presented_focus_key()), (desktop_surfaces::SettingsTab::ALL.len(), Some("settings-search")));
        assert!(find(&rt, "settings-page").is_some());
        if narrow {
            key(&mut rt, rune::Key::Escape);
            assert!(rows(&rt) == 0 && rt.state.surfaces.is_open());

            // Pressing the page puts it away too, without reaching the setting under the pointer.
            key(&mut rt, rune::Key::Command('k'));
            let detailed = rt.state.surfaces.host_prefs.detailed_replies;
            rt.pointer_down(size.0 - 30., 400.);
            rt.pointer_up(size.0 - 30., 400.);
            settle(&mut rt);
            assert!(rows(&rt) == 0 && rt.state.surfaces.is_open());
            assert_eq!(rt.state.surfaces.host_prefs.detailed_replies, detailed);
        }
        let open_list = |rt: &mut Runtime<State>| if narrow {
            press(rt, "settings-directory-toggle");
            settle(rt);
        };

        // One press reaches any page; the arrow keys walk the same rows.
        open_list(&mut rt);
        press(&mut rt, "settings-tab-updates");
        settle(&mut rt);
        assert_eq!(rt.state.surfaces.settings_tab, desktop_surfaces::SettingsTab::Updates);
        rt.update(|s, _| s.surfaces.client_update_confirm_install = true);
        settle(&mut rt);
        open_list(&mut rt);
        press(&mut rt, "settings-tab-updates");
        settle(&mut rt);
        assert!(rt.state.surfaces.client_update_confirm_install, "a press on the open page must leave its review open");
        open_list(&mut rt);
        rt.update(|_, tx| tx.focus("settings-tab-updates", true));
        settle(&mut rt);
        for (pressed, focus) in [(rune::Key::Home, "settings-tab-general"), (rune::Key::Up, "settings-search"), (rune::Key::Down, "settings-tab-general"),
            (rune::Key::Down, "settings-tab-appearance"), (rune::Key::End, "settings-tab-updates"), (rune::Key::Up, "settings-tab-host-devices")] {
            key(&mut rt, pressed);
            assert_eq!(rt.presented_focus_key(), Some(focus), "{size:?}");
        }
        key(&mut rt, rune::Key::Enter);
        assert_eq!(rt.state.surfaces.settings_tab, desktop_surfaces::SettingsTab::HostDevices);
        assert!(!rt.state.surfaces.client_update_confirm_install, "leaving Updates still dismisses its review");
        assert_eq!(rt.presented_focus_key(), Some(if narrow { "settings-directory-toggle" } else { "settings-tab-host-devices" }));
        key(&mut rt, rune::Key::Escape);
        assert!(!rt.state.surfaces.is_open());
    }
}

#[test]
fn persona_sidebar_dock_matches_tot_chat_without_moving_the_centered_header() {
    for size in [(1440., 884.), (1180., 760.), (980., 620.)] {
        let mut tot = Runtime::new(state("http://127.0.0.1:1", false), view, size, Env::new(true, 1.));
        tot.set_titlebar_inset(76.);
        settle(&mut tot);
        press(&mut tot, "sidebar-toggle");
        settle(&mut tot);
        let tot_chat = find(&tot, "sidebar-toggle").unwrap();

        let mut s = state("http://127.0.0.1:1", false);
        s.catalog.personas.push(serde_json::from_value(json!({
            "id": "odds", "name": "NFL Odds Analyst", "threadId": "persona-thread"
        })).unwrap());
        s.page = Page::Persona { id: "odds".into(), thread: None };
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.set_titlebar_inset(76.);
        settle(&mut rt);
        press(&mut rt, "sidebar-toggle");
        settle(&mut rt);
        assert!(rt.state.rail_hidden);
        let toggle = find(&rt, "sidebar-toggle").unwrap();
        let pane = find(&rt, "conversation-pane").unwrap();
        assert_eq!(toggle, tot_chat, "{size:?}: the Persona dock shares Tot chat's corner");
        assert!(toggle[1] + toggle[3] <= pane[1]);
        let heading = find(&rt, "conversation-heading").unwrap();
        assert!(toggle[1] + toggle[3] <= heading[1]);
        assert!(!overlaps(toggle, heading));
        let title = find(&rt, "conversation-title").unwrap();
        assert!(title[0] - toggle[0] - toggle[2] > 40. || size.0 < 1000., "{size:?}: no longer hangs beside the name");
        // The header stays centered in the conversation, as it was with the rail open.
        let column_mid = heading[0] + heading[2] / 2.;
        assert!((column_mid - pane[0] - pane[2] / 2.).abs() <= 1., "{size:?}: header stays centered");
    }
}

#[test]
fn sidebar_dock_stays_in_the_corner_when_project_chats_resize() {
    for worker in [false, true] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = if worker {
            Page::Worker { project: "project".into(), thread: "worker".into() }
        } else {
            Page::Project("project".into())
        };
        let mut rt = Runtime::new(s, view, (1440., 760.), Env::new(true, 1.));
        rt.set_titlebar_inset(76.);
        settle(&mut rt);
        press(&mut rt, "sidebar-toggle");
        settle(&mut rt);

        let start = find(&rt, "sidebar-toggle").unwrap();
        for width in [1440., 1180., 1000., 999., 980., 760., 495., 999., 1000., 1440.] {
            rt.set_viewport((width, 760.), 1.);
            settle(&mut rt);
            let toggle = find(&rt, "sidebar-toggle").unwrap();
            assert!(find(&rt, "project-team").is_none(), "Work stays closed while resizing to {width}");
            assert_eq!(toggle, start, "fixed when resizing to {width}");
            let header_key = if worker { "open-project" } else { "conversation-heading" };
            let header = find(&rt, header_key).unwrap();
            assert!(!overlaps(toggle, header), "width {width}: the dock must leave the header clickable");
            if (980.0..1000.0).contains(&width) {
                assert!(header[0] - toggle[0] - toggle[2] > 8., "width {width}: the button must not follow the centered header");
            }
        }
    }
}

#[test]
fn sidebar_toggle_stays_above_the_project_conversation() {
    // The project conversation moves below one fixed title-bar button.
    for (size, reduced) in [((1440., 884.), false), ((1180., 760.), false), ((1020., 640.), false), ((1180., 760.), true)] {
        let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        rt.set_titlebar_inset(76.);
        if reduced {
            rt.set_system_reduced_motion(true);
        }
        settle(&mut rt);
        let open = find(&rt, "sidebar-toggle").unwrap();
        press(&mut rt, "sidebar-toggle");
        settle(&mut rt);
        let tot_chat = find(&rt, "sidebar-toggle").unwrap();
        press(&mut rt, "sidebar-toggle");
        settle(&mut rt);
        press(&mut rt, "project/project");
        settle(&mut rt);
        assert_eq!(find(&rt, "sidebar-toggle").unwrap(), open, "{size:?}: the open toggle stays in the title bar");
        let check = |rt: &Runtime<State>, at: &str| {
            let elements = rt.elements();
            let toggles: Vec<_> = elements.iter().filter(|e| e.key.as_deref() == Some("sidebar-toggle")).collect();
            assert_eq!(toggles.len(), 1, "{size:?} {at}: exactly one sidebar toggle");
            let (toggle, alpha) = rt.presented("sidebar-toggle").unwrap();
            assert_eq!(alpha, 1., "{size:?} {at}: the toggle never fades");
            assert!(find(rt, "project-team").is_none(), "{size:?} {at}: Work is not open");
            let pane = find(rt, "conversation-pane").unwrap();
            assert!(!overlaps(toggle, pane), "{size:?} {at}: {toggle:?} stays out of the conversation {pane:?}");
            toggle
        };
        for close in [true, false] {
            press(&mut rt, "sidebar-toggle");
            for frame in 0..40 {
                rt.frame(1. / 60.);
                check(&rt, &format!("{} frame {frame}", if close { "closing" } else { "opening" }));
            }
            settle(&mut rt);
            assert_eq!(rt.state.rail_hidden, close);
            let toggle = check(&rt, "settled");
            if close {
                assert_eq!(toggle, tot_chat, "{size:?}: the same corner as Tot chat");
            } else {
                assert_eq!(toggle, open);
            }
        }

        // Reverse mid-slide in both directions: it retargets from where it is.
        for _ in 0..2 {
            press(&mut rt, "sidebar-toggle");
            for _ in 0..5 { rt.frame(1. / 60.); }
            let mid = check(&rt, "before reversal");
            press(&mut rt, "sidebar-toggle");
            let reversed = check(&rt, "reversal");
            assert!(reduced || ((reversed[0] - mid[0]).abs() <= 1. && (reversed[1] - mid[1]).abs() <= 1.), "{size:?}: {mid:?} -> {reversed:?}");
            for frame in 0..40 {
                rt.frame(1. / 60.);
                check(&rt, &format!("reversed frame {frame}"));
            }
            settle(&mut rt);
            assert_eq!(find(&rt, "sidebar-toggle").unwrap(), open);
        }

        // Closed, moving between Tot chat and the project leaves the toggle where it is.
        press(&mut rt, "sidebar-toggle");
        settle(&mut rt);
        for (page, key) in [("Tot chat", "main"), ("project", "project/project")] {
            press(&mut rt, key);
            for frame in 0..30 {
                rt.frame(1. / 60.);
                assert_eq!(rt.presented("sidebar-toggle").unwrap(), (tot_chat, 1.), "{size:?} to {page} frame {frame}");
            }
        }
    }
}

#[test]
fn single_project_has_even_horizontal_gutters() {
    let mut s = many_projects(1);
    s.page = Page::Project("p0".into());
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    settle(&mut rt);
    let [x, y, w, h] = find(&rt, "project-group").unwrap();
    let [left, top, width, height] = find(&rt, "project/p0").unwrap();
    assert_eq!([left - x, x + w - left - width], [0.; 2]);
    assert!(top >= y && top + height <= y + h);
}

#[test]
fn standalone_sidebar_keeps_usage_and_settings_pinned_below_a_long_project_list() {
    for size in [(1180., 760.), (980., 620.), (760., 520.)] {
        let mut s = many_projects(30);
        s.insights.projects_open = false;
        assert!(!s.desktop_navigation, "paired and local standalone clients report no desktop navigation");
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        assert!(find(&rt, "sidebar-tokens").is_some());
        let personas = find(&rt, "open-personas").unwrap();
        assert!(personas[1] < find(&rt, "open-projects").unwrap()[1]);
        press(&mut rt, "open-projects");
        settle(&mut rt);
        assert_eq!(find(&rt, "open-personas").unwrap(), personas);
        let well = find(&rt, "project-group").unwrap();
        let usage = find(&rt, "usage").expect("Usage is in the sidebar footer");
        let settings = find(&rt, "settings").expect("Settings is in the sidebar footer");
        for [x, y, w, h] in [usage, settings] {
            assert!(x >= 0. && y >= well[1] + well[3] && x + w <= size.0 && y + h <= size.1, "{size:?}: footer {:?} sits inside the window below the list", [x, y, w, h]);
        }
        // The list scrolls under its rim; the footer stays put and actionable.
        let rows = |rt: &Runtime<State>| rt.elements().into_iter().filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with("project/p"))).count();
        assert!((1..30).contains(&rows(&rt)), "long project lists render a window of rows");
        let first = find(&rt, "project/p0").unwrap();
        rt.pointer_move(well[0] + 40., well[1] + 40.);
        rt.wheel(well[0] + 40., well[1] + 40., -600.);
        settle(&mut rt);
        assert_ne!(find(&rt, "project/p0").map(|r| r[1]), Some(first[1]), "{size:?}: the project list scrolls");
        assert_eq!(find(&rt, "settings").unwrap(), settings, "{size:?}: footer holds while the list scrolls");
        press(&mut rt, "settings");
        settle(&mut rt);
        assert!(rt.state.surfaces.is_open(), "{size:?}: Settings opens");
        press(&mut rt, "settings-close");
        settle(&mut rt);
        press(&mut rt, "usage");
        settle(&mut rt);
        assert!(find(&rt, "rail-usage").is_some());
        press(&mut rt, "settings");
        settle(&mut rt);
        press(&mut rt, "settings-close");
        settle(&mut rt);
        assert!(find(&rt, "rail-usage").is_some());
    }
    // The phone uses the same ordering with native Usage and Settings sheets.
    let mut state = state("http://127.0.0.1:1", true);
    let opened = std::rc::Rc::new(std::cell::Cell::new(None));
    let capture = opened.clone();
    state.phone_host = Some(crate::PhoneHost {
        visible: Box::new(|| true),
        open: Box::new(move |destination| capture.set(Some(destination as u8))),
        initial_page: 0,
    });
    let mut phone = Runtime::new(state, view, (390., 844.), Env::new(true, 1.));
    phone.state.sidebar = true;
    settle(&mut phone);
    let rows = ["main", "open-personas", "phone-usage"]
        .map(|key| find(&phone, key).unwrap()[1]);
    assert!(rows.windows(2).all(|pair| pair[0] < pair[1]));
    assert!(find(&phone, "work-area").is_none());
    press(&mut phone, "phone-usage");
    assert_eq!(opened.get(), Some(crate::PhoneDestination::Usage as u8));
    press(&mut phone, "phone-settings");
    assert_eq!(opened.get(), Some(crate::PhoneDestination::Settings as u8));
    assert!(!phone.state.surfaces.is_open());
    press(&mut phone, "main");
    assert_eq!(opened.get(), Some(crate::PhoneDestination::Main as u8));
}

#[test]
fn only_the_destination_that_holds_the_pane_reads_as_selected() {
    let mut s = state("http://127.0.0.1:1", false);
    assert!(crate::workspace_view::conversation_shown(&s));
    s.open_work_area();
    assert!(!crate::workspace_view::conversation_shown(&s), "Tot chat must not stay lit beside the Work area");
    s.open_surface(crate::desktop_surfaces::DesktopSurface::Settings);
    assert!(!crate::workspace_view::conversation_shown(&s), "Tot chat must not stay lit beside Settings");
    s.surfaces.close();
    assert!(s.work_area, "closing Settings preserves the Work area");
    s.close_work_area();
    assert!(crate::workspace_view::conversation_shown(&s));
}

#[test]
fn sidebar_toggle_hit_edges_repeated_clicks_hover_focus_and_drag_region() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(76.);
    settle(&mut rt);

    let [x, y, w, h] = find(&rt, "sidebar-toggle").unwrap();
    let click_at = |rt: &mut Runtime<State>, px: f32, py: f32| {
        rt.pointer_move(px, py);
        rt.frame(0.);
        rt.pointer_down(px, py);
        rt.frame(0.);
        rt.pointer_up(px, py);
        settle(rt);
    };

    // Hover sets pointer cursor across the inset hit target.
    rt.pointer_move(x + 1., y + 1.);
    rt.frame(0.);
    assert_eq!(rt.cursor(), rune::Cursor::Pointer);

    // Every edge of the hit target toggles reliably and never starts a window drag.
    let edges = [(1., 1.), (w - 1., 1.), (1., h - 1.), (w - 1., h - 1.)];
    let mut expected_hidden = false;
    for (dx, dy) in edges {
        let [x, y, ..] = find(&rt, "sidebar-toggle").unwrap();
        let (px, py) = (x + dx, y + dy);
        click_at(&mut rt, px, py);
        expected_hidden = !expected_hidden;
        assert_eq!(rt.state.rail_hidden, expected_hidden, "edge click ({px}, {py}) must toggle sidebar");
        assert!(rt.take_titlebar_action().is_none(), "clicking sidebar-toggle must not trigger window drag");
        let after_y = 12.;
        assert_eq!(&find(&rt, "sidebar-toggle").unwrap()[1..], &[after_y, w, h]);
    }

    // Repeated close/reopen clicks work at the button's current center.
    for _ in 0..4 {
        let [x, y, w, h] = find(&rt, "sidebar-toggle").unwrap();
        click_at(&mut rt, x + w / 2., y + h / 2.);
        expected_hidden = !expected_hidden;
        assert_eq!(rt.state.rail_hidden, expected_hidden);
    }

    // Keyboard focus traversal reaches sidebar-toggle and activates it via Space.
    for _ in 0..20 {
        if rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("sidebar-toggle")) {
            break;
        }
        rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
        rt.frame(0.);
    }
    assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("sidebar-toggle")));
    rt.key(KeyEvent { key: Key::Text(" ".into()), mods: Default::default() });
    settle(&mut rt);
    expected_hidden = !expected_hidden;
    assert_eq!(rt.state.rail_hidden, expected_hidden);

    // Drag area outside the toggle does not toggle the sidebar and stays draggable.
    let drag_x = 500.;
    let drag_y = 26.;
    rt.pointer_move(drag_x, drag_y);
    rt.frame(0.);
    assert_ne!(rt.cursor(), rune::Cursor::Pointer);
    rt.pointer_down(drag_x, drag_y);
    rt.frame(0.);
    rt.pointer_move(drag_x + 16., drag_y);
    rt.frame(0.);
    let drag_action = rt.take_titlebar_action();
    rt.pointer_up(drag_x + 16., drag_y);
    settle(&mut rt);
    assert_eq!(rt.state.rail_hidden, expected_hidden, "dragging chrome band must not toggle sidebar");
    assert_eq!(drag_action, Some(rune::TitlebarAction::Drag), "area outside sidebar toggle must drag window");
}

#[test]
fn escape_steps_back_from_overlays_and_workers() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.frame(0.);
    let escape = || KeyEvent { key: Key::Escape, mods: Default::default() };
    rt.state.show_flight_inspector = true;
    rt.invalidate();
    settle(&mut rt);
    rt.key(escape());
    rt.frame(0.);
    assert!(!rt.state.show_flight_inspector);
    rt.key(escape());
    rt.frame(0.);
    assert_eq!(rt.state.page, Page::Project("project".into()));
}

#[test]
fn team_control_hovers_and_points_on_the_capsule_it_draws() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let mut rt = Runtime::new(s, view, (900., 760.), Env::new(true, 1.));
    rt.frame(0.);
    let team = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("open-team")).unwrap();
    assert_eq!(team.label.as_deref(), Some("Show project work, 1 running"));
    let [x, y, w, h] = team.rect;
    assert!(h <= 30., "hit target {h} is taller than the capsule");
    rt.pointer_move(x + w / 2., y + h / 2.);
    rt.frame(0.);
    assert_eq!(rt.cursor(), rune::Cursor::Pointer);
    rt.pointer_move(x + w / 2., y + h + 6.);
    rt.frame(0.);
    assert_ne!(rt.cursor(), rune::Cursor::Pointer);
}

#[test]
fn sent_message_shows_at_once_retries_under_its_id_and_yields_to_history() {
    let mut s = state("http://127.0.0.1:1", false);
    s.editor = TextEdit::new("Ship it");
    assert!(s.send());
    assert_eq!(s.editor.text, "");
    let id = s.outbox.entries(&Page::Main)[0].id.clone();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.frame(0.);
    assert!(find(&rt, &format!("entry/{id}")).is_some());
    rt.state.outbox.clear_in_flight(&Page::Main);
    rt.state.outbox.apply_result(
        &Page::Main,
        &id,
        Err("Couldn't send".into()),
        &rt.state.host.clone(),
        None,
    );
    rt.invalidate();
    rt.frame(0.);
    assert!(find(&rt, "retry-send").is_some());
    assert!(rt.state.retry());
    assert_eq!(rt.state.outbox.entries(&Page::Main)[0].id, id);
    rt.state.outbox.clear_in_flight(&Page::Main);
    // Polled history without the message keeps it in place; the host's copy replaces it.
    rt.state.messages = vec![];
    rt.state.reconcile();
    assert!(rt.state.outbox.has_entries(&Page::Main));
    rt.state.messages = serde_json::from_value(json!([{"role":"user","text":"Ship it","id":id}])).unwrap();
    rt.state.reconcile();
    assert!(rt.state.outbox.is_empty());
    rt.invalidate();
    settle(&mut rt);
    assert!(rt.elements().iter().filter(|e| !e.exiting && e.key.as_deref() == Some(&format!("entry/{id}"))).count() == 1);
}

#[test]
fn jump_to_latest_shows_only_while_scrolled_up() {
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = (0..40)
        .map(|i| serde_json::from_value(json!({"role":"assistant","text":format!("Reply {i}\n\nwith a second paragraph")})).unwrap())
        .collect();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    for _ in 0..3 {
        rt.frame(0.);
    }
    assert!(find(&rt, "jump-latest").is_none());
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..10 {
        rt.wheel(x + w / 2., y + h / 2., 200.);
        rt.frame(1. / 60.);
    }
    for _ in 0..30 {
        rt.frame(1. / 60.);
    }
    assert!(rt.state.away_from_latest && find(&rt, "jump-latest").is_some());
    press(&mut rt, "jump-latest");
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    assert!(!rt.state.away_from_latest && find(&rt, "jump-latest").is_none());
}

fn reply(id: &str) -> Message {
    serde_json::from_value(json!({"role":"assistant","id":id,"text":format!("Reply {id}\n\nwith a second paragraph")})).unwrap()
}

#[test]
fn opening_a_conversation_does_not_queue_behind_sidebar_icons() {
    use std::sync::mpsc;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut s = state(&format!("http://{}", listener.local_addr().unwrap()), false);
    let (icon, started) = mpsc::channel();
    let (history, requested) = mpsc::channel();
    let server = thread::spawn(move || {
        let mut stalled_icons = Vec::new();
        for socket in listener.incoming() {
            let mut socket = socket.unwrap();
            let mut line = String::new();
            BufReader::new(&socket).read_line(&mut line).unwrap();
            if line.contains("/api/project-icon?") {
                stalled_icons.push(socket);
                let _ = icon.send(());
            } else if line.contains("/api/agent?threadId=thread-11") {
                let body = r#"{"items":[]}"#;
                write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                history.send(stalled_icons.len()).unwrap();
                break;
            }
        }
    });
    let mut projects = catalog();
    projects.project_bots = (0..12).map(|i| serde_json::from_value(json!({
        "id":format!("bot-{i}"), "name":format!("Project {i}"), "projectId":format!("id-{i}"),
        "threadId":format!("thread-{i}")
    })).unwrap()).collect();
    s.refreshed(Ok(projects));
    started.recv_timeout(Duration::from_secs(3)).unwrap();
    s.messages = vec![reply("cached-main")];
    s.open(Page::Project("bot-11".into()));
    assert_eq!(requested.recv_timeout(Duration::from_secs(3)).unwrap(), 1);
    s.away_from_latest = true;
    s.transcript_scroll.set(Some(TranscriptScroll { offset: 214., end: 300., moved_by_hand: false, reached_end_by_hand: false, request_earlier: false }));
    s.open(Page::Main);
    assert_eq!(s.messages[0].id.as_deref(), Some("cached-main"));
    // Finishing a read offscreen retains its result, including an empty thread.
    let start = Instant::now();
    assert!(s.recent.iter().any(|slot| slot.foreground.is_some()));
    s.open(Page::Project("bot-11".into()));
    assert_eq!(s.transcript_opening.as_ref().and_then(|opening| opening.position.as_ref().map(|position| position.offset)), Some(214.));
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    while !rt.state.history_loaded {
        assert!(start.elapsed() < Duration::from_secs(3), "the original server only answered once");
        rt.update(|_, tx| tx.request_poll());
        rt.frame(start.elapsed().as_secs_f64());
        thread::sleep(Duration::from_millis(2));
    }
    server.join().unwrap();
}

#[test]
fn a_clock_only_catalog_refresh_does_not_repaint() {
    let mut s = state("http://127.0.0.1:1", false);
    let catalog = |server_time_ms, reply: Option<&str>| Catalog {
        server_time_ms,
        latest_reply_id: reply.map(str::to_owned),
        ..Default::default()
    };
    assert!(s.refreshed(Ok(catalog(1000, None))));
    assert!(!s.refreshed(Ok(catalog(2000, None))));
    assert_eq!(s.catalog.server_time_ms, 2000);
    assert!(s.refreshed(Ok(catalog(2000, Some("new-reply")))));
}

#[test]
fn identical_history_polls_do_not_invalidate_the_transcript() {
    let mut s = state("http://127.0.0.1:1", false);
    let page = || HistoryPage { earlier_conversation: None, tracked_send: None, messages: vec![reply("reply")], older: None };
    assert!(s.recent_loaded(page()), "the initial page is visible work");
    assert!(!s.recent_loaded(page()), "an unchanged snapshot is not visible work");
    let mut streaming = page();
    streaming.messages[0].streaming = true;
    assert!(s.recent_loaded(streaming), "stream start refreshes the same row");
    assert!(s.recent_loaded(page()), "settlement refreshes the same row");
    assert!(!s.recent_loaded(page()));
}

#[test]
fn duplicate_host_rows_do_not_grow_retained_history() {
    let mut s = state("http://127.0.0.1:1", false);
    s.older_messages = vec![reply("older")];
    let page = || HistoryPage { earlier_conversation: None, tracked_send: None, messages: vec![reply("a"), reply("a")], older: None };
    assert!(s.recent_loaded(page()));
    assert!(!s.recent_loaded(page()));
    assert_eq!(s.messages.len(), 1);
}

#[test]
fn first_working_receipt_invalidates_an_unchanged_snapshot() {
    let mut s = state("http://127.0.0.1:1", false);
    s.history_loaded = true;
    s.track_send("sent".into());
    let page = || HistoryPage {
        earlier_conversation: None,
        tracked_send: Some(serde_json::from_value(json!({"id":"sent","working":true})).unwrap()),
        messages: vec![], older: None,
    };
    assert!(s.recent_loaded(page()));
    assert!(!s.recent_loaded(page()));
}

#[test]
fn overlapping_main_replies_keep_chronology_and_show_which_run_is_replying() {
    let message = |id: &str, role: &str, run: &str, second: u8, position: u64, streaming: bool| {
        serde_json::from_value::<Message>(json!({
            "id": id, "role": role, "run_id": run, "text": id,
            "created_at": format!("2026-12-01T12:00:{second:02}.000Z"),
            "position": position, "streaming": streaming,
        })).unwrap()
    };
    let first = || message("first", "user", "first-run", 1, 1, false);
    let later = || message("later", "user", "later-run", 2, 2, false);
    let update = |streaming| message("early-progress", "assistant", "first-run", 3, 5, streaming);
    let early_reply = || message("early-reply", "assistant", "first-run", 4, 3, false);
    let later_reply = || message("later-reply", "assistant", "later-run", 5, 4, false);
    let page = |messages| HistoryPage { earlier_conversation: None, messages, older: None, tracked_send: None };
    let mut s = state("http://127.0.0.1:1", false);
    s.older_messages = vec![first()];
    s.messages = vec![later(), early_reply(), later_reply()];
    assert!(s.recent_loaded(page(vec![later(), update(true), early_reply(), later_reply()])));
    assert!(s.recent_loaded(page(vec![later(), update(false), early_reply(), later_reply()])));
    let ids: Vec<_> = s.older_messages.iter().chain(&s.messages)
        .map(|message| message.id.as_deref().unwrap()).collect();
    assert_eq!(ids, ["first", "later", "early-progress", "early-reply", "later-reply"]);
    assert!(!s.messages[1].streaming);

    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    for width in [1180., 390.] {
        rt.set_viewport((width, 760.), 1.);
        settle(&mut rt);
        assert!(find(&rt, "entry/early-progress/earlier-request").is_some());
        assert!(find(&rt, "entry/early-reply/sender").is_none());
        assert!(find(&rt, "entry/later-reply/sender").is_none());
        assert!(find(&rt, "entry/later-reply/earlier-request").is_none());
        let y = |id: &str| find(&rt, &format!("entry/{id}")).unwrap()[1];
        assert!(y("later") < y("early-progress") && y("early-progress") < y("later-reply"));
    }
    rt.state.recent_loaded(page(vec![
        first(), message("later", "user", "first-run", 2, 2, false), update(false),
        early_reply(),
    ]));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "entry/early-progress/earlier-request").is_none(), "same-run steering stays together");
}

#[test]
fn recent_refresh_keeps_the_reader_and_repairs_a_missed_window_in_order() {
    use std::sync::{Arc, Mutex};
    let message = |i: u64| json!({
        "id":format!("m{i}"), "role":"assistant", "text":"Message",
        "created_at":"2026-12-01T12:00:00Z", "position":i,
    });
    let page = |range: std::ops::Range<u64>, cursor: &str| HistoryPage {
        earlier_conversation: None, tracked_send: None, older: Some(HistoryCursor::Main(cursor.into())),
        messages: range.map(|i| serde_json::from_value(message(i)).unwrap()).collect(),
    };
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        history: (0..30).map(message).collect(), ..Default::default()
    }));
    let mut s = state(&serve_attachment_host(fixture), false);
    s.next_read = f64::MAX;
    s.recent_loaded(page(10..20, "10"));
    s.away_from_latest = true;
    s.recent_loaded(page(11..21, "11"));
    assert_eq!(s.messages.first().unwrap().id.as_deref(), Some("m10"));
    assert_eq!(s.older, Some(HistoryCursor::Main("10".into())));
    s.recent_loaded(page(30..40, "30"));
    assert_eq!(s.older, Some(HistoryCursor::Main("30".into())));
    let mut rt = Runtime::new(s, view, (980., 650.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "gap recovery", |s| s.older.is_none());
    let all: Vec<_> = rt.state.older_messages.iter().chain(&rt.state.messages)
        .map(|m| m.chronology().unwrap().1).collect();
    assert_eq!(all, (0..40).collect::<Vec<_>>());
    assert!(!rt.state.recent_loaded(page(30..40, "30")));
    assert!(rt.state.older.is_none());
}

#[test]
fn scrolling_toward_the_top_fetches_one_page_and_holds_the_visible_reply() {
    use std::sync::{Arc, Mutex};
    let rows: Vec<_> = (0..50).map(|i| json!({
        "id":format!("old{i}"),"role":"assistant","text":format!("Old {i}")
    })).collect();
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        earlier_pages: [
            json!({"messages":rows,"hasOlder":true,"cursor":"older"}),
            json!({"messages":[],"hasOlder":false}),
        ].into(),
        ..Default::default()
    }));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.next_read = f64::MAX;
    s.messages = (50..65).map(|i| reply(&format!("m{i}"))).collect();
    s.older = Some(HistoryCursor::Main("50".into()));
    s.history_loaded = true;
    s.transcript_opening = Some(TranscriptOpening::new(None, false));
    let mut rt = Runtime::new(s, view, (1100., 650.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    assert_eq!(rt.state.transcript_windowed, Some(true));
    assert!(!rt.state.earlier.is_pending() && rt.state.older_messages.is_empty());
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..20 {
        rt.wheel(x + w / 2., y + h / 2., 160.);
        rt.frame(1. / 60.);
        if rt.state.transcript_scroll.get().is_some_and(|pos| pos.request_earlier) { break; }
    }
    let (key, before) = rt.state.transcript_row.borrow().clone().expect("first visible message");
    pump(&mut rt, "earlier page on upward scroll", |s| !s.older_messages.is_empty());
    settle(&mut rt);
    assert_eq!(fixture.lock().unwrap().earlier_pages.len(), 1, "one page per upward scroll");
    assert_eq!(rt.state.older_messages.len(), 50);
    let after = find(&rt, &key).expect("visible anchor")[1] - find(&rt, "transcript").unwrap()[1];
    assert!((before - after).abs() <= 2., "{key} moved from {before} to {after}");
    assert!(find(&rt, "entry/old0").is_none(), "distant rows should remain unmounted");
}

#[test]
fn load_earlier_prepends_in_place_and_live_refresh_keeps_the_pages_joined() {
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = (10..40).map(|i| reply(&format!("m{i}"))).collect();
    s.older = Some(HistoryCursor::Main("cursor".into()));
    let mut rt = Runtime::new(s, view, (1180., 600.), Env::new(true, 1.));
    // A key press hands the test a Tx, as the app's poll gets one.
    rt.on_key = Some(|s, _, tx| poll(s, 0., tx));
    settle(&mut rt);
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..40 {
        rt.wheel(x + w / 2., y + h / 2., 400.);
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    let top = y + workspace_view::MAIN_IDENTITY_HEIGHT + 20.;
    assert!(find(&rt, "load-earlier").is_some_and(|r| (r[1] - top).abs() <= 2.), "not at the top");
    let reply_y = |rt: &Runtime<State>| rt.elements().into_iter()
        .find(|el| el.text.as_deref() == Some("Reply m10") && !el.exiting && el.visible[3] > 1.)
        .unwrap().rect[1] - find(rt, "transcript").unwrap()[1];
    let before = reply_y(&rt);
    rt.state.earlier.request((), |_| {
        Ok(HistoryPage { earlier_conversation: None, tracked_send: None, messages: (0..10).map(|i| reply(&format!("m{i}"))).collect(), older: None })
    });
    let start = Instant::now();
    while rt.state.older_messages.is_empty() {
        assert!(start.elapsed() < Duration::from_secs(3));
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    assert!(find(&rt, "entry/m0").is_some() && find(&rt, "load-earlier").is_none());
    let after = reply_y(&rt);
    assert!((after - before).abs() <= 2., "first reply text moved from {before} to {after}");
    // The recent window slides forward; the shown conversation stays continuous.
    rt.state.recent_loaded(HistoryPage { earlier_conversation: None, tracked_send: None, messages: (11..41).map(|i| reply(&format!("m{i}"))).collect(), older: None });
    let ids: Vec<_> = rt.state.older_messages.iter().chain(&rt.state.messages).filter_map(|m| m.id.clone()).collect();
    assert_eq!(ids, (0..41).map(|i| format!("m{i}")).collect::<Vec<_>>());
    rt.state.older = Some(HistoryCursor::Main("earlier".into()));
    rt.state.open(Page::Project("project".into()));
    rt.state.messages.push(reply("project-only"));
    rt.state.open(Page::Main);
    assert_eq!(rt.state.older, Some(HistoryCursor::Main("earlier".into())));
    assert_eq!(rt.state.older_messages.first().and_then(|m| m.id.as_deref()), Some("m0"));
    assert_eq!(rt.state.messages.last().and_then(|m| m.id.as_deref()), Some("m40"));
}

#[test]
fn handoff_disclosure_flips_in_place_and_keeps_its_focus() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.messages = vec![serde_json::from_value(json!({"role":"agent","id":"h1","senderThreadId":"bot-thread",
        "text":"Line\n".repeat(20)})).unwrap()];
    let mut rt = Runtime::new(s, view, (1180., 700.), Env::new(true, 1.));
    settle(&mut rt);
    let more = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("more/h1")).unwrap();
    assert_eq!(more.label.as_deref(), Some("Show full message"));
    let top = find(&rt, "entry/h1").unwrap()[1];
    press(&mut rt, "more/h1");
    settle(&mut rt);
    assert!(rt.state.expanded_messages.contains("h1"));
    let more = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("more/h1")).unwrap();
    assert_eq!(more.label.as_deref(), Some("Show less"));
    assert!(more.focused);
    assert!((find(&rt, "entry/h1").unwrap()[1] - top).abs() <= 1.);
}

fn overlaps(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
}

#[test]
fn narrow_mac_window_keeps_every_control_clear_of_the_traffic_lights() {
    // Close, minimise and zoom at (16, 19), 14pt on a 23pt pitch.
    let lights = [12., 15., 68., 22.];
    let s = state("http://127.0.0.1:1", false);
    let mut rt = Runtime::new(s, view, (495., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.set_titlebar_inset(76.);
    let check = |rt: &Runtime<State>, scene: &str| {
        assert!(find(rt, "open-channels").is_none(), "{scene}: redundant Channels button");
        for e in rt.elements() {
            if e.role == "button" {
                assert!(!overlaps(e.rect, lights), "{scene}: {:?} {:?} under the lights", e.key, e.rect);
            }
        }
    };
    settle(&mut rt);
    check(&rt, "main chat");
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(rt.state.sidebar);
    check(&rt, "channels");
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    settle(&mut rt);
    assert!(!rt.state.sidebar);
    rt.state.page = Page::Project("project".into());
    rt.invalidate();
    settle(&mut rt);
    check(&rt, "project");
}

fn timed(mut s: State) -> State {
    s.catalog.server_time_ms = 900_000;
    let worker = &mut s.catalog.project_bots[0].workers[0];
    worker.title = "Act as the implementation sub-agent for this task.\n\nRebuild the native chat header so very long worker titles wrap cleanly".into();
    worker.run.timing = serde_json::from_value(json!({"startMs":1000,"endMs":85000})).unwrap();
    s
}

#[test]
fn desktop_sidebar_has_equal_gutters_to_window_and_pane() {
    for width in [720., 980., 1180., 1600.] {
        let s = state("http://127.0.0.1:1", false);
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let pane = find(&rt, "conversation-pane").unwrap();
        for key in ["main", "project-group", "sidebar-footer"] {
            let [left, _, w, _] = find(&rt, key).unwrap();
            let right = pane[0] - left - w;
            assert!((left - right).abs() <= 1., "{width} {key}: left {left}, right {right}");
        }
    }
}

#[test]
fn sidebar_destinations_share_the_project_name_column() {
    let s = state("http://127.0.0.1:1", false);
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    settle(&mut rt);
    let elements = rt.elements();
    let left = |name| elements.iter().find(|e| e.text.as_deref() == Some(name)).unwrap().rect[0];
    assert!(!elements.iter().any(|e| e.key.as_deref() == Some("open-review")));
    for destination in ["Tot chat", "Personas", "Usage"] {
        assert!((left(destination) - left("Field Notes")).abs() < 1., "{destination}");
    }
}

#[test]
fn project_header_keeps_identity_inline() {
    for (width, name) in [(360., "Tot"), (390., "A project with a long descriptive name"), (980., "Tot"), (1300., "Tot")] {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog.project_bots[0].name = name.into();
        s.page = Page::Project("project".into());
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let title = find(&rt, "conversation-title").unwrap();
        let [x, _, width, _] = find(&rt, "conversation-pane").unwrap();
    let [_, y, _, height] = find(&rt, "worker-reasoning").unwrap();
    let meta = [x, y, width, height];
        let mid = |r: [f32; 4]| r[1] + r[3] / 2.;
        assert!((mid(title) - mid(meta)).abs() <= 1., "{width}: {title:?} {meta:?}");
        assert!(title[2] > 0. && title[0] + title[2] <= meta[0]);
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Project")));
        if let Some(team) = find(&rt, "open-team") {
            assert!((mid(team) - mid(meta)).abs() <= 1.);
            assert!(meta[0] + meta[2] <= team[0] && team[0] + team[2] <= width);
        }
    }
}

#[test]
fn project_jobs_group_work_without_losing_pause_controls() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.environment_id = Some("test-host".into());
    s.can_operate = true;
    s.page = Page::Project("project".into());
    let project = &mut s.catalog.project_bots[0];
    project.workers = serde_json::from_value(json!([
        {"threadId":"worker-a","title":"Inspect audio","status":"running","activeRunId":"a",
            "job":{"id":"review","title":"Review audio"}},
        {"threadId":"worker-b","title":"Test delegation","status":"interrupted","paused":true,"runId":"b",
            "job":{"id":"review","title":"Review audio"}},
        {"threadId":"worker-c","title":"Check billing","status":"waiting",
            "job":{"id":"billing","title":"Please check billing for me"}}
    ])).unwrap();
    let mut rt = Runtime::new(s, view, (850., 760.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "open-team");
    settle(&mut rt);
    let y = |key| find(&rt, key).unwrap()[1];
    assert!(rt.elements().iter().all(|el| !matches!(el.text.as_deref(),
        Some("Review audio" | "Please check billing for me"))));
    assert!(y("project-job/review") < y("team/worker-a"));
    assert!(y("team/worker-a") < y("team/worker-b"));
    assert!(y("team/worker-b") < y("project-job/billing"));
    assert!(find(&rt, "team-resume/worker-b").is_some());
    assert!(find(&rt, "team-settle/worker-b").is_some());
}

#[test]
fn scheduled_persona_rows_expand_independently_and_leave_user_text_alone() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Persona { id: "editor".into(), thread: None };
    let prompt = "Before this scheduled job, reload fantasy/SKILL.md";
    s.messages = (0..4).map(|i| {
        serde_json::from_value::<transcript::ThreadItem>(json!({
            "type":"user_message", "itemId":format!("item-{i}"), "messageId":format!("input-{i}"),
            "createdBy":"user", "creationSource":"server", "text":prompt,
            "scheduledRoutine": (i > 0).then(|| json!({"title":"Lineup check","routineId":"lineup",
                "scheduledFor":format!("2026-12-1{i}T08:00:00Z"), "runId":format!("run-{i}"),
                "task":format!("Task {i}")}))
        })).unwrap().present(true).unwrap()
    }).collect();
    assert!(s.messages[0].is_own_message());
    assert!(!s.messages[1].is_own_message());
    let mut rt = Runtime::new(s, view, (1100., 760.), Env::new(true, 1.));
    settle(&mut rt);
    let count = |rt: &Runtime<State>, text: &str| rt.elements().iter()
        .filter(|e| !e.exiting && e.text.as_deref() == Some(text)).count();
    assert_eq!(count(&rt, "Scheduled routine"), 3);
    assert_eq!(count(&rt, prompt), 1);
    assert_eq!(count(&rt, "Task 2"), 0);
    press(&mut rt, "entry/item-2/scheduled");
    settle(&mut rt);
    assert_eq!(count(&rt, "Task 2"), 1);
    assert_eq!(count(&rt, "Task 1") + count(&rt, "Task 3"), 0);
}

#[test]
fn project_context_panel_returns_to_the_same_chat_and_draft() {
    for width in [390., 850., 1380.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.catalog.project_bots[0].project_id = Some("project-id".into());
        s.editor = TextEdit::new("An unsent project message");
        s.messages = (0..40).map(|i| reply(&format!("project-{i}"))).collect();
        s.messages[1].text = "A long paragraph in a project reply. ".repeat(200);
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        rt.update(|_, tx| tx.scroll_to_instant("transcript", 0., 360.));
        settle(&mut rt);
        let before = rt.state.saved_transcript_position().unwrap().row.unwrap();
        press(&mut rt, "project-context-open");
        settle(&mut rt);
        let [x, _, w, _] = find(&rt, "project-context").unwrap();
        let [close_x, _, close_w, _] = find(&rt, "project-context-close").unwrap();
        assert!(close_x >= x && close_x + close_w <= x + w && x + w <= width);
        if width == 1380. {
            let [chat_x, _, chat_w, _] = find(&rt, "conversation-pane").unwrap();
            assert!(chat_x + chat_w <= x + 1., "The context rail should sit to the right of chat");
        } else {
            assert!(find(&rt, "conversation-pane").is_none());
        }
        press(&mut rt, "project-context-close");
        settle(&mut rt);
        assert!(!rt.state.project_context.is_open());
        assert!(rt.elements().iter().all(|e| e.exiting || e.key.as_deref() != Some("project-context")));
        assert_eq!(rt.state.page, Page::Project("project".into()));
        assert_eq!(rt.state.editor.text, "An unsent project message");
        let after = rt.state.saved_transcript_position().expect("still reading").row.unwrap();
        assert_eq!(after.0, before.0);
        assert!((after.1 - before.1).abs() < 2., "{width}: {before:?} -> {after:?}");
        assert!(find(&rt, "jump-latest").is_some());
    }
}

#[test]
fn queued_project_status_stays_in_team_not_the_conversation_header() {
    for width in [390., 1100.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.catalog.project_bots[0].queued = true;
        s.catalog.project_bots[0].workers[0].run.status = "queued".into();
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let elements = rt.elements();
        let header = elements.iter().find(|el| el.key.as_deref() == Some("conversation-heading")).unwrap();
        assert!(!elements.iter().any(|el| el.path.starts_with(&header.path) && el.text.as_deref() == Some("Queued")));
        if width == 1100. {
            assert!(elements.iter().any(|el| el.path.starts_with(&header.path) && el.text.as_deref() == Some("Project")));
        }

        if find(&rt, "project-team").is_none() {
            press(&mut rt, "open-team");
        }
        settle(&mut rt);
        assert!(find(&rt, "project-team").is_some());
        assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Queued")
            || el.label.as_deref().is_some_and(|label| label.contains("Queued"))));
    }
}

#[test]
fn worker_header_wraps_its_title_beside_a_reserved_team_control() {
    for width in [390., 480., 720., 1180.] {
        let mut s = timed(state("http://127.0.0.1:1", false));
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.messages = vec![reply("first")];
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let title = find(&rt, "conversation-title").unwrap();
        let heading = find(&rt, "conversation-heading").unwrap();
        if let Some(team) = find(&rt, "open-team") {
            assert!(!overlaps(title, team), "{width}: title runs under Team");
            assert!(team[3] >= 28. && team[0] + team[2] <= heading[0] + heading[2] + 0.5);
        }
        let words: Vec<_> = rt.elements().into_iter().filter_map(|e| e.text).collect();
        // The role chip is the first thing to go when the column is tight.
        assert_eq!(words.iter().any(|w| w == "Implementation sub-agent"), width >= 1180., "{width}: role chip");
        let first = find(&rt, "entry/first").unwrap();
        assert!(heading[1] + heading[3] <= first[1], "{width}: header overlaps the transcript");
    }
}

#[test]
fn in_flight_worker_rows_align_with_the_project_and_keep_timers_inside() {
    for width in [390., 480., 720., 1180.] {
        let s = timed(state("http://127.0.0.1:1", false));
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        rt.state.show_flight_inspector = true;
        settle(&mut rt);
        assert!(find(&rt, "flight-heading").is_some(), "{width}: dialog has a persistent heading");
        let lead = find(&rt, "flight-project/project").unwrap();
        let worker = find(&rt, "worker/child").unwrap();
        let group = find(&rt, "flight-group/project").unwrap();
        assert!((lead[0] - worker[0]).abs() <= 0.5 && (lead[2] - worker[2]).abs() <= 0.5, "{width}");
        let time = find(&rt, "elapsed/child").unwrap();
        assert!(time[0] + time[2] <= worker[0] + worker[2] - 8., "{width}: timer past the row");
        assert!(group[0] >= 0. && group[0] + group[2] <= width, "{width}: group off screen");
        let row = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("worker/child")).unwrap();
        assert!(row.label.unwrap().contains("1:24"));
    }
}

#[test]
fn needing_a_response_is_an_icon_with_its_name_kept_for_assistive_tech() {
    for page in [Page::Project("project".into()), Page::Worker { project: "project".into(), thread: "child".into() }] {
        let mut s = state("http://127.0.0.1:1", false);
        let run = &mut s.catalog.project_bots[0].workers[0].run;
        run.status = "waiting".into();
        run.attention = Some("question".into());
        let request = serde_json::from_value(json!({
            "key":"q1", "threadId":"child", "environmentId":"env", "projectId":"project", "requestId":"req",
            "title":"Choose the destination", "status":"pending", "schemaHash":"v1",
            "questions":[{"id":"dest","question":"Where should it go?","options":[]}]
        })).unwrap();
        s.decisions.apply_snapshot(host::DecisionsSnapshot {
            pending_inputs: Ok(vec![request]),
            coordinator: Ok(host::CoordinatorStatus::default()),
        }, &s.catalog);
        s.page = page.clone();
        let mut rt = Runtime::new(s, view, (1280., 760.), Env::new(true, 1.));
        settle(&mut rt);
        for in_flight in [false, true] {
            rt.state.show_flight_inspector = in_flight;
            rt.invalidate();
            settle(&mut rt);
            let elements = rt.elements();
            let attention = ["Needs your response", "Approval needed"];
            assert!(
                !elements.iter().any(|e| e.text.as_deref().is_some_and(|t| attention.contains(&t))),
                "{page:?} in_flight={in_flight}: {:?}", elements.iter().filter_map(|e| e.text.as_ref()).collect::<Vec<_>>()
            );
            let key = if in_flight { "worker/child" } else { "team/child" };
            if let Some(row) = elements.iter().find(|e| e.key.as_deref() == Some(key)) {
                let label = row.label.as_deref().unwrap();
                assert!(attention.iter().any(|a| label.contains(a)), "{label}");
            }
        }
    }
}

#[test]
fn work_area_titlebar_toggle_and_chord_and_escape_return() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    settle(&mut rt);
    let toggle = find(&rt, "work-area").unwrap();
    let changes = find(&rt, "chrome-project-changes").unwrap();
    assert!(toggle[0] > changes[0] && toggle[1] == changes[1]);
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    assert!(rt.state.rail_hidden);
    press(&mut rt, "work-area");
    settle(&mut rt);
    assert!(rt.state.work_area && rt.state.rail_hidden);
    assert_eq!(find(&rt, "work-area").unwrap(), toggle);
    assert!(find(&rt, "work-area-close").is_none());
    press(&mut rt, "work-area");
    settle(&mut rt);
    assert!(!rt.state.work_area && rt.state.rail_hidden);
    press(&mut rt, "sidebar-toggle");
    settle(&mut rt);
    press(&mut rt, "work-area");
    settle(&mut rt);
    assert!(rt.state.work_area && find(&rt, "work-area-page").is_some() && find(&rt, "work-area-launcher").is_some());
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    settle(&mut rt);
    assert!(!rt.state.work_area && find(&rt, "message").is_some());
    rt.key(chord('e'));
    settle(&mut rt);
    assert!(rt.state.work_area);
    press(&mut rt, "main");
    settle(&mut rt);
    assert!(rt.state.work_area && find(&rt, "message").is_some());
    press(&mut rt, "composer-activity");
    settle(&mut rt);
    assert!(rt.state.work_area && rt.state.show_flight_inspector && find(&rt, "work-area-page").is_some());
}

#[test]
fn enter_and_click_display_and_dispatch_immediately_against_delayed_host_without_losing_bubbles() {
    ordered_composer_sends_before_the_previous_ack(None);
}

#[test]
fn persona_composer_sends_and_shows_activity_before_the_previous_ack() {
    ordered_composer_sends_before_the_previous_ack(Some("persona-thread"));
}

fn ordered_composer_sends_before_the_previous_ack(persona_thread: Option<&'static str>) {
    use std::io::Read;
    use std::sync::mpsc;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (seen_tx, seen_rx) = mpsc::channel::<Value>();
    let (gate_tx, gate_rx) = mpsc::channel::<()>();

    let server = thread::spawn(move || {
        let mut held = Vec::new();
        while held.len() < 2 {
            let (mut conn, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(conn.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut len = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            let send_path = if persona_thread.is_some() { "/api/persona-chat/message" } else { "/api/message" };
            if first.starts_with(&format!("POST {send_path} ")) {
                let payload: Value = serde_json::from_slice(&body).unwrap();
                seen_tx.send(payload).unwrap();
                held.push(conn);
            } else {
                // Delayed/stale history returns empty so we also verify no bubbles are dropped.
                let reply = r#"{"messages":[]}"#;
                write!(
                    conn,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .unwrap();
            }
        }
        for mut conn in held {
            gate_rx.recv().unwrap();
            conn.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: 18\r\nConnection: close\r\n\r\n{\"delivered\":true}").unwrap();
        }
    });

    let mut s = state(&endpoint, false);
    s.catalog.ordered_chat_delivery = true;
    if persona_thread.is_none() {
        s.catalog.activity_workers = Some(serde_json::from_value(json!([{
            "threadId":"background-worker", "rootThreadId":"other-thread"
        }])).unwrap());
    }
    let page = if let Some(thread) = persona_thread {
        s.catalog.ordered_persona_delivery = true;
        s.catalog.personas = serde_json::from_value(json!([{
            "id":"reviewer", "name":"Reviewer", "threadId": thread
        }])).unwrap();
        Page::Persona { id: "reviewer".into(), thread: Some(thread.into()) }
    } else {
        Page::Main
    };
    s.page = page.clone();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(|s, ev, tx| {
        if ev.key == Key::Pause {
            return poll(s, 0., tx);
        }
        on_key(s, ev, tx)
    });
    settle(&mut rt);

    // 1. Focus composer, type via real key event, and submit via Enter while host is delayed.
    press(&mut rt, "message");
    assert!(
        rt.elements()
            .iter()
            .any(|e| e.focused && e.key.as_deref() == Some("message")),
        "composer input did not take focus"
    );
    rt.key(KeyEvent { key: Key::Text("First via Enter".into()), mods: Default::default() });
    rt.frame(0.);
    assert_eq!(rt.state.editor.text, "First via Enter");
    rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
    rt.frame(0.);

    // Immediate display AND immediate dispatch before the delayed host replies!
    assert_eq!(rt.state.editor.text, "");
    assert_eq!(rt.state.outbox.entries(&page).len(), 1);
    let id1 = rt.state.outbox.entries(&page)[0].id.clone();
    assert!(find(&rt, &format!("entry/{id1}")).is_some());
    if persona_thread.is_none() {
        assert_composer_bot_status(&rt, Some("Tot is working"));
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("1 worker running")));
    } else {
        assert!(find(&rt, "working-indicator").is_some(), "persona startup shows activity immediately");
    }
    let send = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("send-button")).unwrap();
    if let Some([mic_x, _, mic_w, _]) = find(&rt, "dictation-button") {
        assert!(mic_x + mic_w <= send.rect[0] + 0.5, "pending mic {mic_x} overlaps {:?}", send.rect);
    }
    assert_eq!(send.label.as_deref(), Some(if persona_thread.is_none() {
        "Sending message"
    } else {
        "Message pending"
    }));
    let first = seen_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let id_key = if persona_thread.is_some() { "messageId" } else { "id" };
    assert_eq!(first[id_key], id1);
    if let Some(thread) = persona_thread {
        assert_eq!(first["id"], "reviewer");
        assert_eq!(first["threadId"], thread);
    }
    assert_eq!(first["orderedDelivery"], true);
    assert!(first.get("afterMessageId").is_none());

    // Type straight into the cleared editor while the first receipt is held.
    rt.key(KeyEvent { key: Key::Text("Second via Click".into()), mods: Default::default() });
    rt.frame(0.);
    press(&mut rt, "send-button");
    assert_eq!(rt.state.editor.text, "");
    assert_eq!(rt.state.outbox.entries(&page).len(), 2);
    let id2 = rt.state.outbox.entries(&page)[1].id.clone();
    let r1 = find(&rt, &format!("entry/{id1}")).unwrap();
    let r2 = find(&rt, &format!("entry/{id2}")).unwrap();
    assert!(r1[1] < r2[1], "FIFO visual order broken: {r1:?} vs {r2:?}");

    let second = seen_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(second[id_key], id2);
    assert_eq!(second["text"], "Second via Click");
    assert_eq!(second["afterMessageId"], id1);
    settle(&mut rt);
    rt.key(KeyEvent { key: Key::Text("Next draft".into()), mods: Default::default() });
    rt.frame(0.);
    assert_eq!(rt.state.editor.text, "Next draft", "focus was {:?}", rt.elements().into_iter().find(|e| e.focused).and_then(|e| e.key));

    gate_tx.send(()).unwrap();
    let start = Instant::now();
    while rt.state.outbox.entries(&page)[0].is_sending() {
        assert!(start.elapsed() < Duration::from_secs(3));
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(5));
    }

    // Delayed/empty history arrives after M1 acked and while M2 is in flight: NO bubble lost!
    rt.state.messages = vec![];
    rt.state.reconcile();
    assert_eq!(rt.state.outbox.entries(&page).len(), 2);

    // Release second delayed response.
    gate_tx.send(()).unwrap();
    let start = Instant::now();
    while rt.state.outbox.is_sending(&page) {
        assert!(start.elapsed() < Duration::from_secs(3));
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(5));
    }

    if persona_thread.is_none() {
        settle(&mut rt);
        assert_composer_bot_status(&rt, Some("Tot is working"));
    }

    // Even after both are confirmed, empty history keeps both bubbles visible until history has them.
    rt.state.messages = vec![];
    rt.state.reconcile();
    assert_eq!(rt.state.outbox.entries(&page).len(), 2);

    // Once history includes both, bubbles yield cleanly with zero duplicates.
    rt.state.messages = serde_json::from_value(json!([
        {"role":"user","text":"First via Enter","id":id1},
        {"role":"user","text":"Second via Click","id":"native-item-id"},
        {"role":"assistant","text":"Checking.","id":"progress"}
    ]))
    .unwrap();
    rt.state.reconcile();
    assert!(rt.state.outbox.is_empty());
    settle(&mut rt);
    // Expire the optimistic cue before testing authoritative host receipts.
    if let Some(send) = rt.state.send_started.get_mut(&Page::Main) {
        send.optimistic_until = None;
    }
    assert!(!crate::activity::main_bot_is_working(&rt.state), "commentary does not prove native execution");
    let receipt = |id: &str, working: bool| HistoryPage {
        earlier_conversation: None,
        tracked_send: Some(serde_json::from_value(json!({ "id": id, "working": working })).unwrap()),
        messages: vec![], older: None,
    };
    rt.state.recent_loaded(receipt(&id1, false));
    assert!(rt.state.thread_starting(), "an older send cannot finish the current one");
    rt.state.recent_loaded(receipt(&id2, true));
    assert!(rt.state.thread_starting());
    if persona_thread.is_none() {
        for (receipt_id, phase, working, earlier_running, label) in [
            (id1.as_str(), "working", true, false, None),
            (id2.as_str(), "queued", true, true, Some("Queued on host")),
            (id2.as_str(), "unconfirmed", false, false, Some("Delivery unconfirmed")),
            (id2.as_str(), "starting", true, false, Some("Tot is working")),
            (id2.as_str(), "working", true, false, Some("Tot is working")),
        ] {
            rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
                state: if earlier_running { "running" } else { "idle" }.into(),
                executing: Some(earlier_running),
                active_work_id: earlier_running.then(|| id1.clone()),
                ..Default::default()
            }));
            rt.state.recent_loaded(HistoryPage {
                earlier_conversation: None,
                tracked_send: Some(serde_json::from_value(json!({
                    "id": receipt_id, "working": working, "phase": phase,
                })).unwrap()),
                messages: vec![],
                older: None,
            });
            rt.invalidate();
            settle(&mut rt);
            assert_composer_bot_status(&rt, label);
        }
    }
    rt.state.recent_loaded(receipt(&id2, false));
    assert!(!rt.state.thread_starting(), "the matching terminal receipt clears Working");
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_none());
    assert_composer_bot_status(&rt, None);
    server.join().unwrap();
}

#[track_caller]
fn assert_composer_bot_status(rt: &Runtime<State>, expected: Option<&str>) {
    let elements = rt.elements();
    assert!(elements.iter().all(|e| e.exiting || !matches!(
        e.text.as_deref(), Some("Sending" | "Sending…" | "Sending..." | "Sent" | "Received")
    )), "routine delivery status must not be visible");
    let card = elements.iter().find(|e| !e.exiting && e.key.as_deref() == Some("composer-bot-activity"));
    assert_eq!(card.and_then(|card| card.label.as_deref()), expected);
    if let Some(expected) = expected {
        let shown = if expected.ends_with(" is working") {
            elements.iter().any(|e| !e.exiting && e.key.as_deref() == Some("working-indicator"))
        } else {
            elements.iter().any(|e| !e.exiting && e.text.as_deref() == Some(expected))
        };
        assert!(shown, "{expected} is not shown");
    }
}

#[test]
fn long_activity_steps_leave_the_worker_control_in_place() {
    let mut rt = Runtime::new(main_activity_fixture(), view, (390., 760.), Env::new(true, 1.));
    settle(&mut rt);
    let control = find(&rt, "composer-activity").unwrap();
    for step in ["Daydreaming productively…", "Thinking about a particularly long project update", "Ready"] {
        rt.update(|s, _| s.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
            state: "running".into(), executing: Some(true), step: Some(step.into()), ..Default::default()
        })));
        settle(&mut rt);
        assert!(find(&rt, "working-indicator").is_some());
        assert_eq!(find(&rt, "composer-activity").unwrap(), control);
    }
}

#[test]
fn main_send_feedback_preserves_composer_and_worker_activity_geometry() {
    for width in [390., 1180.] {
        for has_workers in [false, true] {
            let mut s = state("http://127.0.0.1:1", false);
            s.catalog.activity_workers = Some(if has_workers {
                serde_json::from_value(json!([{
                    "threadId":"background-worker", "rootThreadId":"other-thread"
                }])).unwrap()
            } else {
                vec![]
            });
            let mut rt = Runtime::new(s, view, (width, 844.), Env::new(true, 1.));
            settle(&mut rt);
            let composer = find(&rt, "composer").unwrap();
            let card = find(&rt, "composer-activity");
            let transcript = find(&rt, "transcript-stage").unwrap();
            rt.update(|s, _| {
                s.editor = TextEdit::new("One prompt");
                assert!(s.send());
            });
            let page = Page::Main;
            let id = rt.state.outbox.entries(&page)[0].id.clone();
            let key = format!("entry/{id}");
            settle(&mut rt);
            let bubble = find(&rt, &key).unwrap();
            for acknowledged in [false, true] {
                if acknowledged {
                    rt.update(|s, _| {
                        s.outbox.apply_result(&page, &id, Ok(()), &s.host.clone(), None);
                        s.recent_loaded(HistoryPage {
                            earlier_conversation: None,
                            messages: vec![serde_json::from_value(json!({
                                "role": "user", "id": id, "text": "One prompt",
                            })).unwrap()],
                            older: None,
                            tracked_send: Some(serde_json::from_value(json!({
                                "id": id, "working": true, "phase": "received",
                            })).unwrap()),
                        });
                        s.reconcile();
                    });
                    settle(&mut rt);
                } else if has_workers {
                    press(&mut rt, "composer-activity");
                    assert!(rt.state.show_flight_inspector);
                    rt.update(|s, _| {
                        let mut refreshed = catalog();
                        refreshed.activity_workers = serde_json::from_value(json!([{
                            "threadId":"background-worker", "rootThreadId":"other-thread"
                        }])).unwrap();
                        refreshed.unfinished_work = serde_json::from_value(json!([{
                            "id":"held", "title":"Install Tot on iPhone", "status":"On hold",
                            "reason":"Waiting for you to resume it."
                        }])).unwrap();
                        assert!(s.refreshed(Ok(refreshed)));
                    });
                    settle(&mut rt);
                    press(&mut rt, "unfinished/held");
                    assert!(rt.state.show_flight_inspector && rt.state.page == Page::Main);
                    press(&mut rt, "close-flight-inspector");
                    settle(&mut rt);
                }
                assert_composer_bot_status(&rt, Some("Tot is working"));
                assert_eq!(find(&rt, "composer").unwrap(), composer);
                assert_eq!(find(&rt, "transcript-stage").unwrap(), transcript);
                assert_eq!(find(&rt, &key).unwrap(), bubble);
                if has_workers {
                    assert_eq!(find(&rt, "composer-activity"), card);
                }
            }
        }
    }
}

#[test]
fn sidebar_unread_uses_the_trailing_slot_when_no_pin_or_activity_is_shown() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(json!({"projectBots": [
        {"id":"idle","name":"Idle","threadId":"t-idle","latestReplyId":"r-idle"},
        {"id":"pinned","name":"Pinned","threadId":"t-pinned","latestReplyId":"r-pinned","pinned":true},
        {"id":"run","name":"Running","threadId":"t-run","latestReplyId":"r-run","working":true}
    ]})).unwrap();
    let mut rt = Runtime::new(s, view, (940., 700.), Env::new(true, 1.));
    settle(&mut rt);

    let center_x = |bounds: [f32; 4]| bounds[0] + bounds[2] / 2.;
    let unread = find(&rt, "sidebar-unread/idle").unwrap();
    let pin = find(&rt, "sidebar-pin/pinned").unwrap();
    assert!((center_x(unread) - center_x(pin)).abs() <= 0.5);
    for id in ["pinned", "run"] {
        let dot = find(&rt, &format!("sidebar-unread/{id}")).unwrap();
        let status = find(&rt, &format!("sidebar-status/{id}")).unwrap();
        assert!(dot[0] + dot[2] <= status[0], "unread dot overlaps status for {id}");
    }
}

#[test]
fn sidebar_spinners_align_and_pending_paused_stopped_never_show_working() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(json!({
        "projectBots": [
            {"id":"run","name":"Running Project","threadId":"t-run","working":true},
            {"id":"pend","name":"Pending Project","threadId":"t-pend","working":false,"queued":true,
                "workers":[{"threadId":"w-pend","title":"Queued work","status":"pending"}]},
            {"id":"pause","name":"Paused Project","threadId":"t-pause","working":false,
                "workers":[{"threadId":"w-pause","title":"Paused work","status":"running","paused":true}]},
            {"id":"stop","name":"Stopped Project","threadId":"t-stop","working":false,
                "workers":[{"threadId":"w-stop","title":"Stopped work","status":"stopped"}]},
            {"id":"idle","name":"Idle Project","threadId":"t-idle","working":false}
        ]
    }))
    .unwrap();
    s.page = Page::Project("run".into());

    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    settle(&mut rt);

    // Every sidebar row has a fixed-width aligned trailing status slot on the exact same x column.
    let slots: Vec<[f32; 4]> = ["run", "pend", "pause", "stop", "idle"]
        .into_iter()
        .map(|id| find(&rt, &format!("sidebar-status/{id}")).unwrap())
        .collect();
    for slot in &slots {
        assert!((slot[0] - slots[0][0]).abs() <= 0.5, "misaligned slot {slot:?} vs {:?}", slots[0]);
        assert!((slot[2] - 16.).abs() <= 0.5, "slot width drift {slot:?}");
    }

    // Pinned idle project puts its pin in the rightmost slot; while working, the spinner replaces it.
    rt.update(|s, _| {
        if let Some(p) = s.catalog.project_bots.iter_mut().find(|p| p.id == "idle") {
            p.pinned = true;
        }
        if let Some(p) = s.catalog.project_bots.iter_mut().find(|p| p.id == "run") {
            p.pinned = true;
        }
    });
    settle(&mut rt);
    let pin_rect = find(&rt, "sidebar-pin/idle").expect("idle pinned project shows pin");
    let status_rect = find(&rt, "sidebar-status/idle").expect("idle pinned project keeps rightmost slot");
    assert!((pin_rect[0] - status_rect[0]).abs() <= 0.5, "pin sits inside rightmost slot");
    assert!(find(&rt, "sidebar-pin/run").is_none(), "working spinner replaces pin while active");
    assert!(find(&rt, "sidebar-status/run").is_some(), "working spinner occupies rightmost slot");

    // Active running project thread shows the accessible working shimmer row.
    let indicator = rt
        .elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some("composer-bot-activity"))
        .expect("activity missing on active running thread");
    assert_eq!(indicator.role, "status");
    assert!(indicator.label.as_deref().unwrap_or("").ends_with("is working"));

    // Pending, paused, stopped, and idle threads NEVER show working-indicator.
    for page in [
        Page::Project("pend".into()),
        Page::Worker { project: "pend".into(), thread: "w-pend".into() },
        Page::Project("pause".into()),
        Page::Worker { project: "pause".into(), thread: "w-pause".into() },
        Page::Project("stop".into()),
        Page::Worker { project: "stop".into(), thread: "w-stop".into() },
        Page::Project("idle".into()),
    ] {
        rt.state.page = page.clone();
        rt.invalidate();
        settle(&mut rt);
        assert!(
            find(&rt, "working-indicator").is_none(),
            "{page:?} must never show working-indicator"
        );
    }

    // Main thread shows working-indicator only when coordinator session is actually running.
    rt.state.page = Page::Main;
    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "paused".into(),
        ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_none());

    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "running".into(),
        ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_some());
}

#[test]
fn embedded_iphone_opens_tot_chat_with_history_send_safe_areas_and_theme() {
    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let endpoint = format!("http://{}", socket.local_addr().unwrap());
    let server = thread::spawn(move || {
        for _ in 0..4 {
            let Ok((mut stream, _)) = socket.accept() else {
                break;
            };
            let mut first = String::new();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            if reader.read_line(&mut first).is_err() {
                break;
            }
            let mut content_length = 0usize;
            for line in std::io::Read::by_ref(&mut reader).lines() {
                let line = line.unwrap_or_default();
                if line.is_empty() {
                    break;
                }
                if let Some(val) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    content_length = val.trim().parse().unwrap_or(0);
                }
            }
            if content_length > 0 {
                let mut buf = vec![0u8; content_length];
                let _ = std::io::Read::read_exact(&mut reader, &mut buf);
            }
            let path = first.split_whitespace().nth(1).unwrap_or("");
            let body = match path {
                "/api/messages?limit=10&view=native" => json!({
                    "messages": [{"id":"m1","role":"assistant","text":"Hello from Tot"}],
                    "hasMore": false
                })
                .to_string(),
                "/api/messages" => json!({"ok": true}).to_string(),
                "/api/state?native=1&messages=1" => json!({
                    "preferences": {
                        "theme": "dark",
                        "lightPalette": "tot-bot",
                        "darkPalette": "t3-code",
                        "motion": true
                    }
                })
                .to_string(),
                "/api/profile/name" => json!({"name": "Owner"}).to_string(),
                _ => json!({}).to_string(),
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });

    let mut s = state(&endpoint, true);
    assert_eq!(s.page, Page::Main);
    assert!(!s.sidebar, "Embedded iPhone should open directly in Tot chat");
    assert!(s.target() == History::Main, "Embedded Page::Main must load main history");

    s.load();
    s.surfaces.startup_load();
    let mut rt = Runtime::new(s, view, (390., 844.), Env::default());
    rt.poll = Some(poll);
    rt.set_safe_area([59., 0., 34., 0.]);
    let deadline = Instant::now() + Duration::from_secs(3);
    while (rt.state.messages.is_empty()
        || rt.state.surfaces.appearance().host().palettes.dark != "t3-code")
        && Instant::now() < deadline
    {
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(10));
    }
    settle(&mut rt);

    assert_eq!(rt.state.messages.len(), 1);
    assert_eq!(rt.state.messages[0].text, "Hello from Tot");
    assert_eq!(rt.state.surfaces.appearance().host().palettes.dark, "t3-code");

    // Embedded Tot chat exposes Channels navigation, transcript and composer inside iPhone safe areas.
    let [_, channels_y, _, _] = find(&rt, "open-channels").expect("open-channels button");
    assert!(channels_y >= 59., "open-channels must sit below the top safe area (y={channels_y})");
    let [_, composer_y, _, composer_h] = find(&rt, "composer").expect("main chat composer");
    assert!(
        composer_y + composer_h <= 844. - 34.,
        "composer must stay above the bottom home-indicator safe area"
    );
    assert!(find(&rt, "message").is_some());
    assert!(find(&rt, "send-button").is_some());

    // Keyboard inset lifts the composer above the software keyboard.
    rt.set_keyboard_inset(310.);
    rt.invalidate();
    settle(&mut rt);
    let [_, kb_composer_y, _, kb_composer_h] = find(&rt, "composer").expect("composer with keyboard");
    assert!(
        kb_composer_y + kb_composer_h <= 844. - 310.,
        "composer must stay above the keyboard inset"
    );

    // Sending from embedded Page::Main enqueues immediately in the outbox.
    rt.state.editor = TextEdit::new("Hello from iPhone Rune");
    assert!(rt.state.send());
    assert_eq!(rt.state.outbox.entries(&Page::Main).len(), 1);

    // Opening Channels shows a clickable Tot chat ("main") row clear of the top-right native menu,
    // and tapping it or calling back() returns to Tot chat.
    press(&mut rt, "open-channels");
    settle(&mut rt);
    assert!(rt.state.sidebar);
    assert!(find(&rt, "brand").is_none());
    let [main_x, _, main_w, _] = find(&rt, "main").expect("clickable Tot chat row in embedded sidebar");
    assert!(
        main_x + main_w <= 390. - 56.,
        "Tot chat row should stay clear of the top-right native menu button"
    );
    assert!(rt.state.back());
    assert!(!rt.state.sidebar);
    rt.invalidate();
    settle(&mut rt);

    press(&mut rt, "open-channels");
    settle(&mut rt);
    press(&mut rt, "main");
    settle(&mut rt);
    assert!(!rt.state.sidebar);
    assert_eq!(rt.state.page, Page::Main);

    drop(rt);
    let _ = server.join();
}

/// The last message's bottom edge, clear of the transcript's own bottom edge by `margin`.
fn last_entry_clear(rt: &Runtime<State>, last: &str, margin: f32, when: &str) {
    let [_, ty, _, th] = find(rt, "transcript").unwrap();
    let [_, ey, _, eh] = find(rt, last).unwrap_or_else(|| panic!("{when}: no {last}"));
    assert!(
        ey + eh + margin <= ty + th + 0.5,
        "{when}: last message bottom {} is not clear of the transcript bottom {}",
        ey + eh,
        ty + th
    );
    for pinned in ["composer", "decision-drawer"] {
        if let Some([_, py, _, _]) = find(rt, pinned) {
            assert!(ty + th <= py + 0.5, "{when}: transcript runs under the {pinned}");
        }
    }
}

#[test]
fn incoming_reply_clears_the_composer_in_main_chat() {
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = (0..28).map(|i| reply(&format!("history-{i}"))).collect();
    let mut rt = Runtime::new(s, view, (1050., 540.), Env::new(true, 1.));
    settle(&mut rt);
    let mut latest = reply("latest");
    latest.text = "I’m Tot, your head developer and project lead.".into();
    rt.update(|s, _| s.messages.push(latest));
    settle(&mut rt);
    last_entry_clear(&rt, "entry/latest", 32., "new reply");
    assert!(!rt.state.away_from_latest);
    assert!(find(&rt, "entry/latest").unwrap()[1] >= find(&rt, "transcript").unwrap()[1]);
}

#[test]
fn last_message_rests_fully_above_composer_and_drawer_at_latest() {
    use crate::host::{CoordinatorPendingRequest, DecisionsSnapshot};
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = (0..40).map(|i| reply(&format!("m{i}"))).collect();
    let catalog = catalog();
    s.decisions.apply_snapshot(
        DecisionsSnapshot {
            pending_inputs: Ok(vec![]),
            coordinator: Ok(host::CoordinatorStatus {
                worker_permissions: vec![],
                prompt_suggestion: None,
                backend: Some("tot-t3".into()),
                session: Some(host::CoordinatorSession {
                    id: "sess-1".into(),
                    state: "waiting".into(),
                    environment_id: Some("env-local".into()),
                    thread_id: Some("coord-thr-1".into()),
                    active_run_id: Some("run-1".into()),
                    ..Default::default()
                }),
                pending: vec![CoordinatorPendingRequest {
                    allowed_decisions: None,
                    key: "perm-1".into(),
                    kind: "permission".into(),
                    status: "pending".into(),
                    live: true,
                    blocking: Some(true),
                    schema_hash: None,
                    session_id: Some("sess-1".into()),
                    summary: Some("Run the tests".into()),
                    questions: vec![],
                }],
            }),
        },
        &catalog,
    );
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    settle(&mut rt);
    assert!(find(&rt, "decision-drawer").is_some(), "{:?}", rt.state.decisions.items.iter().map(|i| &i.availability).collect::<Vec<_>>());
    // Real trailing space under the last message, so it sits clear of the bottom edge.
    last_entry_clear(&rt, "entry/m39", 12., "drawer expanded");

    rt.state.decisions.set_drawer_collapsed(true);
    rt.invalidate();
    settle(&mut rt);
    last_entry_clear(&rt, "entry/m39", 12., "drawer collapsed");

    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..10 {
        rt.wheel(x + w / 2., y + h / 2., 200.);
        rt.frame(1. / 60.);
    }
    settle(&mut rt);
    assert!(rt.state.away_from_latest);
    press(&mut rt, "jump-latest");
    for _ in 0..90 {
        rt.frame(1. / 60.);
    }
    last_entry_clear(&rt, "entry/m39", 12., "after jump to latest");

    rt.state.decisions.set_drawer_collapsed(false);
    rt.set_viewport((900., 620.), 1.);
    rt.invalidate();
    settle(&mut rt);
    last_entry_clear(&rt, "entry/m39", 12., "after resize with drawer expanded");
    rt.set_viewport((1280., 900.), 1.);
    rt.invalidate();
    settle(&mut rt);
    last_entry_clear(&rt, "entry/m39", 12., "after growing the window");
}

#[test]
fn geist_chat_code_uses_the_theme_palette() {
    for dark in [false, true] {
        let mut s = state("http://127.0.0.1:1", false);
        s.surfaces.appearance = appearance::AppearanceStore::default();
        s.history_loaded = true;
        s.catalog_loaded = true;
        s.messages = vec![serde_json::from_value(json!({
            "id":"answer","role":"assistant","createdBy":"agent",
            "text":"Use `formatCount` to show the number of open tasks.\n\n```ts\n// Hide completed tasks\nfunction formatCount(tasks: Task[]) {\n  const count = tasks.filter(task => !task.done).length;\n  return count === 1 ? \"1 task\" : count + \" tasks\";\n}\n```"
        })).unwrap()];
        let mut rt = Runtime::new(s, view, (1000., 640.), Env::new(dark, 1.));
        for font in APP_FONTS { rt.add_font(*font); }
        rt.set_font_families(APP_FAMILIES.0, APP_FAMILIES.1);
        settle(&mut rt);
        capture_surface(&mut rt, if dark { "dark" } else { "light" }, 1000, 640);
        let elements = rt.elements();
        let code = elements.iter().find(|el| el.text.as_deref().is_some_and(|t| t.contains("const count"))).unwrap();
        let family = code.text_style.as_ref().unwrap().family.as_deref().unwrap();
        assert_eq!(family, if dark { "Geist Mono HighlightDark" } else { "Geist Mono Highlight" });
    }
}

#[test]
fn thread_family_switch_restyles_cached_messages_and_composer_independently_of_chrome() {
    let mut s = state("http://127.0.0.1:1", false);
    s.surfaces.appearance = appearance::AppearanceStore::default();
    s.history_loaded = true;
    s.catalog_loaded = true;
    s.messages = vec![
        serde_json::from_value(json!({"id":"question","role":"user","createdBy":"user","text":"How do I start the app?"})).unwrap(),
        serde_json::from_value(json!({"id":"answer","role":"assistant","createdBy":"agent",
            "text":"## Getting started\n\nRun this from the project folder.\n\n```sh\nvp run dev\n```"})).unwrap(),
    ];
    let mut rt = Runtime::new(s, view, (1120., 720.), Env::new(true, 1.));
    for font in APP_FONTS { rt.add_font(*font); }
    for (ui, thread) in [("Inter", "OpenMono"), ("Inter", "Inter"), ("OpenMono", "Inter"), ("OpenMono", "OpenMono")] {
        rt.update(|s, _| {
            s.surfaces.appearance.set_inter(ui == "Inter").unwrap();
            s.surfaces.appearance.set_thread_inter(thread == "Inter").unwrap();
        });
        let (sans, mono) = desktop_families(ui == "Inter");
        rt.set_font_families(sans, mono);
        settle(&mut rt);
        let elements = rt.elements();
        for (sample, expected) in [
            ("Projects", ui), ("How do I start the app?", thread), ("Getting started", thread),
            ("Run this from the project folder.", thread), ("vp run dev", "Geist Mono HighlightDark"), ("message", thread),
        ] {
            let node = elements.iter().find(|el| !el.exiting &&
                (el.text.as_deref().map(str::trim) == Some(sample) || el.key.as_deref() == Some(sample)))
                .unwrap_or_else(|| panic!("missing {sample}"));
            assert_eq!(node.text_style.as_ref().and_then(|style| style.family.as_deref()), Some(expected),
                "{sample} with {ui} interface and {thread} messages");
        }
    }
}

#[test]
fn writable_chat_aligns_agent_messages_and_identity_separately_from_own_sends() {
    for page in [Page::Project("project".into()), Page::Main, Page::Persona { id: "editor".into(), thread: None }] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = page.clone();
        let worker = "Checked the assigned workspace and will send the handoff when the panel is ready.";
        let rows = [
            json!({"id":"own","role":"user","createdBy":"user","text":"Move the spinner to the top right."}),
            json!({"id":"reply","role":"assistant","createdBy":"agent","text":"I’ll move it."}),
            json!({"id":"status","role":"user","createdBy":"agent","text":worker,
                "senderIdentity":{"kind":"worker","name":"Panel layout worker"}}),
            json!({"id":"followup","role":"assistant","createdBy":"agent","text":"The panel is ready for review."}),
            json!({"id":"unknown","role":"user","createdBy":"agent","text":"A second check is in progress."}),
            json!({"id":"legacy","role":"user","senderLabel":"Earlier sender","text":"An older handoff."}),
        ];
        s.messages = rows.into_iter().map(|mut row| {
            if page == Page::Main {
                return serde_json::from_value(row).unwrap();
            }
            row["type"] = if row["role"] == "assistant" { "assistant_message" } else { "user_message" }.into();
            row["itemId"] = row["id"].take();
            serde_json::from_value::<transcript::ThreadItem>(row).unwrap().present(matches!(page, Page::Project(_))).unwrap()
        }).collect();
        let mut rt = Runtime::new(s, view, (1265., 745.), Env::new(true, 1.));
        for font in APP_FONTS { rt.add_font(*font); }
        rt.set_font_families("Inter", "OpenMono");
        settle(&mut rt);
        if let Some(dir) = std::env::var_os("TOT_SENDER_FIXTURE_CAPTURES") {
            let gpu = rune::Gpu::headless();
            let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, 1265, 745);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            let path = std::path::PathBuf::from(dir).join(format!("alignment-{page:?}.png"));
            rune::render::write_png(&path, 1265, 745, &target.read(&gpu.device)).unwrap();
        }
        let elements = rt.elements();
        let text_rect = |text| elements.iter().find(|el| !el.exiting && el.text.as_deref() == Some(text)).unwrap().rect;
        let [left, _, width, _] = find(&rt, "entry/status").unwrap();
        assert!((text_rect("I’ll move it.")[0] - left).abs() <= 1., "{page:?} reply should be leading");
        assert!((text_rect("The panel is ready for review.")[0] - left).abs() <= 1., "{page:?} follow-up should be leading");
        for id in ["own", "reply", "followup"] {
            assert!(find(&rt, &format!("entry/{id}/agent-inset")).is_none());
        }
        assert!(text_rect("Move the spinner to the top right.")[0] > left + width / 2., "{page:?} own message should be trailing");
        for (id, name, body) in [
            ("status", "Panel layout worker", worker),
            ("unknown", "Unknown agent", "A second check is in progress."),
            ("legacy", "Earlier sender", "An older handoff."),
        ] {
            let key = format!("entry/{id}/sender-heading");
            let heading = elements.iter().find(|el| el.key.as_deref() == Some(&key)).unwrap();
            assert_eq!(heading.label.as_deref(), Some(format!("Message from {name}").as_str()));
            if matches!(page, Page::Project(_)) {
                let [x, _, w, _] = heading.rect;
                assert!((x + w / 2. - (left + width / 2.)).abs() <= 1., "{id} sender should be centered");
                let [x, _, w, _] = text_rect(body);
                assert!((x + w + 14. - left - width).abs() <= 1., "{id} should align with my prompts");
                assert!(find(&rt, &format!("entry/{id}/agent-inset")).is_none());
                continue;
            }
            if matches!(page, Page::Persona { .. }) {
                assert!((heading.rect[0] + heading.rect[2] - left - width).abs() <= 1.);
                let [x, _, w, _] = text_rect(body);
                assert!((x + w + 14. - left - width).abs() <= 1.);
                continue;
            }
            assert!((heading.rect[0] - left).abs() <= 1., "{page:?} {id} sender should be leading, got {} instead of {left}", heading.rect[0]);
            let key = format!("entry/{id}/agent-inset");
            let inset = elements.iter().find(|el| el.key.as_deref() == Some(&key)).expect("agent body has an inset");
            assert!((inset.rect[0] - left).abs() <= 1. && inset.rect[2] < width, "{page:?} {id} inset should be leading");
            assert!(text_rect(body)[0] > left, "{page:?} {id} body should be padded inside the inset");
        }
        assert!(find(&rt, "entry/own/sender-heading").is_none());
    }
}

#[test]
fn routine_send_keeps_one_stable_bubble_through_ack_and_history() {
    for width in [390., 1180.] {
        for page in [Page::Project("project".into()), Page::Main, Page::Persona { id: "editor".into(), thread: Some("persona-thread".into()) }] {
            let mut s = state("http://127.0.0.1:1", false);
            s.page = page.clone();
            let prior = || reply("previous");
            s.recent_loaded(HistoryPage { earlier_conversation: None, messages: vec![prior()], tracked_send: None, older: None });
            let body = (1..=10).map(|n| format!("Check item {n} in the conversation.")).collect::<Vec<_>>().join("\n");
            let attachment = json!({"id":"file", "name":"plan.txt", "type":"file", "sizeBytes":42});
            s.attachments.restore(page.clone(), vec![serde_json::from_value(attachment.clone()).unwrap()]);
            s.editor = TextEdit::new(&body);
            assert!(s.send());
            let id = s.outbox.entries(&page)[0].id.clone();
            let mut rt = Runtime::new(s, view, (width, 844.), Env::new(true, 1.));
            settle(&mut rt);
            let key = format!("entry/{id}");
            let snapshot = |rt: &Runtime<State>| {
                let elements = rt.elements();
                if !matches!(page, Page::Project(_)) {
                    assert!(elements.iter().all(|e| e.exiting || !matches!(
                        e.text.as_deref(), Some("Sending" | "Sending…" | "Sending..." | "Sent" | "Received")
                    )), "routine delivery label in {page:?} at {width}");
                }
                assert_eq!(elements.iter().filter(|e| e.text.as_deref() == Some(&body)).count(), 1);
                assert!(elements.iter().any(|e| e.label.as_deref() == Some("Show full message")));
                let mut previews = elements.iter().filter(|e| !e.exiting && e.label.as_deref() == Some("Preview plan.txt"));
                let attachment = previews.next().expect("sent document preview");
                assert!(previews.next().is_none(), "one document preview per message");
                let [x, y, w, h] = find(rt, &key).expect("stable message key");
                let h = if matches!(page, Page::Project(_)) {
                    attachment.rect[1] + attachment.rect[3] - y
                } else { h };
                let [_, prev_y, _, prev_h] = find(rt, "entry/previous").unwrap();
                [x, y - prev_y - prev_h, w, h]
            };
            let optimistic = snapshot(&rt);
            rt.update(|s, _| {
                s.outbox.apply_result(&page, &id, Ok(()), &s.host.clone(), None);
                s.reconcile();
            });
            settle(&mut rt);
            assert_eq!(snapshot(&rt), optimistic, "acknowledgment must not change the row");
            rt.update(|s, _| {
                s.recent_loaded(HistoryPage { earlier_conversation: None, messages: vec![prior()], tracked_send: None, older: None });
                s.reconcile();
            });
            settle(&mut rt);
            assert_eq!(snapshot(&rt), optimistic, "history without the echo must keep the message");
            let echo = || if page == Page::Main {
                serde_json::from_value(json!({"role":"user", "id":id, "text":body, "photos":[attachment]})).unwrap()
            } else {
                serde_json::from_value::<transcript::ThreadItem>(json!({
                    "type":"user_message", "itemId":"host-item", "clientRequestId":id, "text":body, "photos":[attachment],
                })).unwrap().present(page == Page::Project("project".into())).unwrap()
            };
            for _ in 0..2 {
                rt.update(|s, _| {
                    s.recent_loaded(HistoryPage { earlier_conversation: None, messages: vec![prior(), echo()], tracked_send: None, older: None });
                    s.reconcile();
                });
                settle(&mut rt);
                assert_eq!(snapshot(&rt), optimistic, "history must keep the original row footprint");
            }
            assert!(rt.state.outbox.entries(&page).is_empty());
        }
    }
}

#[test]
fn waiting_and_unconfirmed_sends_keep_their_recovery_controls() {
    for (page, width) in [(Page::Main, 1180.), (Page::Project("project".into()), 390.)] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = page.clone();
        s.editor = TextEdit::new("First message");
        assert!(s.send());
        s.editor = TextEdit::new("Second message");
        assert!(s.send());
        let first = s.outbox.entries(&page)[0].id.clone();
        let mut rt = Runtime::new(s, view, (width, 844.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(rt.elements().iter().any(|e| e.label.as_deref() == Some("Waiting to send") || e.text.as_deref() == Some("Waiting to send")));
        assert_composer_bot_status(&rt, None);
        rt.update(|s, _| { s.outbox.apply_result(&page, &first, Err("Connection interrupted".into()), &s.host.clone(), None); });
        settle(&mut rt);
        let elements = rt.elements();
        assert!(elements.iter().any(|e| e.label.as_deref() == Some("Delivery unconfirmed. Connection interrupted")));
        for (key, label) in [("retry-send", "Retry"), ("edit-failed", "Edit")] {
            assert!(elements.iter().any(|e| e.key.as_deref() == Some(key) && e.label.as_deref() == Some(label)));
        }
        press(&mut rt, "retry-send");
        assert_eq!(rt.state.outbox.entries(&page)[0].id, first);
        assert!(rt.state.outbox.entries(&page)[0].is_queued());
    }
}

#[test]
fn a_follow_up_while_tot_replies_steers_instead_of_waiting() {
    let mut s = state("http://127.0.0.1:1", false);
    s.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        id: "main".into(), epoch: Some("epoch".into()), state: "running".into(),
        thread_id: Some("main-thread".into()), active_run_id: Some("main-run".into()),
        ..Default::default()
    }));
    s.editor = TextEdit::new("Also update the docs");
    assert!(s.send());
    assert!(s.outbox.entries(&Page::Main).iter().all(|e| !e.is_held()), "a follow-up is sent to steer the reply");
}

#[test]
fn main_history_marks_a_saved_unconfirmed_send_after_restart() {
    let mut s = state("http://127.0.0.1:1", false);
    let history = |delivery| HistoryPage {
        messages: vec![serde_json::from_value(json!({
            "id": "saved", "role": "user", "text": "Keep this message.", "delivery": delivery,
        })).unwrap()],
        earlier_conversation: None,
        tracked_send: None,
        older: None,
    };
    s.recent_loaded(history(json!({ "phase": "unconfirmed" })));
    let mut rt = Runtime::new(s, view, (390., 844.), Env::new(true, 1.));
    settle(&mut rt);
    assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("Delivery unconfirmed")));
    rt.update(|s, _| { s.recent_loaded(history(Value::Null)); });
    settle(&mut rt);
    assert!(rt.elements().iter().any(|el| !el.exiting && el.text.as_deref() == Some("Keep this message.")));
    assert!(!rt.elements().iter().any(|el| !el.exiting && el.text.as_deref() == Some("Delivery unconfirmed")));
}

#[test]
fn project_history_echo_and_late_reply_keep_their_rows_on_reconnect() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let read = |status: Option<&str>| {
        let item: crate::transcript::ThreadItem = serde_json::from_value(json!({
            "type": "user_message", "itemId": "project-input", "messageId": "message",
            "text": "Also check Linux.", "createdBy": "user", "queueStatus": status,
        })).unwrap();
        item.present(true).unwrap()
    };
    s.messages = vec![read(Some("queued"))];
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    settle(&mut rt);
    assert!(rt.elements().iter().any(|el| el.label.as_deref() == Some("Queued")));
    let reply = || serde_json::from_value(json!({
        "role": "assistant", "id": "late-reply", "text": "The earlier check is complete.",
    })).unwrap();
    rt.update(|s, _| {
        s.recent_loaded(HistoryPage {
            earlier_conversation: None,
            messages: vec![read(Some("held")), reply()], tracked_send: None, older: None,
        });
    });
    settle(&mut rt);
    assert!(rt.elements().iter().any(|el| !el.exiting && el.label.as_deref() == Some("Held")));
    assert!(!rt.elements().iter().any(|el| !el.exiting && el.label.as_deref() == Some("Queued")));
    assert!(find(&rt, "entry/message").unwrap()[1] < find(&rt, "entry/late-reply").unwrap()[1]);

    rt.update(|s, _| {
        s.recent_loaded(HistoryPage { earlier_conversation: None, messages: vec![read(None), reply()], tracked_send: None, older: None });
    });
    settle(&mut rt);
    assert!(!rt.elements().iter().any(|el| el.text.as_deref() == Some("Held")));
    assert_eq!(rt.state.messages.len(), 2);
}

#[test]
fn worker_handoffs_sit_outgoing_with_their_sender_and_replies_stay_leading() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.messages = serde_json::from_value(json!([
        {"role":"agent","id":"h1","senderThreadId":"bot-thread","text":"Please check the panel."},
        {"role":"user","id":"h2","text":"Unattributed handoff"},
        {"role":"assistant","id":"r1","text":"Checked it."}
    ]))
    .unwrap();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    settle(&mut rt);
    let [ex, _, ew, _] = find(&rt, "entry/h1").unwrap();
    let [sx, _, sw, _] = find(&rt, "entry/h1/sender-heading").expect("sender header kept");
    assert!(sx + sw >= ex + ew - 1. && sx > ex + ew / 2., "sender label is not trailing");
    let sender = rt.elements().into_iter().find(|e| e.key.as_deref() == Some("entry/h1/sender")).unwrap();
    assert_eq!(sender.text.as_deref(), Some("Field Notes"));
    // The reply from this worker stays at the leading edge of the column.
    let [rx, ..] = find(&rt, "entry/r1").unwrap();
    let reply_text = rt
        .elements()
        .into_iter()
        .filter(|e| e.text.as_deref().is_some_and(|t| t.contains("Checked it.")))
        .map(|e| e.rect)
        .next()
        .expect("reply text");
    assert!((reply_text[0] - rx).abs() <= 1.);
    let handoff_text = rt
        .elements()
        .into_iter()
        .filter(|e| e.text.as_deref() == Some("Please check the panel."))
        .map(|e| e.rect)
        .next()
        .expect("handoff text");
    assert!(handoff_text[0] > ex + ew / 2., "handoff bubble is not trailing");
}

#[test]
fn only_a_confirmed_run_shows_working_after_message_acceptance() {
    let mut s = state("http://127.0.0.1:1", false);
    s.can_operate = true;
    s.editor = TextEdit::new("Start the review");
    assert!(s.send());
    let id = s.outbox.entries(&Page::Main)[0].id.clone();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.frame(0.);
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("send-button") && e.label.as_deref() == Some("Stop this turn")));
    assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("Sending…")));
    rt.state.outbox.clear_in_flight(&Page::Main);
    rt.state.outbox.apply_result(&Page::Main, &id, Ok(()), &rt.state.host.clone(), None);
    rt.invalidate();
    settle(&mut rt);
    assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("Sent")));
    // Accepted: Tot is on it right away, as a messaging app shows the other side typing.
    assert!(find(&rt, "working-indicator").is_some());
    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "running".into(),
        ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_some());
}

/// Accepts a Main message and ages its send past the old 15 s window, as a host still
/// starting up after an update leaves it waiting.
fn slow_main_start() -> Runtime<State> {
    let mut s = state("http://127.0.0.1:1", false);
    s.can_operate = true;
    s.history_loaded = true;
    s.editor = TextEdit::new("hi");
    assert!(s.send());
    let id = s.outbox.entries(&Page::Main)[0].id.clone();
    s.outbox.clear_in_flight(&Page::Main);
    s.outbox.apply_result(&Page::Main, &id, Ok(()), &s.host.clone(), None);
    let send = s.send_started.get_mut(&Page::Main).unwrap();
    send.at = Instant::now() - Duration::from_secs(25);
    send.optimistic_until = None;
    s.messages = serde_json::from_value(json!([
        {"id":"earlier","role":"assistant","text":"Earlier reply"},
        {"id": id,"role":"user","text":"hi"},
    ])).unwrap();
    s.outbox.reconcile(&Page::Main, s.messages.iter());
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.frame(0.);
    rt
}

#[test]
fn a_slow_start_keeps_the_working_line_until_the_reply_arrives() {
    let mut rt = slow_main_start();
    assert!(rt.state.outbox.entries(&Page::Main).is_empty(), "history holds the message");
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_some(), "still on it 25 s after sending");
    rt.state.messages.push(serde_json::from_value(json!({"id":"reply","role":"assistant","text":"Hi!"})).unwrap());
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_none(), "the reply ends the wait");
}

#[test]
fn a_slow_start_ends_when_the_host_moves_past_the_message() {
    let mut rt = slow_main_start();
    rt.poll = Some(poll);
    let id = rt.state.send_started[&Page::Main].id.clone();
    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "sending".into(), active_work_id: Some(id), ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_some());
    // Handled without a reply (or folded into other work): the host is idle again.
    rt.state.activity.set_coordinator_session_for_test(Some(host::CoordinatorSession {
        state: "idle".into(), ..Default::default()
    }));
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_none());
}

#[test]
fn a_slow_start_gives_up_after_two_minutes() {
    let mut rt = slow_main_start();
    rt.state.send_started.get_mut(&Page::Main).unwrap().at = Instant::now() - Duration::from_secs(121);
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "working-indicator").is_none());
}

/// A local stand-in for the host's attachment routes: it keeps every uploaded byte, every send
/// and every discard, and lists accepted Tot chat messages with their files as history does.
#[derive(Default)]
struct AttachmentHost {
    uploads: Vec<(String, String, String, Vec<u8>)>,
    sends: Vec<(String, Value)>,
    discards: Vec<String>,
    fail_sends: usize,
    fail_uploads: usize,
    history: Vec<Value>,
    earlier_pages: std::collections::VecDeque<Value>,
    worker_history: Vec<Value>,
    project_history_reads: usize,
    attachment_reads: Vec<String>,
    hold_upload: Option<std::sync::mpsc::Receiver<()>>,
    hold_native_media: Option<(&'static str, std::sync::mpsc::Receiver<()>)>,
    native_media_delay: Duration,
    catalog: Option<Value>,
    catalog_reads: Vec<(String, Option<String>)>,
    interrupted_history: usize,
    stall_history: Option<std::sync::mpsc::Receiver<()>>,
    hold_project_send: Option<std::sync::mpsc::Receiver<()>>,
    reply_after_project_send_hold: bool,
    project_tracked_send: Option<Value>,
    history_access_denied: bool,
    chat_events: Option<std::sync::mpsc::Receiver<&'static str>>,
    scoped_events: Option<std::sync::mpsc::Receiver<&'static str>>,
    reply_delay: Duration,
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            out.push(u8::from_str_radix(&value[i + 1..i + 3], 16).unwrap());
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap()
}

fn serve_attachment_host(host: std::sync::Arc<std::sync::Mutex<AttachmentHost>>) -> String {
    use std::io::Read;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut conn) = conn else { continue };
            let host = host.clone();
            thread::spawn(move || {
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    return;
                }
                let mut headers = HashMap::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_owned());
                    }
                }
                let len: usize = headers.get("content-length").map_or(0, |v| v.parse().unwrap());
                let mut body = vec![0; len];
                reader.read_exact(&mut body).unwrap();
                let path = first.split_whitespace().nth(1).unwrap_or("").to_owned();
                let mut h = host.lock().unwrap();
                let scoped = path.starts_with("/api/agent?threadId=bot-thread&updates=1")
                    || path.starts_with("/api/agent?threadId=child&updates=1");
                let feed = path.split_once("&viewThreadId=").map_or(path.as_str(), |(feed, _)| feed);
                if matches!(feed, "/api/events?chatUpdates=1" | "/api/events?chatUpdates=1&live=1&delta=1") || scoped {
                    let events = if scoped { h.scoped_events.take() } else { h.chat_events.take() };
                    drop(h);
                    if let Some(events) = events {
                        let _ = write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n");
                        for event in events {
                            let sent = if event.starts_with("event: ") {
                                write!(conn, "{event}\n\n")
                            } else { write!(conn, "data: {event}\n\n") };
                            if sent.is_err() { break; }
                        }
                    }
                    return;
                }
                if path.starts_with("/api/photo?id=") || path.contains("&attachmentId=") {
                    h.attachment_reads.push(path.clone());
                    let raw_id = path.rsplit('=').next().unwrap_or("");
                    let id = match raw_id {
                        "bot-thread-67c77424-cf37-4d9c-9f1c-ae029263ce55-png" => "photo-1",
                        "bot-thread-111f1f21-bfae-4c2d-ab9d-be46348dae03-png" => "photo-2",
                        _ => raw_id.trim_start_matches("native-"),
                    };
                    let encoded = h.uploads.iter().find(|u| u.0 == id)
                        .map(|u| (u.2.clone(), u.3.clone()));
                    let wait = if path.contains("&attachmentId=") && h.hold_native_media.as_ref()
                        .is_some_and(|(held, _)| *held == raw_id) {
                        h.hold_native_media.take().map(|(_, wait)| wait)
                    } else { None };
                    let delay = if path.contains("&attachmentId=") { h.native_media_delay } else { Duration::ZERO };
                    drop(h);
                    if let Some(wait) = wait { let _ = wait.recv_timeout(Duration::from_secs(3)); }
                    if !delay.is_zero() { thread::sleep(delay); }
                    if let Some((mime, bytes)) = encoded {
                        let _ = write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len());
                        let _ = conn.write_all(&bytes);
                    } else {
                        let _ = write!(conn, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    }
                    return;
                }
                if path.starts_with("/api/agent?threadId=bot-thread&") {
                    h.project_history_reads += 1;
                }
                if path.starts_with("/api/agent?") && let Some(wait) = h.stall_history.take() {
                    drop(h);
                    let _ = wait.recv_timeout(Duration::from_secs(5));
                    return;
                }
                let hold = (path == "/api/project-chat/message")
                    .then(|| h.hold_project_send.take()).flatten();
                let hold_upload = (path == "/api/photos").then(|| h.hold_upload.take()).flatten();
                let reply_after_hold = h.reply_after_project_send_hold;
                let (status, reply) = match path.split('?').next().unwrap() {
                    "/api/photos" => {
                        let id = format!("photo-{}", h.uploads.len() + 1);
                        let name = percent_decode(&headers["x-tot-file-name"]);
                        let mime = headers["content-type"].clone();
                        let kind = if mime.starts_with("image/") { "image" } else { "file" };
                        let reply = json!({"id":id,"type":kind,"name":name,"mimeType":mime,
                            "sizeBytes":body.len(),"url":format!("/api/photo?id={id}")});
                        h.uploads.push((id, name, mime, body));
                        if h.fail_uploads > 0 {
                            h.fail_uploads -= 1;
                            ("503 Unavailable", json!({"error":"Upload interrupted."}))
                        } else {
                            ("201 Created", reply)
                        }
                    }
                    "/api/photo/discard" => {
                        let input: Value = serde_json::from_slice(&body).unwrap();
                        h.discards.push(input["id"].as_str().unwrap().to_owned());
                        ("200 OK", json!({"ok":true}))
                    }
                    "/api/workbench/client" => ("200 OK", json!({"clientToken":"fixture-window"})),
                    route @ ("/api/message" | "/api/project-chat/photo-message" | "/api/project-chat/message" | "/api/agent/native-control") => {
                        let input: Value = serde_json::from_slice(&body).unwrap();
                        if route == "/api/agent/native-control" && input["action"] != "follow-up" {
                            let _ = write!(conn, "HTTP/1.1 404 Unknown\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                            return;
                        }
                        h.sends.push((route.to_owned(), input.clone()));
                        if h.fail_sends > 0 {
                            h.fail_sends -= 1;
                            ("503 Unavailable", json!({"error":"The host is restarting."}))
                        } else {
                            if route == "/api/message"
                                && !h.history.iter().any(|m| m["id"] == input["id"])
                            {
                                let files: Vec<Value> = input["photos"].as_array().into_iter().flatten().map(|id| {
                                    let (_, name, mime, bytes) = h.uploads.iter().find(|u| Value::from(u.0.clone()) == *id).unwrap();
                                    json!({"id":id,"name":name,"mimeType":mime,"sizeBytes":bytes.len()})
                                }).collect();
                                h.history.push(json!({"role":"user","id":input["id"],"text":input["text"],"photos":files}));
                            }
                            if route == "/api/agent/native-control" {
                                let message_id = format!("worker-message/{}", input["clientRequestId"].as_str().unwrap());
                                let item_id = format!("worker-item/{}", input["clientRequestId"].as_str().unwrap());
                                let photos: Vec<_> = input["photos"].as_array().into_iter().flatten().map(|id| {
                                    let (_, name, mime, bytes) = h.uploads.iter().find(|u| u.0 == id.as_str().unwrap()).unwrap();
                                    json!({"id":format!("native-{}", id.as_str().unwrap()),"name":name,"mimeType":mime,
                                        "sizeBytes":bytes.len(),"threadId":input["threadId"],"itemId":item_id})
                                }).collect();
                                h.worker_history.push(json!({"type":"user_message", "itemId":item_id,
                                    "messageId":message_id,"clientRequestId":input["clientRequestId"],"text":input["message"],"photos":photos}));
                                ("200 OK", json!({"threadId":input["threadId"],"runId":input["runId"],"messageId":message_id,"delivery":"steered"}))
                            } else {
                                ("202 Accepted", json!({"ok":true,"delivered":true}))
                            }
                        }
                    }
                    "/api/messages" if path.contains("before=") && !h.earlier_pages.is_empty() =>
                        ("200 OK", h.earlier_pages.pop_front().unwrap()),
                    "/api/messages" => ("200 OK", json!({"messages":h.history})),
                    "/api/act-as" | "/api/act-as?settledProject=project" if h.catalog.is_some() => {
                        let held = headers.get("x-tot-worker-revision").cloned();
                        let mut catalog = h.catalog.clone().unwrap();
                        if held.is_some() && catalog["workerHistoryRevision"].as_str() == held.as_deref() {
                            for bot in catalog["projectBots"].as_array_mut().unwrap() {
                                bot.as_object_mut().unwrap().remove("settledWorkers");
                            }
                        }
                        h.catalog_reads.push((path.clone(), held));
                        ("200 OK", catalog)
                    }
                    "/api/agent" if h.history_access_denied => ("403 Forbidden", json!({"error":"Access was revoked."})),
                    "/api/agent" if h.interrupted_history > 0 => {
                        h.interrupted_history -= 1;
                        ("503 Unavailable", json!({
                            "code":"conversation-backend-unavailable",
                            "error":"Tot’s conversation backend is temporarily unavailable."
                        }))
                    }
                    "/api/agent" if path.contains("threadId=child") || path.contains("threadId=bot-thread") => {
                        let mut result = json!({"items":h.worker_history});
                        if let Some(receipt) = &h.project_tracked_send
                            && receipt["id"].as_str().is_some_and(|id| path.contains(&format!("trackMessageId={id}"))) {
                            result["trackedSend"] = receipt.clone();
                        }
                        ("200 OK", result)
                    }
                    _ => ("503 Unavailable", json!({"error":"Not in this fixture."})),
                };
                let reply_delay = h.reply_delay;
                drop(h);
                if let Some(wait) = hold_upload { let _ = wait.recv_timeout(Duration::from_secs(6)); }
                if let Some(wait) = hold {
                    let _ = wait.recv_timeout(Duration::from_secs(5));
                    if !reply_after_hold { return; }
                }
                if !reply_delay.is_zero() { thread::sleep(reply_delay); }
                let reply = reply.to_string();
                let _ = write!(
                    conn,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                );
            });
        }
    });
    endpoint
}

pub(crate) fn pump(rt: &mut Runtime<State>, what: &str, done: impl Fn(&State) -> bool) {
    let start = Instant::now();
    while !done(&rt.state) {
        assert!(start.elapsed() < Duration::from_secs(5), "timed out waiting for {what}");
        rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
        rt.frame(1. / 60.);
        thread::sleep(Duration::from_millis(5));
    }
    rt.invalidate();
    rt.frame(0.);
}

#[test]
fn remote_chat_event_loads_open_history_without_waiting_for_catalog_or_poll() {
    use std::sync::{Arc, Mutex, mpsc};
    for (page, event) in [
        (Page::Main, "main"),
        (Page::Project("project".into()), "threads"),
        (Page::Project("project".into()), "projects"),
    ] {
        let (send, receive) = mpsc::channel();
        let fixture = Arc::new(Mutex::new(AttachmentHost {
            chat_events: Some(receive),
            ..Default::default()
        }));
        let endpoint = serve_attachment_host(fixture.clone());
        let mut s = state(&endpoint, false);
        s.page = page;
        s.catalog.ordered_chat_delivery = true;
        s.next_read = f64::MAX;
        s.history_loaded = true;
        if s.page == Page::Main { s.next_chat_update = f64::MAX; }
        let (release, blocked) = mpsc::channel::<()>();
        s.refresh.request(move || {
            let _ = blocked.recv();
            Ok(catalog())
        }, None);
        s.chat_updates = host::chat_updates::ChatUpdates::start(s.host.clone(), Arc::new(|| {}), true);
        let mut rt = Runtime::new(s, view, (1120., 740.), Env::new(true, 1.));
        rt.poll = Some(poll);
        rt.frame(0.);
        assert!(rt.state.messages.is_empty());
        {
            let mut publisher = fixture.lock().unwrap();
            publisher.history.push(json!({"id":"remote","role":"user","text":"Sent from the Mac"}));
            publisher.worker_history.push(json!({
                "type":"user_message","itemId":"remote","messageId":"remote","text":"Sent from the Mac"
            }));
        }
        send.send(event).unwrap();
        pump(&mut rt, event, |s| s.messages.iter().any(|message| message.text == "Sent from the Mac"));
        assert!(rt.state.refresh.is_pending(), "the blocked catalog is independent of history");
        drop(release);
    }
}

#[test]
fn scoped_chat_events_reconcile_project_rows_once_before_the_poll() {
    use std::sync::{Arc, Mutex, mpsc};
    let (send, receive) = mpsc::channel();
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        scoped_events: Some(receive),
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.catalog.ordered_chat_delivery = true;
    s.next_read = f64::MAX;
    s.history_loaded = true;
    s.wake = Some(Arc::new(|| {}));
    let mut rt = Runtime::new(s, view, (1120., 740.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    assert!(rt.state.messages.is_empty(), "a local send without a host row isn't peer history");
    fixture.lock().unwrap().worker_history.extend([
        json!({"type":"user_message","itemId":"sent","messageId":"sent","text":"Accepted"}),
        json!({"type":"assistant_message","itemId":"reply","messageId":"reply","text":"Reply"}),
    ]);
    let started = std::time::Instant::now();
    send.send("threads").unwrap();
    send.send("threads").unwrap();
    pump(&mut rt, "exact project notification", |s| s.messages.len() == 2);
    assert_eq!(rt.state.messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["Accepted", "Reply"]);
    eprintln!("scoped Rune fixture commit to rendered history: {:.1} ms", started.elapsed().as_secs_f64() * 1000.0);
}

#[test]
fn scoped_chat_events_apply_content_without_a_history_get() {
    use std::sync::{Arc, Mutex, mpsc};
    let (send, receive) = mpsc::channel();
    let endpoint = serve_attachment_host(Arc::new(Mutex::new(AttachmentHost {
        scoped_events: Some(receive),
        ..Default::default()
    })));
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.catalog.ordered_chat_delivery = true;
    s.next_read = f64::MAX;
    s.history_loaded = true;
    s.wake = Some(Arc::new(|| {}));
    let mut rt = Runtime::new(s, view, (1120., 740.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    send.send(concat!("event: thread-history\ndata: ",
        r#"{"items":[{"type":"assistant_message","itemId":"live","messageId":"live","text":"Only on the authorized stream"}]}"#)).unwrap();
    pump(&mut rt, "streamed content", |s| s.messages.len() == 1);
    assert_eq!(rt.state.messages[0].text, "Only on the authorized stream");
    assert!(!rt.state.history_pending());
}

#[test]
fn native_chat_presents_partial_replies_before_the_final_frame() {
    use std::sync::{Arc, Mutex, mpsc};
    let latency = std::env::var("TOT_NATIVE_FIXTURE_REPLY_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    let offscreen_dir = std::env::var_os("TOT_NATIVE_FIXTURE_PAINT_DIR").map(std::path::PathBuf::from);
    for project in [false, true] {
        let (send, events) = mpsc::channel();
        let mut fixture = AttachmentHost { reply_delay: Duration::from_millis(latency), ..Default::default() };
        if project { fixture.scoped_events = Some(events); } else { fixture.chat_events = Some(events); }
        let host = Arc::new(Mutex::new(fixture));
        let mut s = state(&serve_attachment_host(host.clone()), false);
        if project { s.page = Page::Project("project".into()); }
        s.catalog.ordered_chat_delivery = true;
        s.next_read = f64::MAX;
        s.next_history_read = f64::MAX;
        s.history_loaded = true;
        s.wake = Some(Arc::new(|| {}));
        s.editor = TextEdit::new("Check the fixture.");
        let page = s.page.clone();
        let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        let mut paint = offscreen_dir.as_ref().filter(|_| !project).map(|dir| {
            for font in APP_FONTS { rt.add_font(*font); }
            rt.set_font_families(APP_FAMILIES.0, APP_FAMILIES.1);
            let gpu = rune::Gpu::headless();
            let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, 1100, 734);
            (dir, gpu, renderer, target)
        });
        settle(&mut rt);
        if project {
            send.send("event: thread-history-v1\ndata: {\"v\":1,\"sequence\":19,\"page\":{\"items\":[]}}").unwrap();
            pump(&mut rt, "open scoped feed", State::project_history_live);
        }
        if let Ok(path) = std::env::var("TOT_NATIVE_FIXTURE_FILE") {
            let path = std::path::PathBuf::from(path);
            let picked = Instant::now();
            rt.state.attach(page.clone(), std::slice::from_ref(&path));
            pump(&mut rt, "attachment ready", |s| s.attachments.all_ready(&page));
            let elapsed = picked.elapsed().as_secs_f64() * 1000.;
            let h = host.lock().unwrap();
            assert_eq!(h.uploads.len(), 1);
            assert_eq!(h.uploads[0].3, std::fs::read(path).unwrap());
            eprintln!("{page:?} attachment ready={elapsed:.2}ms");
        }
        let click = Instant::now();
        press(&mut rt, "send-button");
        let id = rt.state.outbox.entries(&page)[0].id.clone();
        assert!(find(&rt, &format!("entry/{id}")).is_some());
        let bubble_ms = click.elapsed().as_secs_f64() * 1000.;
        pump(&mut rt, "host fixture received the POST", |_| host.lock().unwrap().sends.len() == 1);
        let post_ms = click.elapsed().as_secs_f64() * 1000.;
        pump(&mut rt, "fixture accepted the POST", |s| !s.outbox.sending_message(&page, &id));
        let accepted_ms = click.elapsed().as_secs_f64() * 1000.;
        pump(&mut rt, "settle send reconciliation", |s| !s.history_pending());
        let reads_before_streaming = host.lock().unwrap().project_history_reads;
        let echo = json!({"type":"user_message", "itemId":"echo", "messageId":"stored",
            "clientRequestId":id, "text":"Check the fixture."});
        for (index, (text, scoped)) in [
            ("Looking at the", concat!("event: thread-history-v1\ndata: ",
                r#"{"v":1,"sequence":20,"page":{"items":[{"type":"assistant_message","itemId":"stream-reply","position":1,"text":"Looking at the","streaming":true}]}}"#)),
            ("Looking at the queue", concat!("event: thread-history-v1\ndata: ",
                r#"{"v":1,"sequence":21,"base":20,"drop":0,"keep":0,"items":[{"type":"assistant_message","itemId":"stream-reply","position":1,"text":"Looking at the queue","streaming":true}]}"#)),
            ("The queue is clear.", concat!("event: thread-history-v1\ndata: ",
                r#"{"v":1,"sequence":22,"base":21,"drop":0,"keep":0,"items":[{"type":"assistant_message","itemId":"stream-reply","position":1,"text":"The queue is clear.","streaming":false}]}"#)),
        ].into_iter().enumerate() {
            let streaming = index < 2;
            let sent = Instant::now();
            if project { send.send(scoped).unwrap(); }
            else {
                let mut host = host.lock().unwrap();
                host.history.truncate(1);
                host.history.push(json!({"role":"assistant","id":"stream-reply","text":text,"streaming":streaming}));
                send.send("main").unwrap();
            }
            pump(&mut rt, text, |s| s.messages.iter().any(|m| m.id.as_deref() == Some("stream-reply") && m.text == text && m.streaming == streaming));
            assert!(find(&rt, "entry/stream-reply").is_some());
            assert_eq!(rt.state.messages.iter().filter(|m| m.id.as_deref() == Some("stream-reply")).count(), 1);
            eprintln!("{page:?} reply {index} event-to-layout={:.2}ms", sent.elapsed().as_secs_f64() * 1000.);
            if let Some((dir, gpu, renderer, target)) = &mut paint {
                renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, &mut rt);
                let pixels = target.read(&gpu.device);
                eprintln!("Main reply {index} event-to-offscreen-paint={:.2}ms send-to-offscreen-paint={:.2}ms",
                    sent.elapsed().as_secs_f64() * 1000., click.elapsed().as_secs_f64() * 1000.);
                rune::render::write_png(&dir.join(format!("main-reply-{index}.png")), 1100, 734, &pixels).unwrap();
            }
        }
        if project {
            assert_eq!(host.lock().unwrap().project_history_reads, reads_before_streaming);
            host.lock().unwrap().worker_history = vec![echo, json!({
                "type":"assistant_message","itemId":"stream-reply","text":"The queue is clear.","streaming":false
            })];
            drop(send);
            pump(&mut rt, "authorized history after scoped disconnect", |s| s.messages.len() == 2);
            assert_eq!(rt.state.messages[1].text, "The queue is clear.");
        } else {
            let (reconnect, events) = mpsc::channel();
            {
                let mut host = host.lock().unwrap();
                host.chat_events = Some(events);
                host.history.last_mut().unwrap()["text"] = json!("The final reply after reconnect.");
            }
            reconnect.send("ready").unwrap();
            drop(send);
            pump(&mut rt, "authorized Main history after reconnect", |s| {
                s.messages.iter().any(|m| m.id.as_deref() == Some("stream-reply")
                    && m.text == "The final reply after reconnect." && !m.streaming)
            });
            assert_eq!(rt.state.messages.iter().filter(|m| m.id.as_deref() == Some("stream-reply")).count(), 1);
        }
        assert_eq!(host.lock().unwrap().sends.len(), 1);
        eprintln!("{page:?} first layout={bubble_ms:.2}ms, POST observed={post_ms:.2}ms, ack observed={accepted_ms:.2}ms");
    }
}

#[test]
fn independent_project_chat_keeps_drafts_and_delivery_on_the_selected_thread() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost::default()));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    let channel = s.catalog.project_bots.iter_mut().find(|c| c.id == "project").unwrap();
    let thread = "tot-project-bot:side";
    channel.threads.push(serde_json::from_value(json!({
        "threadId": thread, "title": "Release notes", "group": {"id": "docs", "name": "Docs"}
    })).unwrap());
    let main = Page::Project("project".into());
    let other = Page::ProjectThread { project: "project".into(), thread: thread.into() };
    s.page = main.clone();
    s.next_read = f64::MAX;
    s.history_loaded = true;
    s.editor = TextEdit::new("Primary draft");
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "open-team");
    settle(&mut rt);
    press(&mut rt, "project-thread-tot-project-bot:side");
    rt.poll = Some(poll);
    assert_eq!(rt.state.page, other);
    assert!(rt.state.composed_text().is_empty());
    assert!(rt.state.target() == History::Thread(thread.to_owned()));
    rt.state.editor = TextEdit::new("Publish a draft here");
    rt.frame(0.1);
    press(&mut rt, "send-button");
    pump(&mut rt, "send to the selected conversation", |_| !fixture.lock().unwrap().sends.is_empty());
    {
        let saved = fixture.lock().unwrap();
        let (path, body) = &saved.sends[0];
        assert_eq!(path, "/api/project-chat/message");
        assert_eq!(body["id"], "project");
        assert_eq!(body["threadId"], thread);
    }
    rt.state.switch_conversation(main);
    assert_eq!(rt.state.composed_text(), "Primary draft");
}

#[test]
fn warm_project_send_uses_its_scoped_echo_without_reloading_history() {
    use std::sync::{Arc, Mutex, mpsc};
    let (stream, scoped_events) = mpsc::channel();
    let (global, chat_events) = mpsc::channel();
    let (release, hold) = mpsc::channel();
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        scoped_events: Some(scoped_events),
        chat_events: Some(chat_events),
        hold_project_send: Some(hold),
        reply_after_project_send_hold: true,
        ..Default::default()
    }));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    let page = Page::Project("project".into());
    s.page = page.clone();
    s.catalog.ordered_chat_delivery = true;
    s.next_read = f64::MAX;
    s.wake = Some(Arc::new(|| {}));
    s.editor = TextEdit::new("Send over the warm feed.");
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    stream.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":7,"page":{"items":[{"type":"assistant_message","itemId":"prior","text":"Warm feed"}]}}"#)).unwrap();
    pump(&mut rt, "initial history frame", |s| s.messages.iter().any(|m| m.text == "Warm feed"));

    press(&mut rt, "send-button");
    let id = rt.state.outbox.entries(&page)[0].id.clone();
    pump(&mut rt, "one POST", |_| fixture.lock().unwrap().sends.len() == 1);
    let item = json!({
        "type":"user_message", "itemId":"saved-send", "messageId":"saved-send",
        "clientRequestId":id, "text":"Send over the warm feed.", "queueStatus":"queued",
    });
    fixture.lock().unwrap().worker_history = vec![item.clone()];
    let delta = format!("event: thread-history-v1\ndata: {}", json!({
        "v":1, "sequence":8, "base":7, "drop":0, "keep":1, "items":[item],
    }));
    // Fixture transport copies string literals into the connection thread.
    stream.send(Box::leak(delta.into_boxed_str())).unwrap();
    pump(&mut rt, "exact queued echo", |s| s.outbox.entries(&page).is_empty());
    assert!(rt.state.outbox.sending_message(&page, &id));
    release.send(()).unwrap();
    global.send("threads").unwrap();
    pump(&mut rt, "POST receipt", |s| !s.outbox.sending_message(&page, &id));
    for _ in 0..120 {
        rt.frame(1. / 60.);
    }
    assert!(!rt.state.history_pending(), "no redundant GET started");
    assert_eq!(fixture.lock().unwrap().project_history_reads, 0, "one scoped delta is enough");

    stream.send("threads").unwrap();
    pump(&mut rt, "history fallback after feed invalidation", |_| {
        fixture.lock().unwrap().project_history_reads == 1
    });
    assert_eq!(fixture.lock().unwrap().sends.len(), 1);
}

#[test]
fn warm_scoped_replies_do_not_wait_for_periodic_history_reads() {
    use std::sync::{Arc, Mutex, mpsc};
    for page in [Page::Project("project".into()), Page::Worker {
        project: "project".into(), thread: "child".into(),
    }] {
        let (send, scoped_events) = mpsc::channel();
        let fixture = Arc::new(Mutex::new(AttachmentHost { scoped_events: Some(scoped_events), ..Default::default() }));
        let (release, hold) = mpsc::channel();
        let mut s = state(&serve_attachment_host(fixture.clone()), false);
        s.page = page.clone();
        s.catalog.ordered_chat_delivery = true;
        s.next_read = f64::MAX;
        s.next_history_read = f64::MAX;
        s.history_loaded = true;
        s.wake = Some(Arc::new(|| {}));
        let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        rt.frame(0.);
        send.send(concat!("event: thread-history-v1\ndata: ",
            r#"{"v":1,"sequence":1,"page":{"items":[{"type":"user_message","itemId":"input","messageId":"input","position":1,"text":"A staged reply"}]}}"#)).unwrap();
        pump(&mut rt, "initial scoped window", |s| s.messages.len() == 1);
        fixture.lock().unwrap().stall_history = Some(hold);
        rt.state.next_read = 0.;
        rt.frame(1. / 60.);
        for (frame, text, streaming) in [
            (concat!("event: thread-history-v1\ndata: ",
                r#"{"v":1,"sequence":2,"base":1,"drop":0,"keep":1,"items":[{"type":"assistant_message","itemId":"staged","messageId":"staged","position":2,"text":"First text","streaming":true}]}"#),
                "First text", true),
            (concat!("event: thread-history-v1\ndata: ",
                r#"{"v":1,"sequence":3,"base":2,"drop":0,"keep":1,"items":[{"type":"assistant_message","itemId":"staged","messageId":"staged","position":2,"text":"Final text","streaming":false}]}"#),
                "Final text", false),
        ] {
            let emitted = Instant::now();
            send.send(frame).unwrap();
            pump(&mut rt, text, |s| s.messages.iter().any(|m| m.text == text && m.streaming == streaming));
            assert!(find(&rt, "entry/staged").is_some());
            assert_eq!(rt.state.messages.iter().map(|m| m.id.as_deref()).collect::<Vec<_>>(),
                [Some("input"), Some("staged")]);
            eprintln!("{page:?} {text} event to layout {:.1} ms", emitted.elapsed().as_secs_f64() * 1000.);
        }
        assert!(fixture.lock().unwrap().stall_history.is_some(), "no competing HTTP history read");
        drop(release);
    }
}

#[test]
fn scoped_chat_events_apply_patches_before_coalescing_and_replace_rolled_back_rows() {
    use std::sync::{Arc, Mutex, mpsc};
    let (send, receive) = mpsc::channel();
    let fixture = Arc::new(Mutex::new(AttachmentHost { scoped_events: Some(receive), ..Default::default() }));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.page = Page::Project("project".into());
    s.catalog.ordered_chat_delivery = true;
    s.next_read = f64::MAX;
    s.history_loaded = true;
    s.wake = Some(Arc::new(|| {}));
    let mut rt = Runtime::new(s, view, (1120., 740.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    send.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":8,"page":{"items":[{"type":"assistant_message","itemId":"a","position":4,"text":"First"}]}}"#)).unwrap();
    send.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":9,"base":8,"drop":0,"keep":1,"items":[{"type":"assistant_message","itemId":"b","position":5,"text":"Second"}]}"#)).unwrap();
    send.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":12,"base":9,"drop":0,"keep":2,"items":[{"type":"assistant_message","itemId":"c","position":6,"text":"Third"}]}"#)).unwrap();
    send.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":9,"page":{"items":[{"type":"assistant_message","itemId":"b","position":5,"text":"Stale duplicate"}]}}"#)).unwrap();
    pump(&mut rt, "dependent patches", |s| s.messages.len() == 3);
    assert_eq!(rt.state.messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["First", "Second", "Third"]);
    send.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":13,"reset":true,"page":{"items":[{"type":"assistant_message","itemId":"a","position":4,"text":"First"}]}}"#)).unwrap();
    pump(&mut rt, "rollback", |s| s.messages.len() == 1);
    assert_eq!(rt.state.messages[0].text, "First");
    fixture.lock().unwrap().worker_history.push(json!({"type":"assistant_message", "itemId":"safe", "text":"Authorized HTTP fallback"}));
    send.send(concat!("event: thread-history-v1\ndata: ",
        r#"{"v":1,"sequence":14,"base":10,"drop":0,"keep":0,"items":[]}"#)).unwrap();
    pump(&mut rt, "lost base fallback", |s| s.messages.iter().any(|m| m.text == "Authorized HTTP fallback"));
}

#[test]
fn project_team_refreshes_settled_history_from_events_and_reconnects() {
    use std::sync::{Arc, Mutex, mpsc};
    let (send, receive) = mpsc::channel();
    let mut payload = json!({
        "environmentId":"env","orderedChatDelivery":true,"activityWorkersCurrent":true,
        "activityWorkers":[{"threadId":"child","rootThreadId":"bot-thread"}],
        "projectBots":[{
            "id":"project","projectId":"repo","name":"Field Notes","threadId":"bot-thread",
            "workers":[{"threadId":"child","title":"Review change","status":"running","activeRunId":"run"}],
            "settledWorkers":[{"threadId":"earlier","title":"Earlier work"}]
        }]
    });
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        catalog: Some(payload.clone()),
        chat_events: Some(receive),
        ..Default::default()
    }));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.catalog.ordered_chat_delivery = true;
    s.wake = Some(Arc::new(|| {}));
    s.open(Page::Project("project".into()));
    s.show_team = true;
    s.expanded_settled.insert("project".into());
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1400., 860.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "initial Team roster", |s| s.catalog_loaded);
    let visible = |rt: &Runtime<State>, key: &str| {
        rt.elements().iter().any(|e| e.key.as_deref() == Some(key) && !e.exiting)
    };
    assert!(visible(&rt, "team-working/child"));

    payload["projectBots"][0]["workers"] = json!([]);
    payload["activityWorkers"] = json!([]);
    fixture.lock().unwrap().catalog = Some(payload.clone());
    let completed = Instant::now();
    send.send("projects").unwrap();
    pump(&mut rt, "terminal worker removed", |s| s.catalog.project_bots[0].workers.is_empty());
    eprintln!("Team removed the running row in {} ms after projects event", completed.elapsed().as_millis());
    assert!(!visible(&rt, "team-working/child"));
    assert!(!visible(&rt, "team-settled/child"));

    payload["activityWorkersCurrent"] = json!(false);
    payload["projectBots"][0]["settledWorkers"] = Value::Null;
    fixture.lock().unwrap().catalog = Some(payload.clone());
    send.send("projects").unwrap();
    pump(&mut rt, "unavailable worker inventory", |s| s.catalog.activity_workers_current == Some(false));
    assert!(visible(&rt, "team-settled/earlier"), "unavailable is not empty history");

    let (reconnected, receive) = mpsc::channel();
    payload["activityWorkersCurrent"] = json!(true);
    payload["projectBots"][0]["settledWorkers"] = json!([
        {"threadId":"child","title":"Review change"},
        {"threadId":"earlier","title":"Earlier work"}
    ]);
    {
        let mut host = fixture.lock().unwrap();
        host.catalog = Some(payload);
        host.chat_events = Some(receive);
    }
    drop(send);
    reconnected.send("ready").unwrap();
    let reconnect = Instant::now();
    pump(&mut rt, "settled worker after reconnect", |s| {
        s.catalog.project_bots[0].settled_workers().iter().any(|w| w.thread_id == "child")
    });
    eprintln!("Team reconciled the settled row in {} ms after disconnect", reconnect.elapsed().as_millis());
    assert!(visible(&rt, "team-settled/child"));
    assert!(!visible(&rt, "team-working/child"));
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("team-settled/child")
        && e.label.as_deref().is_some_and(|label| label.starts_with("Open Review change · "))));
    fixture.lock().unwrap().worker_history = vec![json!({
        "type":"assistant_message","itemId":"answer","text":"Verified the change."
    })];
    settle(&mut rt);
    press(&mut rt, "team-settled/child");
    assert_eq!(rt.state.page, Page::Worker { project: "project".into(), thread: "child".into() });
    pump(&mut rt, "settled worker transcript", |s| {
        s.messages.iter().any(|message| message.text == "Verified the change.")
    });
}

#[test]
fn desktop_downloads_finished_workers_again_only_when_they_change() {
    use std::sync::{Arc, Mutex};
    let (first, second) = ("a".repeat(64), "b".repeat(64));
    let mut payload = json!({
        "environmentId":"env","activityWorkersCurrent":true,"workerRevision":"1".repeat(64),"workerHistoryRevision":first,
        "projectBots":[
            {"id":"project","projectId":"repo","name":"Field Notes","threadId":"bot-thread","lastActivityAtMs":2,
                "workers":[{"threadId":"child","title":"Review change","status":"running","activeRunId":"run"}],
                "settledWorkers":[{"threadId":"earlier","title":"Earlier work"}]},
            {"id":"other","projectId":"other-repo","name":"Calendar","threadId":"other-thread","lastActivityAtMs":1,
                "settledWorkers":[{"threadId":"old","title":"Old work"}]}
        ]
    });
    let fixture = Arc::new(Mutex::new(AttachmentHost { catalog: Some(payload.clone()), ..Default::default() }));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.state.refresh_catalog();
    pump(&mut rt, "first catalog", |s| s.catalog_loaded);
    let settled = |s: &State, id: &str| -> Vec<String> {
        s.catalog.project_bots.iter().find(|p| p.id == id).unwrap().settled_workers().iter().map(|w| w.thread_id.clone()).collect()
    };
    let refresh = |rt: &mut Runtime<State>, payload: &Value, what: &str| {
        let revision = payload["workerRevision"].as_str().unwrap().to_owned();
        fixture.lock().unwrap().catalog = Some(payload.clone());
        fixture.lock().unwrap().catalog_reads.clear();
        rt.state.refresh_catalog();
        pump(rt, what, |s| s.catalog.worker_revision.as_deref() == Some(revision.as_str()));
        std::mem::take(&mut fixture.lock().unwrap().catalog_reads)
    };

    // Activity, current workers and the order all change. The rows in memory still apply.
    payload["workerRevision"] = json!("2".repeat(64));
    payload["projectBots"][0]["workers"] = json!([]);
    payload["projectBots"][1]["lastActivityAtMs"] = json!(9);
    payload["projectBots"].as_array_mut().unwrap().reverse();
    let reads = refresh(&mut rt, &payload, "activity without new finished work");
    assert_eq!(reads, [("/api/act-as".to_owned(), Some(first.clone()))]);
    assert_eq!((settled(&rt.state, "project"), settled(&rt.state, "other")), (vec!["earlier".into()], vec!["old".into()]));
    assert!(rt.state.catalog.project_bots.iter().all(|p| p.workers.is_empty()));

    // A finished worker changes the revision, so the host sends everything once.
    payload["workerRevision"] = json!("3".repeat(64));
    payload["workerHistoryRevision"] = json!(second);
    payload["projectBots"][1]["settledWorkers"] = json!([{"threadId":"child","title":"Review change"},{"threadId":"earlier","title":"Earlier work"}]);
    let reads = refresh(&mut rt, &payload, "new finished work");
    assert_eq!(reads, [("/api/act-as".to_owned(), Some(first))]);
    assert_eq!(settled(&rt.state, "project"), ["child", "earlier"]);
    assert_eq!(rt.state.catalog.resumable_worker_revision(), Some(second.as_str()));

    // One project has a new lead conversation. Its rows are not in memory, so only it is
    // reread, and the mixed result is not resumed as exact.
    payload["workerRevision"] = json!("7".repeat(64));
    payload["projectBots"][1]["threadId"] = json!("bot-thread-2");
    let reads = refresh(&mut rt, &payload, "a project missing from memory");
    assert_eq!(reads, [("/api/act-as".to_owned(), Some(second.clone())), ("/api/act-as?settledProject=project".to_owned(), None)]);
    assert_eq!((settled(&rt.state, "project"), settled(&rt.state, "other")), (vec!["child".into(), "earlier".into()], vec!["old".into()]));
    assert_eq!(rt.state.catalog.worker_history_revision, None);

    // An older host omits the revision. Rune resumes the full inventory and rereads a changed project.
    payload.as_object_mut().unwrap().remove("workerHistoryRevision");
    payload["workerRevision"] = json!("4".repeat(64));
    refresh(&mut rt, &payload, "older host");
    assert_eq!(rt.state.catalog.resumable_worker_revision(), Some("4".repeat(64).as_str()));
    payload["workerRevision"] = json!("5".repeat(64));
    payload["projectBots"][1]["lastActivityAtMs"] = json!(12);
    payload["projectBots"][1].as_object_mut().unwrap().remove("settledWorkers");
    let reads = refresh(&mut rt, &payload, "older host activity");
    assert_eq!(reads, [("/api/act-as".to_owned(), Some("4".repeat(64))), ("/api/act-as?settledProject=project".to_owned(), None)]);

    // Rows never cross environments, and an incomplete catalog is not resumed.
    payload["environmentId"] = json!("replacement");
    payload["workerRevision"] = json!("6".repeat(64));
    payload["workerHistoryRevision"] = json!(second);
    for bot in payload["projectBots"].as_array_mut().unwrap() { bot.as_object_mut().unwrap().remove("settledWorkers"); }
    refresh(&mut rt, &payload, "another environment");
    assert!(settled(&rt.state, "project").is_empty() && settled(&rt.state, "other").is_empty());
    assert_eq!(rt.state.catalog.resumable_worker_revision(), None);
}

#[test]
fn cold_project_history_retries_before_the_periodic_read() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        interrupted_history: 1,
        catalog: Some(json!({
            "projectBots":[{"id":"project","name":"Field Notes","threadId":"bot-thread"}],
            "activityWorkersCurrent":true,
            "activityWorkers":[]
        })),
        worker_history: vec![json!({
            "type":"assistant_message","itemId":"cold","messageId":"cold","text":"First project reply"
        })],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture);
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.catalog.activity_workers_current = Some(false);
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.state.load();
    pump(&mut rt, "initial conversation backend 503", |s| {
        matches!(s.history_error, Some(HistoryNotice::Reconnecting))
    });
    assert!(rt.state.messages.is_empty());
    pump(&mut rt, "first project reply without a host event or the periodic read", |s| {
        s.messages.iter().any(|m| m.text == "First project reply")
    });
    assert!(rt.state.history_error.is_none());
    pump(&mut rt, "a fresh worker roster after reconnect", |s| {
        s.catalog.activity_workers_current == Some(true)
    });
}

#[test]
fn project_history_recovers_without_claiming_the_workers_disconnected() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        worker_history: vec![json!({
            "type":"assistant_message","itemId":"saved","messageId":"saved","text":"Saved reply"
        })],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.state.next_read = 0.;
    pump(&mut rt, "saved reply", |s| s.messages.iter().any(|m| m.text == "Saved reply"));

    fixture.lock().unwrap().interrupted_history = 2;
    rt.state.next_read = 0.;
    pump(&mut rt, "first interrupted refresh", |s| matches!(s.history_error, Some(HistoryNotice::Retrying)));
    assert!(find(&rt, "history-reconnecting").is_none());
    assert!(find(&rt, "project-workers-indicator").is_some());
    assert_eq!(rt.state.messages[0].text, "Saved reply");

    rt.state.next_read = 0.;
    pump(&mut rt, "persistent interruption", |s| matches!(s.history_error, Some(HistoryNotice::Reconnecting)));
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Reconnecting to Tot’s conversation backend…")));
    assert!(find(&rt, "project-workers-indicator").is_some());
    assert_eq!(rt.state.messages[0].text, "Saved reply");

    fixture.lock().unwrap().worker_history.push(json!({
        "type":"assistant_message","itemId":"recovered","messageId":"recovered","text":"Recovered reply"
    }));
    rt.state.next_read = 0.;
    pump(&mut rt, "recovered reply", |s| s.messages.iter().any(|m| m.text == "Recovered reply"));
    assert!(rt.state.history_error.is_none());
    settle(&mut rt);
    assert!(find(&rt, "history-reconnecting").is_none());
    assert!(find(&rt, "project-workers-indicator").is_some());
}

#[cfg(not(target_os = "ios"))]
#[test]
fn finished_microphone_recording_uploads_to_the_draft_without_sending() {
    let fixture = std::sync::Arc::new(std::sync::Mutex::new(AttachmentHost::default()));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.next_read = f64::MAX;
    s.editor.replace_text("Keep this caption");
    let wav = crate::dictation::local::wav(&[123; 16000]);
    s.dictation = crate::dictation::tests::finished_audio(wav.clone());
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.update(|s, tx| { crate::workspace_view::composer_dictation::poll(s, tx); });
    for _ in 0..100 {
        rt.update(|s, _| { s.attachments.poll(&s.host); });
        if rt.state.attachments.all_ready(&Page::Main) { break; }
        thread::sleep(Duration::from_millis(10));
    }
    let files = rt.state.attachments.entries(&Page::Main);
    assert_eq!(files.len(), 1);
    assert!(rt.state.attachments.all_ready(&Page::Main));
    assert_eq!(rt.state.editor.text, "Keep this caption");
    let host = fixture.lock().unwrap();
    assert_eq!(host.uploads.len(), 1);
    assert_eq!(host.uploads[0].2, "audio/wav");
    assert_eq!(host.uploads[0].3, wav);
    assert!(host.sends.is_empty());
}

#[test]
fn composer_attaches_photos_and_files_sends_them_alone_retries_and_reconciles() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost::default()));
    let endpoint = serve_attachment_host(fixture.clone());
    let dir = std::env::temp_dir().join(format!("tot-rune-attach-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let photo = dir.join("screen shot.png");
    let notes = dir.join("plan notes é.md");
    let extra = dir.join("extra.bin");
    let photo_bytes: Vec<u8> = (0..4096u32).map(|i| (i * 7 % 251) as u8).collect();
    std::fs::write(&photo, &photo_bytes).unwrap();
    std::fs::write(&notes, "# Plan\n\nShip the attach button.\n").unwrap();
    std::fs::write(&extra, [0u8, 1, 2, 3]).unwrap();

    let mut s = state(&endpoint, false);
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.on_key = Some(|s, ev, tx| {
        if ev.key == Key::Pause {
            return poll(s, 0., tx);
        }
        on_key(s, ev, tx)
    });
    settle(&mut rt);

    // The native picker opens for several files at once and both upload with their real bytes.
    press(&mut rt, "attach-files");
    assert!(rt.file_dialog().is_some() && rt.file_dialog_multiple());
    rt.resolve_file_dialog_files(Some(vec![photo.clone(), notes.clone()])).unwrap();
    rt.frame(0.);
    assert_eq!(rt.state.attachments.entries(&Page::Main).len(), 2);
    pump(&mut rt, "uploads", |s| s.attachments.all_ready(&Page::Main));
    {
        let h = fixture.lock().unwrap();
        assert_eq!(h.uploads.len(), 2);
        assert_eq!((h.uploads[0].1.as_str(), h.uploads[0].2.as_str()), ("screen shot.png", "image/png"));
        assert_eq!(h.uploads[0].3, photo_bytes);
        assert_eq!((h.uploads[1].1.as_str(), h.uploads[1].2.as_str()), ("plan notes é.md", "text/markdown"));
        assert_eq!(h.uploads[1].3, std::fs::read(&notes).unwrap());
    }
    let chips: Vec<_> = rt.state.attachments.entries(&Page::Main).iter().map(|i| i.id.clone()).collect();
    assert!(chips.iter().all(|id| find(&rt, &format!("draft-attachment/{id}")).is_some()));

    // A third file is removed before sending: it leaves the draft and is released on the host.
    rt.state.attach(Page::Main, std::slice::from_ref(&extra));
    pump(&mut rt, "third upload", |s| s.attachments.all_ready(&Page::Main));
    let third = rt.state.attachments.entries(&Page::Main)[2].id.clone();
    settle(&mut rt);
    let remove_key = format!("remove-attachment/{third}");
    let remove = find(&rt, &remove_key).unwrap();
    let composer = find(&rt, "composer").unwrap();
    let input = find(&rt, "composer-input-row").unwrap();
    assert!(remove[1] >= composer[1] && remove[1] + remove[3] <= input[1],
        "Remove {remove:?} must sit inside the composer above the input {input:?}");
    rt.update(|_, tx| tx.focus(&remove_key, true));
    rt.frame(0.);
    rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
    rt.frame(0.);
    assert_eq!(
        rt.state.attachments.entries(&Page::Main).iter().map(|item| &item.id).collect::<Vec<_>>(),
        chips.iter().collect::<Vec<_>>()
    );
    let start = Instant::now();
    while fixture.lock().unwrap().discards.is_empty() {
        assert!(start.elapsed() < Duration::from_secs(5));
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(fixture.lock().unwrap().discards, vec!["photo-3".to_owned()]);

    // Each conversation keeps its own draft files.
    rt.update(|s, _| s.open(Page::Project("project".into())));
    settle(&mut rt);
    assert!(rt.state.attachments.entries(&rt.state.page).is_empty());
    assert!(find(&rt, "draft-attachments").is_none() && find(&rt, "attach-files").is_some());
    rt.update(|s, _| s.open(Page::Main));
    settle(&mut rt);
    assert_eq!(rt.state.attachments.entries(&Page::Main).len(), 2);

    // Files alone send, in order, under one message id; a failed send keeps them and Retry
    // reuses the same id and the same uploads.
    fixture.lock().unwrap().fail_sends = 1;
    assert!(rt.state.editor.text.is_empty());
    press(&mut rt, "send-button");
    assert!(rt.state.attachments.entries(&Page::Main).is_empty());
    let id = rt.state.outbox.entries(&Page::Main)[0].id.clone();
    assert!(find(&rt, &format!("entry/{id}/files")).is_some());
    pump(&mut rt, "failed send", |s| s.outbox.first_error(&Page::Main).is_some());
    assert!(find(&rt, "retry-send").is_some());
    assert_composer_bot_status(&rt, None);
    assert!(rt.elements().iter().any(|e| !e.exiting
        && e.text.as_deref() == Some("Delivery unconfirmed")));
    settle(&mut rt);
    press(&mut rt, "retry-send");
    assert!(rt.state.outbox.is_sending(&Page::Main));
    pump(&mut rt, "retried send", |s| !s.outbox.is_sending(&Page::Main));
    {
        let h = fixture.lock().unwrap();
        assert_eq!(h.uploads.len(), 3, "a retry must not upload again");
        assert_eq!(h.sends.len(), 2);
        for (route, body) in &h.sends {
            assert_eq!(route, "/api/message");
            assert_eq!(body["id"], Value::from(id.clone()));
            assert_eq!(body["text"], "");
            assert_eq!(body["photos"], json!(["photo-1", "photo-2"]));
        }
    }

    // History lists the message with its files; the optimistic copy yields to it.
    rt.state.load();
    pump(&mut rt, "history", |s| s.outbox.is_empty());
    settle(&mut rt);
    assert!(find(&rt, &format!("entry/{id}/files")).is_some());
    assert!(find(&rt, &format!("entry/{id}/file/1")).is_some());
    assert_eq!(rt.elements().iter().filter(|e| e.key.as_deref() == Some(&format!("entry/{id}"))).count(), 1);

    // A project bot takes files on its photo route, with the iPhone app's line for no words.
    rt.update(|s, _| s.open(Page::Project("project".into())));
    settle(&mut rt);
    rt.state.attach(Page::Project("project".into()), std::slice::from_ref(&notes));
    pump(&mut rt, "project upload", |s| s.attachments.all_ready(&s.page));
    press(&mut rt, "send-button");
    pump(&mut rt, "project send", |s| !s.outbox.is_sending(&s.page));
    {
        let h = fixture.lock().unwrap();
        let (route, body) = h.sends.last().unwrap();
        assert_eq!(route, "/api/project-chat/photo-message");
        assert_eq!(body["id"], "project");
        assert_eq!(body["text"], "Review these attachments.");
        assert_eq!(body["photos"], json!(["photo-4"]));
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn queued_project_image_stays_loaded_through_the_delayed_native_echo() {
    use std::sync::{Arc, Mutex, mpsc};
    let native_ids = [
        "bot-thread-67c77424-cf37-4d9c-9f1c-ae029263ce55-png",
        "bot-thread-111f1f21-bfae-4c2d-ab9d-be46348dae03-png",
    ];
    for size in [(430., 740.), (1160., 770.)] {
        let fixture = Arc::new(Mutex::new(AttachmentHost::default()));
        let endpoint = serve_attachment_host(fixture.clone());
        let mut s = state(&endpoint, false);
        let page = Page::Project("project".into());
        s.page = page.clone();
        s.next_read = f64::MAX;
        s.catalog.ordered_chat_delivery = true;
        let sizes = [(80, 150), (210, 100)];
        for ((width, height), color) in sizes.into_iter().zip([[70, 120, 180, 255], [180, 105, 80, 255]]) {
            let png = rune::FramePixels {
                width, height, scale: 1.,
                rgba: color.repeat((width * height) as usize).into(),
            }.to_png().unwrap();
            s.attachments.add_png(page.clone(), "Pasted image.png", png, &s.host, None);
        }
        let mut rt = Runtime::new(s, view, size, Env::new(true, 1.));
        rt.poll = Some(poll);
        pump(&mut rt, "draft uploads", |s| s.attachments.all_ready(&page));
        let uploads: Vec<_> = rt.state.attachments.entries(&page).iter().map(|draft| match &draft.status {
            attachments::DraftStatus::Ready(file) => file.clone(),
            _ => unreachable!(),
        }).collect();
        fn warm(rt: &mut Runtime<State>, files: &[transcript::Attachment]) {
            let start = Instant::now();
            while files.iter().any(|file| rt.state.media.preview(file).is_none()) {
                workspace_view::chat_media::poll(&mut rt.state);
                workspace_view::chat_media::load_visible(&mut rt.state);
                assert!(start.elapsed() < Duration::from_secs(3), "draft previews never loaded");
                thread::sleep(Duration::from_millis(5));
            }
            rt.invalidate();
            settle(rt);
        }
        // Drafts now use local thumbnails. The transcript cache starts on send.
        press(&mut rt, "send-button");
        warm(&mut rt, &uploads);
        let id = rt.state.outbox.entries(&page)[0].id.clone();
        pump(&mut rt, "project enqueue", |_| fixture.lock().unwrap().sends.len() == 1);
        let slot = |rt: &Runtime<State>, item: &str| {
            [0, 1].map(|i| find(rt, &format!("entry/{item}/file/{i}")).unwrap()[2..].to_vec())
        };
        let before = slot(&rt, &id);
        for (index, (w, h)) in sizes.into_iter().enumerate() {
            let [width, height] = before[index].as_slice() else { unreachable!() };
            assert!(*width <= w as f32 && *height <= h as f32);
            assert!((width / height - w as f32 / h as f32).abs() < 0.001);
        }
        let decoded: Vec<_> = uploads.iter().map(|file| rt.state.media.preview(file).unwrap().id()).collect();
        let (release, hold) = mpsc::channel();
        {
            let mut host = fixture.lock().unwrap();
            host.hold_native_media = Some((native_ids[1], hold));
            host.worker_history = vec![json!({
                "type":"user_message", "itemId":"native-queued-item", "clientRequestId":id,
                "queueStatus":"queued", "text":"Review these attachments.",
                "photos":uploads.iter().zip(native_ids).zip(sizes).map(|((file, native_id), (width, height))| json!({
                    "id":native_id,"type":"image","name":file.name,
                    "mimeType":file.mime_type,"sizeBytes":file.size_bytes,
                    "threadId":"bot-thread","itemId":"native-queued-item",
                    "previewPhotoId":file.id,"imageDimensions":{"width":width,"height":height},
                })).collect::<Vec<_>>(),
            })];
        }
        rt.state.next_read = 0.;
        pump(&mut rt, "queued echo on the periodic read", |s| s.outbox.entries(&page).is_empty());
        workspace_view::chat_media::load_visible(&mut rt.state);
        rt.invalidate();
        settle(&mut rt);
        let loading = rt.elements().iter().any(|e| e.text.as_deref() == Some("Loading image…"));
        let after: Vec<_> = rt.state.messages[0].photos.iter()
            .filter_map(|file| rt.state.media.preview(file).map(|image| image.id())).collect();
        eprintln!("{size:?}: queued native echo, loaded images {}/2, loading placeholder {loading}", after.len());
        assert_eq!(after, decoded, "the exact queued echo must retain decoded thumbnails");
        assert!(!loading);
        assert_eq!(slot(&rt, &id), before);
        assert!(rt.elements().iter().any(|e| e.label.as_deref() == Some("Queued")));

        {
            let mut host = fixture.lock().unwrap();
            let message = &mut host.worker_history[0];
            message.as_object_mut().unwrap().remove("queueStatus");
            message["itemId"] = json!("native-delivered-item");
            for file in message["photos"].as_array_mut().unwrap() {
                file["itemId"] = json!("native-delivered-item");
            }
            message["photos"].as_array_mut().unwrap().push(json!({
                "id":"unrelated","type":"image","name":uploads[0].name,
                "mimeType":uploads[0].mime_type,"sizeBytes":uploads[0].size_bytes,
                "threadId":"bot-thread","itemId":"native-delivered-item",
                "imageDimensions":{"width":80,"height":150},
            }));
        }
        rt.state.next_read = 0.;
        pump(&mut rt, "delivered history", |s| s.messages[0].queue_status.is_none());
        settle(&mut rt);
        let verify = |rt: &Runtime<State>| {
            assert_eq!(slot(rt, &id), before);
            for (file, image) in rt.state.messages[0].photos.iter().zip(&decoded) {
                assert_eq!(rt.state.media.preview(file).map(|i| i.id()), Some(*image));
            }
            assert!(!rt.elements().iter().any(|e| e.text.as_deref() == Some("Loading image…")));
        };
        pump(&mut rt, "unrelated missing image", |_| {
            fixture.lock().unwrap().attachment_reads.iter().any(|url| url.ends_with("attachmentId=unrelated"))
        });
        let start = Instant::now();
        while !rt.accessibility_tree().nodes.iter().any(|(_, node)| {
            node.label() == Some("Pasted image.png, image unavailable. Open for details")
        }) {
            assert!(start.elapsed() < Duration::from_secs(3), "missing image must report its own failure");
            rt.frame(0.05);
            thread::sleep(Duration::from_millis(5));
        }
        verify(&rt);
        rt.state.switch_conversation(Page::Main);
        rt.state.switch_conversation(page.clone());
        settle(&mut rt);
        verify(&rt);
        pump(&mut rt, "navigation refresh", |s| !s.history_pending());
        settle(&mut rt);
        verify(&rt);
        assert!(!fixture.lock().unwrap().attachment_reads.iter().any(|url| {
            native_ids.iter().any(|id| url.ends_with(id))
        }));

        drop(release);
        press(&mut rt, &format!("entry/{id}/file/0"));
        assert!(rt.state.media.viewer.is_some());
        if let Ok(dir) = std::env::var("TOT_PROJECT_CHAT_SNAP_DIR") {
            workspace_view::chat_media::close_viewer(&mut rt.state);
            let dims = format!("{}x{}", size.0, size.1);
            let snap = |s: State, name: &str| {
                let spec = rune::AppSpec { fonts: APP_FONTS, families: APP_FAMILIES,
                    ..rune::AppSpec::new("Project chat fixture", size, || unreachable!(), view) };
                let path = format!("{dir}/{name}-{dims}.png");
                rune::App::new(spec).init(move || s)
                    .args(["--snap", &path, "--size", &dims, "--theme", "dark", "--settle"].map(String::from))
                    .try_run().unwrap();
            };
            let mut s = rt.state;
            s.catalog_error = None;
            s.messages[0].photos.truncate(2);
            s.catalog.activity_workers_current = Some(true);
            s.catalog.activity_workers = serde_json::from_value(json!([{
                "threadId":"worker-fixture","rootThreadId":"bot-thread","title":"Review the fixture"
            }])).unwrap();
            s.attachments.restore(page.clone(), uploads);
            snap(s, "sent-and-composer");
        }
    }
}

#[test]
fn mini_composer_keeps_recipient_and_annotation_together() {
    let fixture = Arc::new(std::sync::Mutex::new(AttachmentHost::default()));
    let mut s = state(&serve_attachment_host(fixture), false);
    s.next_read = f64::MAX;
    s.catalog = serde_json::from_value(json!({
        "projectBots": [{"id":"project-bot-1","name":"Taylor-0001","projectId":"taylor"}]
    })).unwrap();
    s.composer_commands.selected = workspace_view::composer_commands::Recipient::lookup(&s.catalog, "project-bot-1");
    s.editor = TextEdit::new("Can you fix these two issues?");
    let image = rune::clipboard::ClipboardImage::from_rgba(1, 1, &[239, 107, 0, 255]).unwrap();
    for comment in ["Shrink the video", "Tighten the header"] {
        s.attachments.add_annotation(Page::Main, image.png().to_vec(), comment, &s.host, None);
    }
    let mut rt = Runtime::new(s, view, (1400., 820.), Env::new(true, 1.));
    rt.on_key = Some(on_key);
    rt.poll = Some(poll);
    settle(&mut rt);
    pump(&mut rt, "annotations", |s| s.attachments.all_ready(&Page::Main));
    let first = rt.state.attachments.entries(&Page::Main)[0].id.clone();
    let draft = rt.state.composed_text().into_owned();
    rt.key(chord('e'));
    settle(&mut rt);
    let mut expand = chord('b');
    expand.mods.shift = true;
    rt.key(expand);
    settle(&mut rt);
    press(&mut rt, "work-area-mini-chat-toggle");
    for minimized in [false, true] {
        if minimized { press(&mut rt, "mini-chat-size"); }
        settle(&mut rt);
        assert_eq!(find(&rt, "transcript").is_none(), minimized);
        let [x, y, w, h] = find(&rt, "composer").unwrap();
        if minimized {
            let [_, top, _, height] = find(&rt, "mini-chat-header").unwrap();
            assert!(y - (top + height) >= 10., "composer touches the mini chat header");
        }
        for key in ["composer-recipient", &format!("draft-attachment/{first}"), "message", "send-button"] {
            let [left, top, width, height] = find(&rt, key).unwrap();
            assert!(left >= x && top >= y && left + width <= x + w && top + height <= y + h, "{key}");
        }
        assert_eq!(rt.state.composed_text(), draft);
    }
    press(&mut rt, &format!("remove-attachment/{first}"));
    settle(&mut rt);
    assert_eq!(rt.state.composed_text(), "Can you fix these two issues?\n\nAttachment 1 (Annotation.png): Tighten the header");
    press(&mut rt, "composer-recipient-clear");
    assert!(rt.state.composer_commands.selected.is_none());
    assert_eq!(rt.state.editor.text, "Can you fix these two issues?");
}

#[test]
fn annotation_png_and_comment_are_sent_once_with_the_draft() {
    let fixture = Arc::new(std::sync::Mutex::new(AttachmentHost::default()));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    let image = rune::clipboard::ClipboardImage::from_rgba(1, 1, &[239, 107, 0, 255]).unwrap();
    rt.state.editor = TextEdit::new("Existing draft");
    rt.state.browser.fixture_annotation(image.png().to_vec());
    pump(&mut rt, "annotation upload", |s| s.attachments.entries(&Page::Main).len() == 1
        && s.attachments.all_ready(&Page::Main));
    settle(&mut rt);
    assert_eq!(rt.state.editor.text, "Existing draft");
    assert!(find(&rt, "draft-attachments").is_some());
    assert!(fixture.lock().unwrap().sends.is_empty());
    let first = rt.state.attachments.entries(&Page::Main)[0].id.clone();
    let s = &mut rt.state;
    assert!(s.attachments.add_annotation(Page::Main, image.png().to_vec(), "Shrink the footer", &s.host, None).is_none());
    pump(&mut rt, "second annotation", |s| s.attachments.all_ready(&Page::Main));
    settle(&mut rt);
    assert_eq!(rt.state.composed_text(),
        "Existing draft\n\nAttachment 1 (Annotation.png): Check the heading\n\nAttachment 2 (Annotation.png): Shrink the footer");
    press(&mut rt, &format!("remove-attachment/{first}"));
    press(&mut rt, "send-button");
    pump(&mut rt, "annotation send", |s| !s.outbox.is_sending(&Page::Main));
    assert!(rt.state.attachments.entries(&Page::Main).is_empty());
    let host = fixture.lock().unwrap();
    assert_eq!(host.uploads.len(), 2);
    let (_, name, mime, bytes) = &host.uploads[0];
    assert_eq!((name.as_str(), mime.as_str()), ("Annotation.png", "image/png"));
    assert_eq!(bytes, image.png());
    assert_eq!(host.sends.len(), 1);
    assert_eq!(host.sends[0].1["photos"], json!(["photo-2"]));
    assert_eq!(host.sends[0].1["text"], "Existing draft\n\nAttachment 1 (Annotation.png): Shrink the footer");
}

#[test]
fn composer_clipboard_paste_stages_image_and_preserves_plain_text() {
    let (release_upload, hold_upload) = std::sync::mpsc::channel();
    let fixture = Arc::new(std::sync::Mutex::new(AttachmentHost {
        hold_upload: Some(hold_upload), fail_uploads: 1, ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    rt.update(|s, tx| {
        s.editor = TextEdit::new("pre-old-post");
        s.editor.anchor = 4;
        s.editor.focus = 7;
        tx.focus("message", false);
    });
    rt.frame(0.);
    let image = rune::clipboard::ClipboardImage::from_rgba(1, 1, &[10, 20, 30, 255]).unwrap();
    rt.paste_content(rune::ClipboardContent::new("new").with_image(image.clone()));
    rt.frame(0.);
    assert_eq!(rt.state.editor.text, "pre-new-post");
    assert_eq!(rt.state.attachments.entries(&Page::Main).len(), 1);
    let start = Instant::now();
    loop {
        rt.update(|_, tx| tx.request_poll());
        rt.frame(start.elapsed().as_secs_f64());
        if find(&rt, "draft-thumbnail").is_some() { break; }
        assert!(start.elapsed() < Duration::from_secs(5), "no local preview while the upload is blocked");
        thread::sleep(Duration::from_millis(2));
    }
    assert!(!rt.state.attachments.all_ready(&Page::Main));
    release_upload.send(()).unwrap();
    pump(&mut rt, "upload error", |s| s.attachments.entries(&Page::Main)[0].error().is_some());
    assert!(!rt.state.attachments.all_ready(&Page::Main));
    let id = rt.state.attachments.entries(&Page::Main)[0].id.clone();
    settle(&mut rt);
    rt.update(|_, tx| tx.focus(format!("retry-attachment/{id}"), true));
    rt.frame(0.);
    rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
    rt.frame(0.);
    pump(&mut rt, "retry acknowledgement", |s| s.attachments.all_ready(&Page::Main));
    assert!(find(&rt, "draft-thumbnail").is_some());
    let h = fixture.lock().unwrap();
    assert_eq!(h.uploads.len(), 2);
    for (_, name, mime, bytes) in &h.uploads {
        assert_eq!(name, "Pasted image.png");
        assert_eq!(mime, "image/png");
        assert_eq!(bytes, image.png());
    }
    assert!(h.attachment_reads.is_empty(), "the draft preview should not fetch the uploaded image");
}

#[test]
#[ignore = "timing fixture"]
fn composer_paste_preview_timings() {
    for (width, height) in [(800, 600), (1920, 1200)] {
        let mut seed = 43u32;
        let rgba: Vec<u8> = (0..width * height * 4).map(|i| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            if i % 4 == 3 { 255 } else { seed as u8 }
        }).collect();
        let image = rune::ClipboardImage::from_rgba(width, height, &rgba).unwrap();
        let fixture = Arc::new(std::sync::Mutex::new(AttachmentHost {
            reply_delay: Duration::from_millis(300), ..Default::default()
        }));
        let mut s = state(&serve_attachment_host(fixture.clone()), false);
        s.next_read = f64::MAX;
        s.next_history_read = f64::MAX;
        let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        rt.frame(0.);
        rt.update(|_, tx| tx.focus("message", false));
        rt.frame(0.);
        let content = rune::ClipboardContent::default().with_image(image.clone());
        let start = Instant::now();
        rt.paste_content(content);
        loop {
            rt.update(|_, tx| tx.request_poll());
            rt.frame(start.elapsed().as_secs_f64());
            if rt.elements().iter().any(|el| el.key.as_deref() == Some("draft-thumbnail")
                && !el.exiting && el.opacity > 0. && el.visible[2] > 0. && el.visible[3] > 0.) {
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(8), "no image in the composer");
            thread::sleep(Duration::from_millis(2));
        }
        let preview_ms = start.elapsed().as_millis();
        let uploading = !rt.state.attachments.all_ready(&Page::Main);
        pump(&mut rt, "upload acknowledgement", |s| s.attachments.all_ready(&Page::Main));
        let h = fixture.lock().unwrap();
        assert_eq!(h.uploads.len(), 1);
        assert_eq!(h.uploads[0].3, image.png());
        println!("{}", json!({"width":width,"height":height,"bytes":image.png().len(),
            "previewMs":preview_ms,"uploadingAtPreview":uploading,"thumbnailGets":h.attachment_reads.len()}));
    }
}

#[test]
fn composer_clipboard_paste_folds_exact_text_and_retries_as_a_draft_file() {
    use std::sync::{Arc, Mutex};
    for (page, size, route) in [
        (Page::Main, (1180., 760.), "/api/message"),
        (Page::Project("project".into()), (430., 740.), "/api/project-chat/photo-message"),
    ] {
        let fixture = Arc::new(Mutex::new(AttachmentHost { fail_uploads: 1, ..Default::default() }));
        let mut s = state(&serve_attachment_host(fixture.clone()), false);
        s.next_read = f64::MAX;
        s.page = page.clone();
        s.editor = TextEdit::new("before old after");
        let mut rt = Runtime::new(s, view, size, Env::new(false, 1.));
        rt.poll = Some(poll);
        settle(&mut rt);
        rt.update(|s, tx| {
            s.editor.set_selection(7, 10);
            tx.focus("message", false);
        });
        rt.frame(0.);
        // 32 KiB minus one byte stays inline, despite using more bytes than the draft's UTF-16 limit.
        let below = format!("{}a", "é".repeat(16_383));
        rt.paste(below.clone());
        rt.frame(0.);
        assert_eq!(rt.state.editor.text, format!("before {below} after"));
        assert!(rt.state.attachments.entries(&page).is_empty());
        rt.update(|s, tx| {
            s.editor = TextEdit::new("before old after");
            s.editor.set_selection(7, 10);
            tx.focus("message", false);
        });
        rt.frame(0.);
        let exact = format!("{}\r\n\t ", "é🙂".repeat(5_460) + "  é");
        assert_eq!(exact.len(), 32 * 1024);
        rt.paste(exact.clone());
        rt.frame(0.);
        assert_eq!(rt.state.editor.text, "before old after");
        assert_eq!(rt.state.editor.selected(), "old");
        let id = rt.state.attachments.entries(&page)[0].id.clone();
        pump(&mut rt, "failed text upload", |s| s.attachments.entries(&page)[0].error().is_some());
        assert!(!rt.state.send(), "failed upload must hold the whole message");
        settle(&mut rt);
        rt.update(|_, tx| tx.focus(format!("retry-attachment/{id}"), true));
        rt.frame(0.);
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        rt.frame(0.);
        pump(&mut rt, "retried text upload", |s| s.attachments.all_ready(&page));
        {
            let host = fixture.lock().unwrap();
            assert_eq!(host.uploads.len(), 2);
            for (_, name, mime, body) in &host.uploads {
                assert_eq!(name, "pasted-text.txt");
                assert_eq!(mime, "text/plain;charset=utf-8");
                assert_eq!(body, exact.as_bytes());
            }
        }
        rt.update(|_, tx| tx.focus("message", false));
        rt.frame(0.);
        rt.paste("x".repeat(crate::MAX_INLINE_MESSAGE_UNITS));
        rt.frame(0.);
        assert_eq!(rt.state.attachments.entries(&page)[1].name, "pasted-text-2.txt");
        pump(&mut rt, "second text upload", |s| s.attachments.all_ready(&page));
        settle(&mut rt);
        let removed = rt.state.attachments.entries(&page)[1].id.clone();
        press(&mut rt, &format!("remove-attachment/{removed}"));
        pump(&mut rt, "unused upload discard", |_| !fixture.lock().unwrap().discards.is_empty());
        assert_eq!(rt.state.attachments.entries(&page).len(), 1);
        rt.update(|s, tx| {
            s.editor.set_selection(7, 10);
            tx.focus("message", false);
        });
        rt.frame(0.);
        rt.paste("café");
        rt.frame(0.);
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        rt.frame(0.);
        pump(&mut rt, "send using existing draft attachment route", |_| !fixture.lock().unwrap().sends.is_empty());
        let host = fixture.lock().unwrap();
        assert_eq!(host.discards, ["photo-3"]);
        assert_eq!(host.sends[0].0, route);
        assert_eq!(host.sends[0].1["text"], "before café after");
        assert_eq!(host.sends[0].1["photos"], json!(["photo-2"]));
    }
}

#[test]
fn composer_clipboard_paste_cannot_upload_without_write_permission() {
    let fixture = std::sync::Arc::new(std::sync::Mutex::new(AttachmentHost::default()));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.can_chat = false;
    let mut rt = Runtime::new(s, view, (430., 740.), Env::new(true, 1.));
    settle(&mut rt);
    rt.paste("ü".repeat(20_000));
    settle(&mut rt);
    assert!(find(&rt, "message").is_none());
    assert!(rt.state.editor.text.is_empty());
    assert!(rt.state.attachments.entries(&Page::Main).is_empty());
    assert!(fixture.lock().unwrap().uploads.is_empty());
}

#[test]
fn composer_send_motion_stays_inside_the_composer_and_respects_reduce_motion() {
    for (page, size, dark) in [
        (Page::Main, (1180., 740.), true),
        (Page::Project("project".into()), (430., 740.), false),
    ] {
        for reduced in [false, true] {
            let mut s = state("http://127.0.0.1:1", false);
            s.page = page.clone();
            let mut rt = Runtime::new(s, view, size, Env::new(dark, 1.));
            rt.set_system_reduced_motion(reduced);
            settle(&mut rt);
            press(&mut rt, "message");
            let [x, y, w, h] = find(&rt, "composer").unwrap();
            let within = |rt: &Runtime<State>| {
                if let Some([left, top, width, height]) = find(rt, "composer-send-face") {
                    if let Some([mx, my, mw, mh]) = find(rt, "dictation-face") {
                        let hit = rt.element_at_with(mx + mw / 2., my + mh / 2., rune::Pick::new().interactive(true));
                        assert_eq!(hit.as_ref().and_then(|p| p.key()), Some("dictation-button"), "Send intercepted visible mic");
                    }
                    if let Some([mic_x, _, mic_w, _]) = find(rt, "dictation-face")
                        && let Some(send) = rt.elements().iter().find(|e| e.key.as_deref() == Some("send-button"))
                        && send.opacity > 0.03
                    {
                        assert!(mic_x + mic_w <= left + 0.5,
                            "{size:?} {reduced}: mic edge {} overlaps Send at {left}, opacity {}", mic_x + mic_w, send.opacity);
                    }
                    assert!(left >= x && left + width <= x + w + 0.5
                        && top >= y && top + height <= y + h + 0.5, "{size:?} {reduced}: {left} {top}");
                }
            };
            assert!(find(&rt, "send-button").is_none());
            rt.key(KeyEvent { key: Key::Text("a".into()), mods: Default::default() });
            rt.frame(0.);
            let first = find(&rt, "composer-send-face").unwrap();
            within(&rt);
            for _ in 0..18 {
                rt.frame(1. / 60.);
                within(&rt);
            }
            let last = find(&rt, "composer-send-face").unwrap();
            if reduced { assert_eq!(first, last); }
            else { assert!((1. ..=10.).contains(&(first[0] - last[0])), "{first:?} → {last:?}"); }
            rt.key(KeyEvent { key: Key::Backspace, mods: Default::default() });
            rt.frame(0.);
            for _ in 0..18 {
                within(&rt);
                assert!(rt.elements().iter().filter(|e| e.key.as_deref() == Some("send-button")).all(|e| e.exiting && e.inert));
                rt.frame(1. / 60.);
            }
            assert!(find(&rt, "send-button").is_none());
            for frames in [4, 3, 9, 2, 15, 18] {
                let key = if rt.state.editor.text.is_empty() { Key::Text("a".into()) } else { Key::Backspace };
                rt.key(KeyEvent { key, mods: Default::default() });
                for _ in 0..frames {
                    rt.frame(1. / 60.);
                    within(&rt);
                }
            }
            assert!(find(&rt, "send-button").is_none());
            assert!(rt.elements().iter().any(|e| e.focused && e.key.as_deref() == Some("message")));
        }
    }
}

#[test]
fn edit_after_a_failed_send_returns_its_files_to_the_draft() {
    let mut s = state("http://127.0.0.1:1", false);
    let file: transcript::Attachment =
        serde_json::from_value(json!({"id":"photo-9","name":"a.txt","mimeType":"text/plain","sizeBytes":3})).unwrap();
    s.attachments.restore(Page::Main, vec![file.clone()]);
    s.editor = TextEdit::new("With a file");
    assert!(s.send());
    let id = s.outbox.entries(&Page::Main)[0].id.clone();
    s.outbox.clear_in_flight(&Page::Main);
    s.outbox.apply_result(&Page::Main, &id, Err("offline".into()), &s.host.clone(), None);
    s.discard_failed_entry(Some(&id));
    assert_eq!(s.editor.text, "With a file");
    assert!(s.attachments.all_ready(&Page::Main));
    assert_eq!(s.attachments.take_ready(&Page::Main), vec![file]);
}

#[test]
fn send_reaches_the_host_while_background_reads_hold_every_shared_worker() {
    use std::io::Read;
    use std::sync::{Arc, Condvar, Mutex, mpsc};
    // Background reads park on this gate until the test opens it.
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let held = Arc::new(Mutex::new(0usize));
    let (posts_tx, posts) = mpsc::channel::<Value>();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    {
        let (gate, held) = (gate.clone(), held.clone());
        thread::spawn(move || {
            for conn in listener.incoming() {
                let Ok(mut conn) = conn else { continue };
                let (gate, held, posts_tx) = (gate.clone(), held.clone(), posts_tx.clone());
                thread::spawn(move || {
                    let mut reader = BufReader::new(conn.try_clone().unwrap());
                    let mut first = String::new();
                    reader.read_line(&mut first).unwrap();
                    let mut len = 0usize;
                    loop {
                        let mut line = String::new();
                        reader.read_line(&mut line).unwrap();
                        if line == "\r\n" || line.is_empty() {
                            break;
                        }
                        if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                            len = v.trim().parse().unwrap();
                        }
                    }
                    let mut body = vec![0; len];
                    reader.read_exact(&mut body).unwrap();
                    let reply = if first.starts_with("POST /api/message ") {
                        posts_tx.send(serde_json::from_slice(&body).unwrap()).unwrap();
                        r#"{"ok":true}"#
                    } else {
                        *held.lock().unwrap() += 1;
                        let (open, wake) = &*gate;
                        let mut open = open.lock().unwrap();
                        while !*open {
                            open = wake.wait(open).unwrap();
                        }
                        r#"{"messages":[]}"#
                    };
                    let _ = write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
                });
            }
        });
    }
    let mut s = state(&endpoint, false);
    // Fill every shared Latest worker with a read the host is holding.
    let reads: Vec<Latest<Result<Vec<Message>, String>>> = (0..6).map(|_| Latest::default()).collect();
    for read in &reads {
        let host = s.host.clone();
        read.request((), move |_| host.history(None, false));
    }
    let start = Instant::now();
    while *held.lock().unwrap() < 4 {
        assert!(start.elapsed() < Duration::from_secs(5), "reads never reached the host");
        thread::sleep(Duration::from_millis(5));
    }
    // The pool is saturated: one more background read can't even reach the host.
    thread::sleep(Duration::from_millis(200));
    let saturated = *held.lock().unwrap();

    s.editor = TextEdit::new("Ship it now");
    assert!(s.send());
    let id = s.outbox.entries(&Page::Main)[0].id.clone();
    let post = posts
        .recv_timeout(Duration::from_secs(3))
        .expect("the send waited behind background reads");
    assert_eq!((post["id"].as_str(), post["text"].as_str()), (Some(id.as_str()), Some("Ship it now")));
    assert_eq!(*held.lock().unwrap(), saturated, "background reads were still all held");
    // Its receipt wakes the app; the reads finish only once the host lets them.
    assert_eq!(s.outbox.wait_in_flight(&Page::Main), Some(Ok(())));
    let (open, wake) = &*gate;
    *open.lock().unwrap() = true;
    wake.notify_all();
    for read in &reads {
        let start = Instant::now();
        while read.is_pending() {
            assert!(start.elapsed() < Duration::from_secs(5));
            thread::sleep(Duration::from_millis(5));
        }
    }
}

#[test]
fn windowed_chat_selection_stays_with_the_reply_across_row_rebuilds() {
    for link in ["", " [Notes](https://github.com/example/tot/pull/117)"] {
        let mut s = state("http://127.0.0.1:1", false);
        s.history_loaded = true;
        s.transcript_windowed = Some(true);
        let message = |i: usize| serde_json::from_value(json!({
            "id": format!("selection-{i}"),
            "role": if i % 2 == 0 { "user" } else { "assistant" },
            "text": format!("Reply {i} keeps its selected text.{link}")
        })).unwrap();
        s.messages = (0..120).map(message).collect();
        let mut rt = Runtime::new(s, view, (1100., 735.), Env::new(true, 1.));
        settle(&mut rt);

        let body = if link.is_empty() { "Reply 117 keeps its selected text." } else { "Reply 117 keeps its selected text. Notes" };
        let row = "entry/selection-117";
        let target = rt.elements().into_iter().find(|el| {
            el.text.as_deref() == Some(body) && el.visible[3] > 1. && !el.exiting
        }).unwrap();
        let [x, y, _, h] = target.rect;
        let y = y + h / 2.;
        rt.pointer_move(x + 1., y);
        rt.pointer_down(x + 1., y);
        rt.frame(0.016);
        rt.pointer_move(x + 94., y);
        rt.frame(0.016);
        rt.pointer_up(x + 94., y);
        rt.frame(0.016);
        let selected = rt.selected_text().expect("drag selects the reply");
        assert!(selected.contains("117") && body.contains(&selected));
        let check = |rt: &Runtime<State>| {
            assert!(find(rt, row).is_some());
            assert_eq!(rt.selected_text().as_deref(), Some(selected.as_str()));
            assert!(rt.elements().iter().any(|el| !el.exiting && el.path == target.path
                && el.text.as_deref() == Some(body) && el.selected.as_deref() == Some(selected.as_str())));
        };
        check(&rt);
        rt.update(|s, _| { s.editor.insert("draft"); });
        settle(&mut rt);
        check(&rt);
        rt.update(|s, _| s.messages.last_mut().unwrap().text.push_str(" More."));
        rt.set_viewport((950., 735.), 1.);
        settle(&mut rt);
        check(&rt);
        rt.update(|s, _| s.older_messages.push(message(120)));
        settle(&mut rt);
        check(&rt);
        rt.update(|_, tx| tx.scroll_to_y("transcript", 0.));
        settle(&mut rt);
        assert!(find(&rt, row).is_none());
        assert_eq!(rt.selected_text().as_deref(), Some(selected.as_str()));
        rt.update(|_, tx| tx.scroll_to_y("transcript", 100_000.));
        settle(&mut rt);
        check(&rt);
    }
}

#[test]
fn long_chat_keeps_spaces_and_updates_the_transcript_while_typing() {
    const SENTENCE: &str = "Keep the reply on the right project and check the worker.";
    for n in [12, 120, 12, 120] {
        let mut s = state("http://127.0.0.1:1", false);
        s.history_loaded = true;
        s.messages = serde_json::from_value(json!((0..n).map(|i| json!({
            "id": format!("fixture-{i}"), "role": if i % 2 == 0 { "user" } else { "assistant" },
            "text": format!("Fixture {i} {SENTENCE}"),
        })).collect::<Vec<_>>())).unwrap();
        let mut rt = Runtime::new(s, view, (1100., 735.), Env::new(true, 1.));
        rt.frame(0.);
        rt.update(|_, tx| tx.focus("message", true));
        rt.frame(0.016);
        let mut elapsed = Vec::new();
        for ch in SENTENCE.chars() {
            let start = Instant::now();
            rt.key(rune::KeyEvent { key: rune::Key::Text(ch.to_string()), mods: Default::default() });
            rt.frame(0.016);
            elapsed.push(start.elapsed().as_secs_f64() * 1000.);
        }
        assert_eq!(rt.state.editor.text, SENTENCE);
        elapsed.sort_by(f64::total_cmp);
        println!("messages={n} median_ms={:.2} p95_ms={:.2} elements={}",
            elapsed[elapsed.len() / 2], elapsed[elapsed.len() * 95 / 100], rt.elements().len());
        rt.update(|state, _| state.messages.last_mut().unwrap().text = "Updated reply while typing.".into());
        rt.frame(0.016);
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Updated reply while typing.")));
        assert_eq!(rt.state.editor.text, SENTENCE);
    }
}

#[test]
fn composer_padding_clicks_focus_the_draft_without_moving_the_caret() {
    let mut s = state("http://127.0.0.1:1", false);
    s.editor = TextEdit::new("keep draft");
    s.editor.set_caret(4);
    let mut rt = Runtime::new(s, view, (1100., 735.), Env::new(true, 1.));
    rt.frame(0.);
    let [x, y, w, h] = find(&rt, "composer").unwrap();
    let [input_x, input_y, input_w, input_h] = find(&rt, "message").unwrap();
    for (px, py) in [(input_x + input_w / 2., y + 2.), (x + 2., y + h / 2.), (x + w - 2., y + h / 2.)] {
        assert!(px < input_x || px >= input_x + input_w || py < input_y || py >= input_y + input_h);
        rt.update(|_, tx| tx.blur());
        rt.frame(0.);
        assert!(!rt.state.editor.focused);
        rt.pointer_down(px, py);
        rt.pointer_up(px, py);
        rt.frame(0.);
        assert!(rt.state.editor.focused, "composer background at ({px}, {py}) did not focus the draft");
    }
    rt.key(KeyEvent { key: Key::Text(" the".into()), mods: Default::default() });
    rt.frame(0.);
    assert_eq!(rt.state.editor.text, "keep the draft");
}

#[test]
fn composer_grows_with_wrapping_and_preserves_draft_during_file_drag() {
    let mut rt = Runtime::new(state("http://127.0.0.1:1", false), view, (860., 700.), Env::new(true, 1.));
    settle(&mut rt);
    let single = find(&rt, "composer").unwrap();
    let controls_bottom = |rt: &Runtime<State>, [_, y, _, h]: [f32; 4]| {
        for key in ["attach-files", "send-button", "dictation-button"] {
            if let Some([_, by, _, bh]) = find(rt, key) {
                assert!((y + h - by - bh - 6.).abs() <= 1., "{key} must stay in the bottom corner");
            } else {
                assert_eq!(key, if rt.state.editor.text.is_empty() { "send-button" } else { "dictation-button" });
            }
        }
    };
    controls_bottom(&rt, single);
    press(&mut rt, "message");
    let words = "The second line must stay inside the composer. ".repeat(4);
    rt.key(KeyEvent { key: Key::Text(words.clone()), mods: Default::default() });
    settle(&mut rt);
    assert!(find(&rt, "composer").unwrap()[3] >= single[3] + 20.);
    controls_bottom(&rt, find(&rt, "composer").unwrap());
    rt.key(KeyEvent { key: Key::Enter, mods: rune::Mods { shift: true, ..Default::default() } });
    rt.frame(0.);
    assert!(rt.state.editor.text.ends_with('\n'));
    let draft = rt.state.editor.text.clone();
    let [x, y, w, h] = find(&rt, "composer").unwrap();
    rt.drag_files(vec!["photo.png".into(), "notes.txt".into()], Some((x + w/2., y + h/2.)));
    settle(&mut rt);
    assert!(find(&rt, "composer-file-drop-hint").is_some());
    rt.drag_files_leave();
    settle(&mut rt);
    assert!(find(&rt, "composer-file-drop-hint").is_none());
    assert_eq!(rt.state.editor.text, draft);
    rt.update(|s, _| s.editor = TextEdit::new(&"a pasted paragraph\n".repeat(50)));
    settle(&mut rt);
    let [_, cy, _, ch] = find(&rt, "composer").unwrap();
    let [_, vy, _, vh] = find(&rt, "composer-text-viewport").unwrap();
    controls_bottom(&rt, [0., cy, 0., ch]);
    assert!(vh <= 7. * 22.5 + 1. && vy >= cy && vy + vh <= cy + ch);
}

#[test]
fn desktop_unread_migration_survives_a_cache_reset_and_keeps_real_unread_replies() {
    use crate::startup_cache::{ReadReceiptStore, StartupCache};
    let root = std::env::temp_dir().join(format!("tot-read-receipts-{}", uuid::Uuid::new_v4()));
    let cache_root = root.join("cache");
    let data_root = root.join("data");
    let cache = StartupCache::in_root(&cache_root, "old-endpoint");
    let store = || ReadReceiptStore::in_root(&data_root, "pinned-host");
    let mut s = state("http://127.0.0.1:1", false);
    let with_replies = |main: &str| {
        let mut snapshot = catalog();
        snapshot.latest_reply_id = Some(main.into());
        snapshot.project_bots[0].latest_reply_id = Some("new-project".into());
        snapshot
    };
    cache.write_catalog(&serde_json::to_string(&with_replies("old-main")).unwrap());
    cache.write_receipts(&HashMap::from([("project".into(), "old-project".into())]));
    s.read_receipt_store = Some(store());
    s.restore_startup_cache(cache);
    assert!(!s.reply_is_unread("project", "new-project"), "cached head is not proof of unread");
    assert!(s.refreshed(Ok(with_replies("new-main"))));
    assert!(s.reply_is_unread("project", "new-project"), "migration keeps a real unread reply");
    assert!(s.reply_is_unread("main", "new-main"), "a reply since the cache is new");
    assert!(!s.reply_is_unread("main", "old-main"), "older untracked history is not replayed as new");

    store().record("main", "new-main").unwrap();
    store().record("project", "new-project").unwrap();
    std::fs::remove_dir_all(&cache_root).unwrap();
    let mut reopened = state("http://127.0.0.1:2", false);
    reopened.read_receipt_store = Some(store());
    reopened.restore_startup_cache(StartupCache::in_root(&cache_root, "new-endpoint"));
    assert!(reopened.refreshed(Ok(with_replies("new-main"))));
    assert!(!reopened.reply_is_unread("main", "new-main"));
    assert!(!reopened.reply_is_unread("project", "new-project"));
    assert_eq!(store().load().unwrap().len(), 2, "advancing one chat preserves other receipts");
    assert!(ReadReceiptStore::in_root(&data_root, "another-host").load().is_none());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn desktop_unread_starts_from_the_first_live_catalog_without_a_legacy_cache() {
    let root = std::env::temp_dir().join(format!("tot-read-receipts-{}", uuid::Uuid::new_v4()));
    let mut s = state("http://127.0.0.1:1", false);
    s.read_receipt_store = Some(crate::startup_cache::ReadReceiptStore::in_root(&root, "host"));
    let with_reply = |reply: &str| {
        let mut snapshot = catalog();
        snapshot.project_bots[0].latest_reply_id = Some(reply.into());
        snapshot
    };
    s.refreshed(Ok(with_reply("existing")));
    assert!(!s.reply_is_unread("project", "existing"));
    s.refreshed(Ok(with_reply("new")));
    assert!(s.reply_is_unread("project", "new"));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn unread_reply_requires_the_visible_thread_and_the_exact_loaded_response() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.latest_reply_id = Some("reply".into());
    s.history_loaded = true;
    s.messages = serde_json::from_value(json!([{"id":"reply","role":"assistant","text":"Done"}])).unwrap();
    s.show_flight_inspector = true;
    assert!(!s.mark_visible_reply_read());
    s.show_flight_inspector = false;
    s.away_from_latest = true;
    assert!(!s.mark_visible_reply_read());
    s.away_from_latest = false;
    s.messages[0].streaming = true;
    assert!(!s.mark_visible_reply_read());
    s.messages[0].streaming = false;
    assert!(!s.mark_visible_reply_read(), "no receipt before geometry");
    s.transcript_scroll.set(Some(TranscriptScroll { offset: 0., end: 0., moved_by_hand: false, reached_end_by_hand: false, request_earlier: false }));
    s.palette.open = true;
    assert!(!s.mark_visible_reply_read(), "the command palette covers the transcript");
    s.palette.open = false;
    assert!(s.mark_visible_reply_read());
    assert_eq!(s.read_receipts["main"], "reply");
    s.read_receipts.clear();
    s.embedded = true;
    s.phone_host = Some(crate::PhoneHost { visible: Box::new(|| false), open: Box::new(|_| {}), initial_page: 0 });
    assert!(!s.mark_visible_reply_read(), "a Swift sheet covers the conversation");
    s.phone_host = Some(crate::PhoneHost { visible: Box::new(|| true), open: Box::new(|_| {}), initial_page: 0 });
    assert!(s.mark_visible_reply_read());
    s.catalog.latest_reply_id = Some("another".into());
    assert!(!s.mark_visible_reply_read());
}

#[test]
fn opening_an_unread_chat_reveals_a_divider_before_its_first_unread_reply() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.latest_reply_id = Some("reply-39".into());
    s.read_receipts.insert("main".into(), "reply-10".into());
    s.history_loaded = true;
    s.messages = serde_json::from_value(json!((0..40).map(|i| json!({
        "role": "assistant", "id": format!("reply-{i}"), "text": format!("Reply {i}"),
    })).collect::<Vec<_>>())).unwrap();
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.frame(0.);
    assert!(find(&rt, "unread-divider").is_none(), "no divider before opening the unread chat");
    press(&mut rt, "main");
    rt.poll = Some(poll);
    settle(&mut rt);
    let [_, viewport_y, _, viewport_h] = find(&rt, "transcript").unwrap();
    let [_, line_y, _, line_h] = find(&rt, "unread-divider").unwrap();
    assert!(line_y >= viewport_y && line_y + line_h <= viewport_y + viewport_h);
    let [_, previous_y, _, previous_h] = find(&rt, "entry/reply-10").unwrap();
    let [_, first_y, ..] = find(&rt, "entry/reply-11").unwrap();
    assert!(previous_y + previous_h <= line_y && line_y + line_h <= first_y);
    assert_eq!(rt.state.read_receipts["main"], "reply-10", "opening at the divider does not mark the unread tail as seen");
    rt.update(|_, tx| tx.scroll_to_bottom_instant("transcript"));
    settle(&mut rt);
    assert_eq!(rt.state.read_receipts["main"], "reply-39");
    assert!(find(&rt, "unread-divider").is_some(), "the marker stays for this visit after the receipt advances");
}

fn numbered_replies(start: usize, end: usize) -> Vec<Message> {
    serde_json::from_value(json!((start..end).map(|i| json!({
        "role": "assistant", "id": format!("reply-{i}"), "text": format!("Reply {i}"),
    })).collect::<Vec<_>>())).unwrap()
}

#[test]
fn unread_opening_hides_a_cached_page_until_the_first_unread_reply_can_land() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.latest_reply_id = Some("reply-49".into());
    s.read_receipts.insert("main".into(), "reply-10".into());
    s.history_loaded = true;
    s.messages = numbered_replies(0, 40);
    s.open(Page::Main);
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.frame(0.);
    assert!(find(&rt, "entry/reply-39").is_none(), "stale history painted before the unread boundary was known");
}

#[test]
fn unread_worker_return_lands_on_the_first_unseen_reply() {
    let mut s = state("http://127.0.0.1:1", false);
    s.read_receipts.insert("worker:child".into(), "reply-10".into());
    s.open(Page::Worker { project: "project".into(), thread: "child".into() });
    s.worker_history.cancel();
    s.next_read = f64::MAX;
    s.recent_loaded(HistoryPage {
        earlier_conversation: None,
        messages: numbered_replies(0, 40), tracked_send: None, older: None,
    });
    let mut rt = Runtime::new(s, view, (390., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    let [_, viewport_y, _, _] = find(&rt, "transcript").unwrap();
    let [_, divider_y, _, divider_h] = find(&rt, "unread-divider").expect("worker has no unread divider");
    let [_, reply_y, ..] = find(&rt, "entry/reply-11").unwrap();
    assert!((0. ..= 32.).contains(&(divider_y - viewport_y)), "divider must land at the top");
    assert!(reply_y >= divider_y + divider_h);
    assert_eq!(rt.state.read_receipts["worker:child"], "reply-10");
}

#[test]
fn unread_worker_can_start_at_its_first_reply_after_a_read_handoff() {
    let mut s = state("http://127.0.0.1:1", false);
    let worker = Page::Worker { project: "project".into(), thread: "child".into() };
    s.page = worker.clone();
    s.history_loaded = true;
    let assignment = || serde_json::from_value(json!({
        "role": "agent", "id": "assignment", "text": "Review the panel.",
    })).unwrap();
    s.messages = vec![assignment()];
    s.transcript_scroll.set(Some(TranscriptScroll { offset: 0., end: 0., moved_by_hand: false, reached_end_by_hand: false, request_earlier: false }));
    assert!(s.mark_visible_reply_read());
    assert_eq!(s.read_receipts["worker:child"], "assignment");
    s.open(Page::Main);
    s.open(worker);
    s.worker_history.cancel();
    let mut messages = vec![assignment()];
    messages.extend(numbered_replies(0, 30));
    s.recent_loaded(HistoryPage { earlier_conversation: None, messages, tracked_send: None, older: None });
    s.history_error = None;
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (390., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    let [_, line, ..] = find(&rt, "unread-divider").unwrap();
    let [_, first, ..] = find(&rt, "entry/reply-0").unwrap();
    assert!(first > line && first - line < 50.);
    assert_eq!(rt.state.read_receipts["worker:child"], "assignment");
}

#[test]
fn unread_opening_waits_for_an_earlier_page_and_reveals_in_one_frame() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.latest_reply_id = Some("reply-49".into());
    s.read_receipts.insert("main".into(), "reply-10".into());
    s.next_read = f64::MAX;
    s.open(Page::Main);
    s.recent_loaded(HistoryPage {
        earlier_conversation: None,
        messages: numbered_replies(20, 50), tracked_send: None,
        older: Some(HistoryCursor::Main("earlier".into())),
    });
    let (release, wait) = std::sync::mpsc::channel();
    s.earlier.request((), move |_| {
        wait.recv().unwrap();
        Ok(HistoryPage { earlier_conversation: None, messages: numbered_replies(0, 20), older: None, tracked_send: None })
    });
    let mut rt = Runtime::new(s, view, (1120., 700.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    assert!(find(&rt, "transcript-opening").is_some());
    assert!(find(&rt, "entry/reply-20").is_none());
    assert_eq!(rt.state.read_receipts["main"], "reply-10");
    release.send(()).unwrap();
    pump(&mut rt, "unread boundary page", |s| s.transcript_opening.is_none());
    let [_, header_y, _, header_h] = find(&rt, "main-chat-profile").unwrap();
    let top = header_y + header_h;
    let [_, line, ..] = find(&rt, "unread-divider").unwrap();
    let [_, first, ..] = find(&rt, "entry/reply-11").unwrap();
    assert!((line - top - 16.).abs() < 2., "first visible frame landed at y={line}, profile ends at {top}");
    assert!(first > line && first - line < 50.);
    let separator = rt.elements().into_iter().find(|node| node.key.as_deref() == Some("unread-divider")).unwrap();
    assert_eq!((&*separator.role, separator.label.as_deref()), ("separator", Some("New messages")));
    assert_eq!(rt.state.read_receipts["main"], "reply-10");

    // The rows just before the divider now extend behind the floating identity.
    let [_, earlier_y, _, earlier_h] = find(&rt, "entry/reply-4").unwrap();
    assert!(earlier_y + earlier_h <= find(&rt, "transcript").unwrap()[1]);
    rt.update(|s, _| s.older_messages[4].text = "An earlier card now takes up more room.\n\n".repeat(14));
    settle(&mut rt);
    let after = find(&rt, "entry/reply-11").unwrap()[1];
    assert!((after - first).abs() <= 1., "growth above the viewport moved the first unread reply from {first} to {after}");
}

#[test]
fn unread_receipt_survives_an_unrelated_or_stale_page_and_a_concurrent_read() {
    let root = std::env::temp_dir().join(format!("tot-viewport-receipts-{}", uuid::Uuid::new_v4()));
    let store = || crate::startup_cache::ReadReceiptStore::in_root(&root, "fixture");
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog_loaded = true;
    s.history_loaded = true;
    s.read_receipt_store = Some(store());
    s.catalog.latest_reply_id = Some("reply-49".into());
    s.read_receipts = store().initialize(&HashMap::from([("main".into(), "reply-10".into())])).unwrap();
    s.open(Page::Main);
    s.messages = numbered_replies(25, 50);
    let mut tx = Tx::default();
    assert!(s.place_unread_divider());
    assert!(s.unread_visit.is_none(), "a disjoint window does not establish what is unread");
    assert!(s.land_transcript(&mut tx));
    s.transcript_scroll.set(Some(TranscriptScroll { offset: 100., end: 100., moved_by_hand: false, reached_end_by_hand: false, request_earlier: false }));
    assert!(!s.mark_visible_reply_read(), "unknown order must not overwrite the saved receipt");

    s.messages = numbered_replies(0, 50);
    store().record("main", "reply-55").unwrap();
    assert!(s.mark_visible_reply_read());
    assert_eq!(s.read_receipts["main"], "reply-55");
    assert_eq!(store().load().unwrap()["main"], "reply-55");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn unread_opening_reconnects_without_a_late_jump_after_timeout() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.latest_reply_id = Some("reply-39".into());
    s.read_receipts.insert("main".into(), "reply-10".into());
    s.history_loaded = true;
    s.next_read = f64::MAX;
    s.messages = numbered_replies(0, 30);
    s.open(Page::Main);
    s.transcript_opening.as_mut().unwrap().expires = Instant::now();
    let mut rt = Runtime::new(s, view, (1100., 700.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    assert!(find(&rt, "entry/reply-29").is_some());
    assert!(find(&rt, "unread-divider").is_none());
    assert_eq!(rt.state.read_receipts["main"], "reply-10");
    rt.update(|_, tx| tx.scroll_key_to("entry/reply-18", 40.));
    settle(&mut rt);
    let position = find(&rt, "entry/reply-18").unwrap()[1];
    rt.update(|s, _| {
        s.history_error = Some(HistoryNotice::Reconnecting);
    });
    settle(&mut rt);
    rt.update(|s, _| {
        s.recent_loaded(HistoryPage { earlier_conversation: None, messages: numbered_replies(0, 40), older: None, tracked_send: None });
        s.history_error = None;
    });
    settle(&mut rt);
    assert!((find(&rt, "entry/reply-18").unwrap()[1] - position).abs() <= 1.);
    assert_eq!(rt.state.read_receipts["main"], "reply-10");
}

#[test]
fn unread_opening_accepts_history_ahead_of_the_catalog() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.latest_reply_id = Some("reply-10".into());
    s.read_receipts.insert("main".into(), "reply-10".into());
    s.history_loaded = true;
    s.messages = numbered_replies(0, 40);
    s.next_read = f64::MAX;
    s.open(Page::Main);
    let mut rt = Runtime::new(s, view, (390., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    let [_, header_y, _, header_h] = find(&rt, "main-chat-profile").unwrap();
    let top = header_y + header_h;
    let [_, line, ..] = find(&rt, "unread-divider").unwrap();
    assert!((line - top - 16.).abs() < 2.);
    assert_eq!(rt.state.read_receipts["main"], "reply-10");
}

#[test]
fn unread_opening_without_a_boundary_restores_the_saved_offset_or_latest() {
    for saved in [Some(430.), None] {
        let mut s = state("http://127.0.0.1:1", false);
        s.catalog.latest_reply_id = Some("reply-39".into());
        s.transcript_opening = Some(TranscriptOpening::new(saved.map(|offset| TranscriptPosition { offset, row: None }), true));
        s.recent_loaded(HistoryPage { earlier_conversation: None, messages: numbered_replies(0, 40), older: None, tracked_send: None });
        s.next_read = f64::MAX;
        let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        settle(&mut rt);
        assert!(find(&rt, "unread-divider").is_none());
        let position = rt.state.transcript_scroll.get().unwrap();
        match saved {
            Some(y) => {
                assert!((position.offset - y).abs() < 1.);
                assert!(!rt.state.read_receipts.contains_key("main"));
            }
            None => {
                assert!(position.at_end());
                assert_eq!(rt.state.read_receipts["main"], "reply-39");
            }
        }
    }
}

#[test]
#[ignore]
fn unread_worker_native_snapshots() {
    let Ok(dir) = std::env::var("TOT_UNREAD_SNAP_DIR") else { return; };
    for (name, size, loaded) in [
        ("worker-loading-wide", "1120x734", false),
        ("worker-unread-wide", "1120x734", true),
        ("worker-unread-narrow", "390x734", true),
    ] {
        let mut s = state("http://127.0.0.1:1", false);
        s.open(Page::Worker { project: "project".into(), thread: "child".into() });
        s.worker_history.cancel();
        s.next_read = f64::MAX;
        s.read_receipts.insert("worker:child".into(), "reply-10".into());
        let (release, wait) = std::sync::mpsc::channel::<()>();
        if loaded {
            let mut rows = numbered_replies(0, 45);
            rows[11].text = "First unread reply. The transcript opened here without showing the latest message first.".into();
            rows[12].text = "This is the next reply. Scroll down to continue reading the thread.".into();
            s.recent_loaded(HistoryPage { earlier_conversation: None, messages: rows, older: None, tracked_send: None });
        } else {
            s.worker_history.request(move || {
                let _ = wait.recv();
                Ok(HistoryPage { earlier_conversation: None, messages: vec![], older: None, tracked_send: None })
            }, None);
        }
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS, families: crate::APP_FAMILIES, poll: Some(poll),
            ..rune::AppSpec::new("Unread worker fixture", (1120., 734.), || unreachable!(), view)
        };
        let out = format!("{dir}/{name}.png");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &out, "--size", size, "--theme", "dark", "--settle"].map(String::from))
            .try_run().unwrap();
        drop(release);
    }
}

#[test]
fn a_reply_you_are_watching_never_flashes_the_sidebar_unread_dot() {
    let mut s = state("http://127.0.0.1:1", false);
    s.history_loaded = true;
    s.catalog_loaded = true;
    s.read_receipts.insert("main".into(), "seen".into());
    s.catalog.latest_reply_id = Some("newest".into());
    s.messages = serde_json::from_value(json!([
        {"id":"seen","role":"assistant","text":"Earlier"},
        {"id":"newest","role":"assistant","text":"Just arrived"},
    ])).unwrap();
    s.transcript_scroll.set(Some(TranscriptScroll { offset: 0., end: 0., moved_by_hand: false, reached_end_by_hand: false, request_earlier: false }));
    assert!(s.reply_is_unread("main", "newest"), "not yet recorded as read");
    assert!(s.reading_latest("main"), "on screen at the newest message");
    assert!(!s.reading_latest("project"), "only the open conversation");
    s.away_from_latest = true;
    assert!(!s.reading_latest("main"), "reading back up: the dot is honest");
    s.away_from_latest = false;
    s.window_focused = false;
    assert!(!s.reading_latest("main"), "another window has focus");
}

#[test]
fn the_jump_pill_says_new_messages_when_replies_arrive_below() {
    let mut s = state("http://127.0.0.1:1", false);
    s.history_loaded = true;
    s.messages = (0..40)
        .map(|i| serde_json::from_value(json!({"id":format!("r{i}"),"role":"assistant","text":format!("Reply {i}\n\nwith a second paragraph")})).unwrap())
        .collect();
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    for _ in 0..3 { rt.frame(0.); }
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    for _ in 0..10 {
        rt.wheel(x + w / 2., y + h / 2., 200.);
        rt.frame(1. / 60.);
    }
    for _ in 0..30 { rt.frame(1. / 60.); }
    let pill = |rt: &Runtime<State>| rt.elements().iter()
        .find(|e| e.key.as_deref() == Some("jump-latest")).and_then(|e| e.label.clone());
    assert!(rt.state.away_from_latest);
    assert_eq!(pill(&rt).as_deref(), Some("Jump to latest"));
    rt.state.unread_visit = Some(UnreadVisit::Placed { before: "r39".into(), live: true });
    rt.invalidate();
    rt.frame(1. / 60.);
    assert_eq!(pill(&rt).as_deref(), Some("New messages"));
    assert!(rt.state.unread_divider_below(), "the first new message is below the rows being read");
    let top = workspace_view::entry_key(&rt.state.messages[39], 39);
    rt.state.transcript_row.replace(Some((top, 0.)));
    assert!(!rt.state.unread_divider_below(), "already reading the first new message");
}

#[test]
fn a_reply_in_an_open_chat_keeps_its_divider_until_the_composer_is_active() {
    let mut s = state("http://127.0.0.1:1", false);
    s.history_loaded = true;
    s.read_receipts.insert("main".into(), "seen".into());
    s.catalog.latest_reply_id = Some("newest".into());
    s.messages = serde_json::from_value(json!([
        {"id":"seen","role":"assistant","text":"Earlier"},
        {"id":"first","role":"assistant","text":"First unread"},
        {"id":"newest","role":"assistant","text":"Newer reply"},
    ])).unwrap();
    s.capture_live_unread(Some("seen".into()));
    assert!(s.place_unread_divider());
    assert!(matches!(s.unread_visit, Some(UnreadVisit::Placed { ref before, live: true }) if before == "first"));
    assert!(!s.clear_live_unread_if_active());
    s.editor.focused = true;
    s.window_focused = false;
    assert!(!s.clear_live_unread_if_active());
    s.window_focused = true;
    assert!(s.clear_live_unread_if_active());
    assert!(s.unread_visit.is_none());
}

#[test]
fn unread_project_divider_resolves_delivery_ids_when_history_arrives() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog.project_bots[0].latest_reply_id = Some("delivery-newest".into());
    s.read_receipts.insert("project".into(), "delivery-seen".into());
    s.open(Page::Project("project".into()));
    assert!(matches!(s.unread_visit, Some(UnreadVisit::Waiting { .. })));
    s.recent_loaded(HistoryPage {
        earlier_conversation: None,
        tracked_send: None,
        older: None,
        messages: serde_json::from_value(json!([
            {"id":"item-1","deliveryId":"delivery-seen","role":"assistant","text":"Previously seen"},
            {"id":"item-2","role":"user","text":"My prompt"},
            {"id":"item-3","deliveryId":"delivery-first","role":"assistant","text":"First unread"},
            {"id":"item-4","deliveryId":"delivery-newest","role":"assistant","text":"Newest"},
        ])).unwrap(),
    });
    assert!(s.place_unread_divider());
    assert!(matches!(s.unread_visit, Some(UnreadVisit::Placed { ref before, .. }) if before == "item-3"));
    s.open(Page::Main);
    assert!(s.unread_visit.is_none(), "the divider belongs only to the conversation just opened");
}

#[cfg(not(target_os = "ios"))]
#[test]
fn empty_main_composer_offers_dictation() {
    for width in [390., 1280.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Main;
        let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
        rt.frame(0.);
        let elements = rt.elements();
        let find = |key: &str| elements.iter().find(|e| e.key.as_deref() == Some(key)).unwrap();
        assert_eq!(find("dictation-button").label.as_deref(), Some("Dictate message"));
    }
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Main;
    s.editor = TextEdit::new("Typed instead");
    let mut rt = Runtime::new(s, view, (1280., 800.), Env::new(true, 1.));
    rt.frame(0.);
    let elements = rt.elements();
    let send = elements.iter().find(|e| e.key.as_deref() == Some("send-button")).unwrap();
    assert_eq!(send.label.as_deref(), Some("Send message"));
}

#[test]
fn team_working_row_gives_its_title_room_and_keeps_actions_in_the_worker() {
    for width in [390., 900., 1180.] {
        let mut s = timed(state("http://127.0.0.1:1", false));
        s.page = Page::Project("project".into());
        s.show_team = true;
        s.can_operate = true;
        let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
        settle(&mut rt);
        let card = find(&rt, "team/child").unwrap();
        let title = find(&rt, "team-title/child").unwrap();
        let spinner = find(&rt, "team-working/child").unwrap();
        let time = find(&rt, "elapsed/child").unwrap();
        assert!((spinner[1] - title[1]).abs() <= 1., "{width}: spinner must align to the top of the title");
        assert!((spinner[0] - (title[0] + title[2]) - 4.).abs() <= 1., "{width}: title should fill up to the spinner");
        assert!((card[0] + card[2] - spinner[0] - spinner[2] - 10.).abs() <= 2., "{width}: spinner must sit at the right edge");
        assert!(time[1] >= title[1] + title[3], "{width}: timer overlaps title");
        assert!((card[0] + card[2] - time[0] - time[2] - 10.).abs() <= 2., "{width}: {card:?} {time:?}");
        assert!(find(&rt, "team-stop/child").is_none());
        assert!(find(&rt, "team-delete/child").is_none());
        press(&mut rt, "team/child");
        settle(&mut rt);
        assert!(find(&rt, "worker-header-delete").is_some());
    }
}

#[test]
fn local_host_startup_retries_and_opens_chat_in_the_same_runtime() {
    use std::sync::{Arc, atomic::{AtomicUsize, Ordering}, mpsc};

    let mut state = state("http://127.0.0.1:1", false);
    let calls = AtomicUsize::new(0);
    state.local_startup = Some(local_startup::Startup::new(move || {
        if calls.fetch_add(1, Ordering::Relaxed) == 0 {
            Err("Host not ready".into())
        } else {
            Ok(())
        }
    }));
    let (send, wakes) = mpsc::channel();
    let mut rt = Runtime::new(state, view, (620., 520.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    assert!(find(&rt, "local-host-startup").is_some());
    assert!(find(&rt, "message").is_none());
    let startup = rt.state.local_startup.as_mut().unwrap();
    startup.start();
    startup.set_waker(Arc::new(move || { let _ = send.send(()); }));
    wakes.recv_timeout(Duration::from_secs(5)).unwrap();
    rt.frame(0.1);
    assert!(find(&rt, "retry-local-host").is_some());
    assert!(find(&rt, "message").is_none());

    press(&mut rt, "retry-local-host");
    for now in [0.2, 0.3] {
        wakes.recv_timeout(Duration::from_secs(5)).unwrap();
        rt.frame(now);
        if rt.state.local_startup.is_none() {
            break;
        }
    }
    assert!(rt.state.local_startup.is_none());
    settle(&mut rt);
    assert!(find(&rt, "local-host-startup").is_none());
    assert!(find(&rt, "message").is_some());
}

/// Every opaque icon whose laid-out side is a whole number of device pixels, with the side its
/// drawing covers this frame. A moving icon draws through a padded, filtered quad, so its ink is
/// the quad less the one-texel border on each side.
fn icon_ink(rt: &Runtime<State>, scale: f32) -> Vec<(String, f32, f32)> {
    let glyphs: Vec<_> = rt.instances.iter().filter(|i| i.params[1] == rune::render::KIND_GLYPH).collect();
    rt.elements().into_iter()
        .filter(|e| e.role == "icon" && !e.exiting && e.opacity * e.layer_opacity > 0.99)
        .filter_map(|e| {
            let [x, y, w, h] = e.rect;
            let side = w.min(h) * scale;
            if (side - side.round()).abs() > 1e-3 { return None; }
            let centre = [(x + w / 2.) * scale, (y + h / 2.) * scale];
            let quad = glyphs.iter().find(|i| {
                (i.rect[0] + i.rect[2] / 2. - centre[0]).abs() <= 1.
                    && (i.rect[1] + i.rect[3] / 2. - centre[1]).abs() <= 1.
                    && (i.rect[2] - side).abs() <= 3.
            })?;
            let ink = if quad.uv[2] > 0. { quad.rect[2] * (quad.uv[2] - 2.) / quad.uv[2] } else { quad.rect[2] };
            Some((e.path, side, ink))
        })
        .collect()
}

#[test]
fn chrome_icons_keep_their_size_while_the_sidebar_and_work_area_move() {
    // A centred icon with a half-point gap (17 in a 32 pt toggle) drew a pixel smaller for the
    // whole glide at 1x and grew back as it landed.
    for scale in [1., 2.] {
        let mut rt = Runtime::new(many_projects(30), view, (1180., 760.), Env::new(false, scale));
        rt.on_key = Some(on_key);
        rt.poll = Some(|s: &mut State, now, tx| s.work_area_state.reveal.poll(s.work_area, now, tx));
        settle(&mut rt);
        let mut checked = std::collections::BTreeSet::new();
        let mut failed = std::collections::BTreeMap::new();
        let mut watch = |rt: &mut Runtime<State>, label: &str, frames: usize| {
            for frame in 0..frames {
                rt.frame(1. / 60.);
                for (path, side, ink) in icon_ink(rt, scale) {
                    if (ink - side).abs() >= 0.01 {
                        failed.entry(path.clone()).or_insert(format!("{label} frame {frame}: {ink} px for {side} px"));
                    }
                    checked.insert(path);
                }
            }
        };
        for label in ["sidebar close", "sidebar open"] {
            press(&mut rt, "sidebar-toggle");
            watch(&mut rt, label, 45);
        }
        press(&mut rt, "sidebar-toggle");
        watch(&mut rt, "sidebar close, interrupted", 5);
        press(&mut rt, "sidebar-toggle");
        watch(&mut rt, "sidebar reversal", 45);
        for label in ["Work area open", "Work area close"] {
            rt.key(chord('e'));
            watch(&mut rt, label, 45);
        }
        rt.key(chord('e'));
        watch(&mut rt, "Work area open, interrupted", 5);
        rt.key(chord('e'));
        watch(&mut rt, "Work area reversal", 45);
        rt.key(chord('e'));
        watch(&mut rt, "Work area open beside the sidebar", 45);
        press(&mut rt, "sidebar-toggle");
        watch(&mut rt, "sidebar close beside the Work area", 45);
        press(&mut rt, "sidebar-toggle");
        watch(&mut rt, "sidebar open beside the Work area", 45);
        assert!(failed.is_empty(), "{scale}x: icons changed size while moving: {failed:#?}");
        assert!(checked.iter().any(|path| path.contains("sidebar-toggle")), "{scale}x: the toggle was measured: {checked:?}");
        assert!(checked.iter().any(|path| path.contains("chrome-actions")), "{scale}x: the chrome actions were measured: {checked:?}");
        assert!(checked.iter().any(|path| path.contains("work-area")), "{scale}x: the Work area controls were measured: {checked:?}");
    }
}

fn press_link(rt: &mut Runtime<State>, url: &str) {
    let link = rt.elements().into_iter()
        .find(|e| e.role == "link" && e.key.as_deref() == Some(url))
        .unwrap_or_else(|| panic!("no link for {url}"));
    let [x, y, w, h] = link.rect;
    rt.pointer_down(x + w / 2., y + h / 2.);
    rt.pointer_up(x + w / 2., y + h / 2.);
    settle(rt);
}

#[test]
fn chat_web_links_open_in_the_work_area_browser_and_keep_the_conversation() {
    let pages = [
        Page::Main,
        Page::Project("project".into()),
        Page::Persona { id: "editor".into(), thread: None },
    ];
    for page in pages {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = page.clone();
        s.next_read = f64::MAX;
        s.messages = vec![serde_json::from_value(json!({
            "id": "reply", "role": "assistant",
            "text": "Read [the guide](https://example.com/guide?a=1) or https://example.org/notes"
        })).unwrap()];
        s.editor = TextEdit::new("keep this draft");
        let mut rt = Runtime::new(s, view, (1260., 800.), Env::new(true, 1.));
        settle(&mut rt);
        assert!(!rt.state.work_area);
        for url in ["https://example.com/guide?a=1", "https://example.org/notes"] {
            press_link(&mut rt, url);
            assert!(rt.state.work_area, "{page:?}: link must open the Work area");
            assert!(rt.state.work_area_state.is_browser_visible(), "{page:?}: browser tab must be active");
            // The app poll turns this queued URL into a new browser page.
            assert_eq!(rt.state.work_area_state.take_open_url().as_deref(), Some(url), "{page:?}");
            assert_eq!(rt.state.page, page, "the conversation stays open beside the browser");
            assert_eq!(rt.state.editor.text, "keep this draft");
        }
    }
}

#[test]
fn chat_html_link_click_opens_browser_from_host_document() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut s = state(&format!("http://{}", listener.local_addr().unwrap()), false);
    s.next_read = f64::MAX;
    s.messages = vec![serde_json::from_value(json!({
        "id": "reply", "role": "assistant", "text": "Open [this local file](/workspace/page.html)"
    })).unwrap()];
    thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&stream);
        let mut request = String::new();
        reader.read_line(&mut request).unwrap();
        assert!(request.starts_with("GET /api/workbench/chat-html?path=%2Fworkspace%2Fpage.html "), "{request}");
        for line in reader.lines() {
            if line.unwrap().is_empty() { break; }
        }
        let body = r#""<p>Preview</p>""#;
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
    });
    let mut rt = Runtime::new(s, view, (1260., 800.), Env::new(true, 1.));
    settle(&mut rt);
    press_link(&mut rt, "/workspace/page.html");
    let start = Instant::now();
    while !rt.state.work_area {
        assert!(start.elapsed() < Duration::from_secs(4), "{:?}", rt.state.attachment_note);
        workspace_view::chat_media::poll(&mut rt.state);
        thread::sleep(Duration::from_millis(5));
    }
    assert!(rt.state.work_area_state.is_browser_visible());
    assert!(rt.state.work_area_state.take_open_url().is_none());
}

#[test]
fn chat_html_links_use_host_preview_only_on_desktop() {
    let mut desktop = state("http://127.0.0.1:1", false);
    let mut phone = state("http://127.0.0.1:1", true);
    for path in ["/workspace/page.html", "file:///workspace/My%20Page.HTM#top"] {
        assert_eq!(desktop.route_chat_link(path), ChatLink::InApp);
        assert_eq!(phone.route_chat_link(path), ChatLink::Blocked);
    }
    assert_eq!(desktop.route_chat_link("//example.com/page.html"), ChatLink::Blocked);
    assert!(desktop.work_area_state.take_open_url().is_none());
}

#[test]
fn chat_links_block_unsafe_schemes_and_keep_the_phone_handoff() {
    let mut s = state("http://127.0.0.1:1", false);
    for url in ["javascript:alert(1)", "file:///etc/passwd", "about:blank", "tot://project/x", "https://", "mailto:a@b.c"] {
        assert_eq!(s.route_chat_link(url), ChatLink::Blocked, "{url}");
    }
    assert!(!s.work_area && s.work_area_state.take_open_url().is_none());
    assert_eq!(s.route_chat_link(" https://example.com/x "), ChatLink::InApp);
    assert_eq!(s.work_area_state.take_open_url().as_deref(), Some("https://example.com/x"));

    let mut phone = state("http://127.0.0.1:1", true);
    assert_eq!(phone.route_chat_link("https://example.com/x"), ChatLink::System("https://example.com/x".into()));
    assert_eq!(phone.route_chat_link("javascript:alert(1)"), ChatLink::Blocked);
    assert!(!phone.work_area && phone.work_area_state.take_open_url().is_none());
}

#[test]
fn worker_history_states_are_distinct_from_the_run_status() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    let (release, wait) = std::sync::mpsc::channel::<()>();
    s.history.request((), move |_| {
        let _ = wait.recv();
        Ok(HistoryPage { earlier_conversation: None, tracked_send: None, messages: vec![], older: None })
    });
    let mut rt = Runtime::new(s, view, (1180., 700.), Env::new(true, 1.));
    settle(&mut rt);
    let loading = find(&rt, "worker-history-loading").is_some();
    drop(release);
    assert!(loading, "Working alone does not say whether the transcript is loading");
    rt.state.history.cancel();
    rt.state.recent_loaded(HistoryPage { earlier_conversation: None, tracked_send: None, messages: vec![], older: None });
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "worker-history-empty").is_some());
    assert!(find(&rt, "worker-history-loading").is_none());

    rt.state.recent_loaded(HistoryPage {
        earlier_conversation: None,
        tracked_send: None, messages: vec![reply("cached")], older: None,
    });
    rt.state.history_error = Some(HistoryNotice::Reconnecting);
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "entry/cached").is_some());
    assert!(find(&rt, "history-reconnecting").is_some());
    assert!(find(&rt, "worker-history-empty").is_none());
}

#[test]
fn worker_history_older_access_loss_clears_visible_and_cached_history() {
    let endpoint = serve_attachment_host(std::sync::Arc::new(std::sync::Mutex::new(AttachmentHost {
        history_access_denied: true, ..Default::default()
    })));
    let mut s = state(&endpoint, false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.next_read = f64::MAX;
    s.recent_loaded(HistoryPage {
        earlier_conversation: Some(reply("earlier-context")), tracked_send: None,
        messages: vec![reply("visible")], older: Some(HistoryCursor::Thread(50)),
    });
    s.load_earlier();
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "worker paging denial", |s| matches!(s.history_error, Some(HistoryNotice::Failed(_))));
    assert!(rt.state.messages.is_empty());
    assert!(rt.state.worker_earlier_conversation.is_none());
    assert!(rt.state.older.is_none());
    assert!(find(&rt, "entry/visible").is_none());
    assert!(find(&rt, "worker-history-context").is_none());
}

#[test]
fn worker_history_reconciles_stream_updates_and_window_jumps() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.older_messages = vec![reply("older")];
    s.messages = vec![reply("prefix"), reply("shared"), reply("rolled-back")];
    s.older = Some(HistoryCursor::Thread(5));

    let mut streaming = reply("shared");
    streaming.streaming = true;
    streaming.text = "a".repeat(10_000);
    assert!(s.recent_loaded(HistoryPage {
        earlier_conversation: None,
        tracked_send: None, messages: vec![streaming, reply("new")], older: Some(HistoryCursor::Thread(10)),
    }));
    assert_eq!(s.messages.iter().map(|m| m.id.as_deref().unwrap()).collect::<Vec<_>>(), ["prefix", "shared", "new"]);
    assert_eq!(s.messages[1].text.len(), 10_000);
    assert!(s.messages[1].streaming);
    assert_eq!(s.older, Some(HistoryCursor::Thread(5)));

    s.worker_history_cached = true;
    assert!(s.recent_loaded(HistoryPage {
        earlier_conversation: None,
        tracked_send: None, messages: vec![reply("after a burst")], older: Some(HistoryCursor::Thread(200)),
    }));
    assert!(!s.worker_history_cached);
    assert!(s.older_messages.is_empty(), "disjoint windows must not silently join");
    assert_eq!(s.older, Some(HistoryCursor::Thread(200)));
    assert_eq!(s.messages[0].id.as_deref(), Some("after a burst"));
}

#[test]
fn project_chat_opens_while_background_reads_are_held() {
    use std::sync::{Arc, Mutex, mpsc};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        worker_history: vec![json!({
            "type":"assistant_message", "itemId":"project-reply", "text":"The project is ready.",
        })],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture);
    let (started, starts) = mpsc::channel();
    let blockers: Vec<_> = (0..4).map(|_| {
        let read = Latest::default();
        let (release, held) = mpsc::channel::<()>();
        let started = started.clone();
        read.request((), move |_| { started.send(()).unwrap(); let _ = held.recv(); });
        (read, release)
    }).collect();
    for _ in 0..4 { starts.recv_timeout(Duration::from_secs(4)).unwrap(); }
    let mut s = state(&endpoint, false);
    s.catalog_loaded = true;
    s.catalog.activity_workers_current = Some(false);
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    let start = Instant::now();
    rt.state.switch_conversation(Page::Project("project".into()));
    rt.state.next_read = f64::MAX;
    let mut visible = false;
    while start.elapsed() < Duration::from_millis(750) {
        rt.invalidate();
        rt.frame(0.);
        if find(&rt, "entry/project-reply").is_some() { visible = true; break; }
        thread::sleep(Duration::from_millis(5));
    }
    let edit = find(&rt, "composer");
    let status = rt.elements().iter().any(|e| e.key.as_deref() == Some("project-workers-indicator") && e.text.as_deref() == Some("Worker status unavailable"));
    drop(blockers);
    eprintln!("project chat visible={visible}, elapsed={} ms, composer={}, worker status pending={status}",
        start.elapsed().as_millis(), edit.is_some());
    assert!(visible && edit.is_some() && status, "history must not wait for background reads or worker status");
}

#[test]
fn project_settled_catalog_is_foreground_and_keeps_only_exact_scoped_rows() {
    use std::sync::{Arc, Mutex, mpsc};
    let response = json!({
        "environmentId":"env",
        "activityWorkersCurrent":true,
        "activityWorkers":[],
        "projectBots":[{
            "id":"project","projectId":"repo","threadId":"bot-thread","name":"Calendar",
            "settledWorkers":[{"threadId":"saved","title":"Saved review"}]
        },{
            "id":"other","projectId":"other-repo","threadId":"other-thread","name":"Notes"
        }],
    });
    let fixture = Arc::new(Mutex::new(AttachmentHost { catalog: Some(response.clone()), ..Default::default() }));
    let (started, starts) = mpsc::channel();
    let blockers: Vec<_> = (0..4).map(|_| {
        let read = Latest::default();
        let (release, held) = mpsc::channel::<()>();
        let started = started.clone();
        read.request((), move |_| { started.send(()).unwrap(); let _ = held.recv(); });
        (read, release)
    }).collect();
    for _ in 0..4 { starts.recv_timeout(Duration::from_secs(4)).unwrap(); }
    let mut s = state(&serve_attachment_host(fixture), false);
    let start = Instant::now();
    s.open(Page::Project("project".into()));
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.state.next_read = f64::MAX;
    pump(&mut rt, "scoped settled inventory", |s| s.catalog_loaded);
    eprintln!("settled inventory arrived with four background slots held in {} ms", start.elapsed().as_millis());
    drop(blockers);
    assert_eq!(rt.state.catalog.project_bots[0].settled_workers()[0].thread_id, "saved");
    assert!(rt.state.catalog.project_bots[1].settled_workers().is_empty());

    let mut partial = response.clone();
    partial["projectBots"][0]["settledWorkers"] = Value::Null;
    rt.state.refreshed(Ok(serde_json::from_value(partial.clone()).unwrap()));
    assert_eq!(rt.state.catalog.project_bots[0].settled_workers()[0].thread_id, "saved");
    let mut same_environment_empty = partial.clone();
    same_environment_empty["projectBots"][0]["settledWorkers"] = json!([]);
    rt.state.refreshed(Ok(serde_json::from_value(same_environment_empty).unwrap()));
    assert!(rt.state.catalog.project_bots[0].settled_workers().is_empty());
    rt.state.refreshed(Ok(serde_json::from_value(response).unwrap()));
    partial["environmentId"] = json!("replacement");
    rt.state.refreshed(Ok(serde_json::from_value(partial).unwrap()));
    assert!(rt.state.catalog.project_bots[0].settled_workers().is_empty());
}

#[test]
fn finished_workers_survive_a_dropped_refresh_but_not_a_clear_or_environment_switch() {
    let mut s = state("http://127.0.0.1:1", false);
    let read = |env: &str, revision: &str, settled: Value| -> Result<Catalog, String> {
        Ok(serde_json::from_value(json!({
            "environmentId":env, "activityWorkersCurrent":true, "workerRevision":revision.repeat(64),
            "projectBots":[{"id":"project","projectId":"repo","threadId":"lead","name":"Calendar","settledWorkers":settled}]
        })).unwrap())
    };
    let held = |s: &State| s.catalog.project_bots[0].settled_workers.clone();
    s.refreshed(read("env", "a", json!([{"threadId":"saved","title":"Saved review"}])));
    let first = held(&s).unwrap();

    // The rows stay up while the host is away, and the next update reuses them.
    assert!(s.refreshed(Err("connection lost".into())));
    assert!(std::sync::Arc::ptr_eq(&first, &held(&s).unwrap()));
    assert!(s.refreshed(read("env", "b", Value::Null)), "the connection error clears");
    assert!(std::sync::Arc::ptr_eq(&first, &held(&s).unwrap()));
    assert!(!s.refreshed(read("env", "b", Value::Null)), "nothing changed");

    // New rows replace shared ones and still repaint.
    assert!(s.refreshed(read("env", "c", json!([{"threadId":"saved","title":"Renamed review"}]))));
    assert_eq!(held(&s).unwrap()[0].title, "Renamed review");
    assert_eq!(first[0].title, "Saved review");

    // A clear is not undone by later updates that omit the rows.
    assert!(s.refreshed(read("env", "d", json!([]))));
    s.refreshed(Err("connection lost".into()));
    s.refreshed(read("env", "d", Value::Null));
    assert!(held(&s).is_some_and(|rows| rows.is_empty()));

    // Switching away and back brings nothing over, so the host is asked for the rows again.
    s.refreshed(read("env", "a", json!([{"threadId":"saved","title":"Saved review"}])));
    s.refreshed(read("other", "a", Value::Null));
    assert!(held(&s).is_none());
    s.refreshed(read("env", "a", Value::Null));
    assert!(held(&s).is_none());
    assert_eq!(s.catalog.resumable_worker_revision(), None);
}

#[test]
fn worker_history_revisit_shows_read_cache_while_refresh_preserves_unread() {
    use std::sync::{Arc, Mutex, mpsc};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        worker_history: vec![json!({
            "type":"assistant_message", "itemId":"seen", "text":"A previously read response.",
        })],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.catalog_loaded = true;
    let page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.switch_conversation(page.clone());
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    pump(&mut rt, "initial worker history", |s| s.history_loaded);
    settle(&mut rt);
    rt.state.read_receipts.insert("worker:child".into(), "seen".into());
    rt.state.switch_conversation(Page::Main);
    let (release, held) = mpsc::channel();
    fixture.lock().unwrap().stall_history = Some(held);
    rt.update(|s, tx| { s.switch_conversation(page); tx.request_poll(); });
    settle(&mut rt);
    let visible = find(&rt, "entry/seen").is_some();
    eprintln!("cached worker reply visible={visible}, fresh read pending={}", rt.state.history_pending());
    assert!(rt.state.history_pending());
    assert!(visible, "read history should paint while its refresh is held");
    assert!(find(&rt, "worker-history-loading").is_none());
    assert_eq!(rt.state.read_receipts["worker:child"], "seen");
    drop(release);

    fixture.lock().unwrap().worker_history.push(json!({
        "type":"assistant_message", "itemId":"new", "text":"New since the previous visit.",
    }));
    pump(&mut rt, "interrupted refresh", |s| !s.history_pending());
    rt.state.load();
    pump(&mut rt, "new worker reply", |s| s.messages.iter().any(|m| m.text == "New since the previous visit."));
    assert!(find(&rt, "entry/new").is_some());
    assert!(find(&rt, "unread-divider").is_some());
}

#[test]
fn project_delivery_history_timeout_reconnects_without_replacing_the_transcript() {
    use std::sync::{Arc, Mutex, mpsc};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        worker_history: vec![json!({
            "type":"assistant_message", "itemId":"cached", "text":"Review is underway.",
        })],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.host.set_history_fixture_timeout(Duration::from_millis(150));
    s.page = Page::Project("project".into());
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.state.load();
    pump(&mut rt, "cached project history", |s| s.history_loaded);

    for (attempt, expected) in [HistoryNotice::Retrying, HistoryNotice::Reconnecting].into_iter().enumerate() {
        let (_release, stall) = mpsc::channel();
        fixture.lock().unwrap().stall_history = Some(stall);
        rt.state.load();
        pump(&mut rt, "project history timeout", |s| !s.history_pending());
        if let Some(HistoryNotice::Failed(error)) = &rt.state.history_error {
            panic!("project history timeout became a red error: {error}");
        }
        assert!(rt.state.history_error == Some(expected), "timeout attempt {attempt}");
        assert!(find(&rt, "entry/cached").is_some());
    }
    assert!(find(&rt, "history-reconnecting").is_some());

    rt.state.load();
    pump(&mut rt, "project history reconnect", |s| s.history_error.is_none());
    settle(&mut rt);
    assert!(find(&rt, "history-reconnecting").is_none());
    assert!(find(&rt, "entry/cached").is_some());
    assert!(fixture.lock().unwrap().sends.is_empty());
}

#[test]
fn project_delivery_exact_receipt_wins_over_a_lost_post_response() {
    use std::sync::{Arc, Mutex, mpsc};
    let page = Page::Project("project".into());
    for receipt_first in [true, false] {
        let (release, hold) = mpsc::channel();
        let fixture = Arc::new(Mutex::new(AttachmentHost {
            hold_project_send: Some(hold),
            ..Default::default()
        }));
        let endpoint = serve_attachment_host(fixture.clone());
        let mut s = state(&endpoint, false);
        s.catalog.ordered_chat_delivery = true;
        s.page = page.clone();
        s.next_read = f64::MAX;
        s.editor = TextEdit::new("Keep the report local.");
        assert!(s.send());
        let id = s.outbox.entries(&page)[0].id.clone();
        let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        pump(&mut rt, "one project POST", |_| fixture.lock().unwrap().sends.len() == 1);

        let fail_post = |rt: &mut Runtime<State>| {
            release.send(()).unwrap();
            pump(rt, "lost POST reply", |s| !s.outbox.sending_message(&page, &id));
        };
        if !receipt_first {
            fail_post(&mut rt);
            assert!(rt.state.outbox.entries(&page)[0].is_failed());
        }

        fixture.lock().unwrap().project_tracked_send = Some(json!({"id":id,"working":false}));
        pump(&mut rt, "initial history read", |s| !s.history_pending());
        rt.state.load();
        pump(&mut rt, "recovered project receipt", |s| s.history_loaded && !s.history_pending());
        assert_eq!(rt.state.outbox.entries(&page)[0].status, outbox::EntryStatus::Confirmed);
        if receipt_first {
            fail_post(&mut rt);
            assert_eq!(rt.state.outbox.entries(&page)[0].status, outbox::EntryStatus::Confirmed);
        }
        settle(&mut rt);
        assert!(find(&rt, "retry-send").is_none());
        let h = fixture.lock().unwrap();
        assert_eq!(h.sends.len(), 1);
        let (route, body) = &h.sends[0];
        assert_eq!(route, "/api/project-chat/message");
        assert_eq!(body["messageId"], id);
        assert_eq!(body["text"], "Keep the report local.");
    }
}

#[test]
fn project_send_paints_one_clean_bubble_before_ack_and_through_queueing() {
    use std::sync::{Arc, Mutex, mpsc};
    let (release, hold) = mpsc::channel();
    let prior = json!({
        "type": "assistant_message", "itemId": "prior-reply", "messageId": "prior-reply",
        "text": "The project is open. What should I look at?",
    });
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        hold_project_send: Some(hold),
        reply_after_project_send_hold: true,
        worker_history: vec![prior.clone()],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.next_read = f64::MAX;
    s.messages = vec![serde_json::from_value::<transcript::ThreadItem>(prior.clone()).unwrap().present(true).unwrap()];
    s.history_loaded = true;
    s.editor = TextEdit::new("Check the project.");
    let page = s.page.clone();
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    settle(&mut rt);
    press(&mut rt, "send-button");
    let id = rt.state.outbox.entries(&page)[0].id.clone();
    let key = format!("entry/{id}");
    let status = |rt: &Runtime<State>, text| {
        rt.elements().iter().filter(|e| !e.exiting && e.text.as_deref() == Some(text)).count()
    };
    let mut snapshots = None;
    let mut capture = |rt: &mut Runtime<State>, stage: &str| {
        let Some(dir) = std::env::var_os("TOT_SEND_SNAPSHOT_DIR") else { return; };
        let (gpu, renderer, target) = snapshots.get_or_insert_with(|| {
            let gpu = rune::Gpu::headless();
            let renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let target = rune::render::Offscreen::new(&gpu.device, 1100, 734);
            (gpu, renderer, target)
        });
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
        let path = std::path::PathBuf::from(dir).join(format!("{stage}.png"));
        rune::render::write_png(&path, 1100, 734, &target.read(&gpu.device)).unwrap();
    };
    assert_eq!(status(&rt, "Check the project."), 1, "send paints before any host response");
    rt.frame(1. / 60.);
    capture(&mut rt, "first-frame");
    let first_height = find(&rt, &key).unwrap()[3];
    pump(&mut rt, "held project POST", |_| fixture.lock().unwrap().sends.len() == 1);
    settle(&mut rt);
    capture(&mut rt, "pending");
    assert!(find(&rt, "working-indicator").is_some());
    assert!(find(&rt, "composer-send-status").is_none());
    assert_eq!(first_height, find(&rt, &key).unwrap()[3], "send enters at full height");
    assert!(rt.state.editor.focused, "composer lost focus on send");
    assert_eq!(status(&rt, "Sending…"), 0, "no text below the sending bubble");
    assert!(find(&rt, &format!("{key}/delivery-status")).is_none());

    let partial = |text, streaming| json!({
        "type": "assistant_message", "itemId": "older-run-partial", "runId": "older-run",
        "text": text, "streaming": streaming,
    });
    for (text, streaming) in [("Still checking…", true), ("Still checking files…", true), ("Finished checking files.", false)] {
        pump(&mut rt, "previous history read", |s| !s.history_pending());
        fixture.lock().unwrap().worker_history = vec![prior.clone(), partial(text, streaming)];
        rt.state.load();
        pump(&mut rt, "reply during the held POST", |s| s.messages.iter().any(|row| row.text == text));
        settle(&mut rt);
        assert_eq!(status(&rt, "Check the project."), 1);
        assert!(find(&rt, &key).unwrap()[1] < find(&rt, "entry/older-run-partial").unwrap()[1],
            "a later visible reply must not jump above the follow-up while its HTTP receipt is held");
        if text == "Still checking files…" { capture(&mut rt, "concurrent"); }
    }
    assert!(rt.state.outbox.sending_message(&page, &id));
    let before = find(&rt, &key).unwrap();

    release.send(()).unwrap();
    pump(&mut rt, "project POST accepted", |s| !s.outbox.sending_message(&page, &id));
    settle(&mut rt);
    assert_eq!(status(&rt, "Received"), 0);
    assert_eq!(status(&rt, "Queued"), 0);
    assert_eq!(find(&rt, &key), Some(before), "ack must not move or resize the row");

    for (queue_status, label) in [(Some("queued"), "Queued"), (Some("held"), "Held"), (None, "")] {
        let message = json!({
            "type": "user_message", "itemId": "host-item", "messageId": "host-message",
            "clientRequestId": id, "text": "Check the project.", "queueStatus": queue_status,
        });
        pump(&mut rt, "previous history read", |s| !s.history_pending());
        fixture.lock().unwrap().worker_history = vec![prior.clone(), message, partial("Finished checking files.", false)];
        rt.state.load();
        pump(&mut rt, "exact project echo", |s| {
            !s.history_pending() && s.messages.iter().any(|message| {
                message.delivery_id.as_deref() == Some(&id) &&
                    message.queue_status.map(|status| status.label()) == queue_status.map(|_| label)
            })
        });
        settle(&mut rt);
        capture(&mut rt, if label.is_empty() { "delivered" } else { label });
        assert!(rt.state.editor.focused, "composer lost focus on delivery");
        assert_eq!(status(&rt, "Check the project."), 1);
        assert_eq!(status(&rt, "Queued") + status(&rt, "Held"), 0);
        assert_eq!(find(&rt, &key), Some(before), "queue state must not move or resize the row");
        let badge = rt.elements().into_iter().find(|e| {
            !e.exiting && e.key.as_deref() == Some(&format!("{key}/delivery-status"))
        });
        assert_eq!(badge.and_then(|el| el.label), queue_status.map(|_| label.to_owned()));
    }
    assert_eq!(fixture.lock().unwrap().sends.len(), 1);
}

#[test]
fn project_refresh_inserts_a_late_echo_inside_paged_history_once() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.older_messages = vec![reply("older"), reply("first")];
    s.messages = vec![reply("late-reply"), reply("newest")];
    s.older = Some(HistoryCursor::Thread(5));
    let page = || HistoryPage {
        earlier_conversation: None, tracked_send: None, older: Some(HistoryCursor::Thread(6)),
        messages: vec![reply("first"), reply("late-echo"), reply("late-reply"), reply("late-echo"), reply("newest")],
    };
    assert!(s.recent_loaded(page()));
    assert!(!s.recent_loaded(page()));
    assert_eq!(s.older, Some(HistoryCursor::Thread(5)));
    assert_eq!(s.older_messages.iter().chain(&s.messages).map(|m| m.id.as_deref().unwrap()).collect::<Vec<_>>(),
        ["older", "first", "late-echo", "late-reply", "newest"]);
}

#[test]
fn project_reply_to_a_queued_prompt_and_steering_have_distinct_attribution() {
    let message = |id: &str, kind: &str, run: &str, text: &str| {
        serde_json::from_value::<transcript::ThreadItem>(json!({
            "type": kind, "itemId": id, "messageId": id, "runId": run, "text": text
        })).unwrap().present(true).unwrap()
    };
    for (run, expected) in [("queued", true), ("active", false)] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Project("project".into());
        s.history_loaded = true;
        s.messages = vec![
            message("request", "user_message", "active", "Check the tests."),
            message("follow-up", "user_message", run, "Summarize the logs."),
            message("response", "assistant_message", "active", "The tests passed."),
        ];
        let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
        settle(&mut rt);
        assert_eq!(find(&rt, "entry/response/earlier-request").is_some(), expected);
        assert!(find(&rt, "entry/follow-up").unwrap()[1] < find(&rt, "entry/response").unwrap()[1]);
    }
}

#[test]
fn worker_history_recovers_in_place_after_backend_interruption() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        worker_history: vec![json!({
            "type":"assistant_message","itemId":"saved","messageId":"saved","text":"Saved worker reply",
        })],
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.page = Page::Project("project".into());
    s.catalog.project_bots[0].workers.clear();
    s.catalog.project_bots[0].settled_workers = Some(vec![host::SettledWorker {
        thread_id: "child".into(), title: "Saved worker".into(), status: Some("completed".into()),
        model: Some("gpt-6-astra".into()), driver_kind: Some("codex".into()), reasoning_label: Some("High".into()),
        ..Default::default()
    }].into());
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "open-team");
    settle(&mut rt);
    press(&mut rt, "team-settled-toggle");
    settle(&mut rt);
    press(&mut rt, "team-settled/child");
    rt.state.next_read = f64::MAX;
    rt.poll = Some(poll);
    assert_eq!(rt.state.page, Page::Worker { project: "project".into(), thread: "child".into() });
    settle(&mut rt);
    assert!(find(&rt, "worker-model").is_some());
    assert!(rt.elements().iter().any(|e| e.key.as_deref() == Some("worker-reasoning")
        && e.text.as_deref() == Some("High")));
    let [x, _, width, _] = find(&rt, "conversation-pane").unwrap();
    let [_, y, _, height] = find(&rt, "worker-reasoning").unwrap();
    let meta = [x, y, width, height];
    assert!(!rt.elements().iter().any(|e| overlaps(e.rect, meta) && e.text.as_deref() == Some("Finished")));
    pump(&mut rt, "worker reply", |s| s.messages.iter().any(|m| m.text == "Saved worker reply"));
    settle(&mut rt);
    assert!(find(&rt, "composer").is_none());

    fixture.lock().unwrap().interrupted_history = 1;
    rt.state.load();
    pump(&mut rt, "interrupted worker read", |s| matches!(s.history_error, Some(HistoryNotice::Reconnecting)));
    assert!(find(&rt, "history-reconnecting").is_some());
    assert!(find(&rt, "entry/saved").is_some());

    fixture.lock().unwrap().worker_history.push(json!({
        "type":"assistant_message","itemId":"latest","messageId":"latest","text":"Recovered worker reply",
    }));
    rt.state.load();
    pump(&mut rt, "recovered worker reply", |s| s.messages.iter().any(|m| m.text == "Recovered worker reply"));
    assert!(rt.state.history_error.is_none());
    assert!(fixture.lock().unwrap().sends.is_empty());

    fixture.lock().unwrap().history_access_denied = true;
    rt.state.load();
    pump(&mut rt, "lost worker access", |s| matches!(s.history_error, Some(HistoryNotice::Failed(_))));
    assert!(rt.state.messages.is_empty());
    assert!(rt.state.recent.is_empty());
    assert!(find(&rt, "entry/saved").is_none());
}

#[test]
fn chat_previews_survive_desktop_thread_switches_without_resizing() {
    use std::sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}};
    let pages = [Page::Main, Page::Project("project".into()),
        Page::Worker { project: "project".into(), thread: "child".into() },
        Page::Persona { id: "editor".into(), thread: Some("persona-thread".into()) }];
    let threads = [None, Some("bot-thread"), Some("child"), Some("persona-thread")];
    let pngs: Vec<_> = (0..8).map(|i| rune::FramePixels {
        width: 32 + i, height: 20 + i, scale: 1.,
        rgba: [20 + i as u8 * 25, 100, 180, 255].repeat(((32 + i) * (20 + i)) as usize).into(),
    }.to_png().unwrap()).collect();
    let windows: Vec<_> = threads.iter().enumerate().map(|(index, thread)| {
        let files: Vec<_> = (0..2).map(|n| json!({
            "id": format!("image-{n}"), "name": format!("Generated image {n}.png"),
            "url": if index == 0 && n == 0 { Some("/api/media?messageId=images&attachmentId=image-0") } else { None },
            "type": "image", "mimeType": "image/png", "sizeBytes": pngs[2 * index + n].len(),
            "imageDimensions": {"width": 32 + 2 * index + n, "height": 20 + 2 * index + n},
            "threadId": thread, "itemId": thread.map(|_| "images"),
        })).collect();
        if thread.is_some() {
            json!({"items": [{"type":"assistant_message","itemId":"images","text":"Thread fixture","photos":files}]})
        } else {
            json!({"messages": [{"role":"assistant","id":"images","text":"Main fixture","photos":files}]})
        }
    }).collect();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let stopped = Arc::new(AtomicBool::new(false));
    let requested = Arc::new(Mutex::new(Vec::new()));
    let server = {
        let (stopped, requested) = (stopped.clone(), requested.clone());
        thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                let Ok((mut socket, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                };
                socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() { continue; }
                let request = line.split_whitespace().nth(1).unwrap_or("/");
                let url = reqwest::Url::parse(&format!("http://fixture{request}")).unwrap();
                loop {
                    line.clear();
                    if !matches!(reader.read_line(&mut line), Ok(n) if n > 0) || line == "\r\n" { break; }
                }
                let args: HashMap<_, _> = url.query_pairs().into_owned().collect();
                let index = match args.get("threadId").map(String::as_str) {
                    Some("bot-thread") => 1,
                    Some("child") => 2,
                    Some("persona-thread") => 3,
                    _ => 0,
                };
                let image = args.get("attachmentId").or_else(|| args.get("id"))
                    .and_then(|id| id.strip_prefix("image-")).and_then(|id| id.parse::<usize>().ok());
                let (status, mime, body) = if let Some(image) = image {
                    requested.lock().unwrap().push((index, image, url.path().to_owned()));
                    let published = index == 0 && image == 0;
                    if published && (url.path() != "/api/media" || args.get("messageId").map(String::as_str) != Some("images")) {
                        ("404 Not Found", "application/json", br#"{"error":"This image is not an uploaded photo."}"#.to_vec())
                    } else {
                        ("200 OK", "image/png", pngs[2 * index + image].clone())
                    }
                } else {
                    ("200 OK", "application/json", windows[index].to_string().into_bytes())
                };
                let _ = write!(socket, "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = socket.write_all(&body);
            }
        })
    };
    let mut s = state(&endpoint, false);
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1160., 710.), Env::new(true, 1.));
    // Collect history before scheduling thumbnails so the first frame is the real placeholder.
    rt.state.load();
    let mut expected = Vec::new();
    for page in pages.iter() {
        rt.state.switch_conversation(page.clone());
        let start = Instant::now();
        let page = loop {
            if let Some(read) = rt.state.worker_history.take(|| panic!("history read disconnected")).or_else(|| rt.state.history.take()) {
                break read.unwrap();
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            thread::sleep(Duration::from_millis(2));
        };
        rt.update(|s, tx| {
            s.recent_loaded(page);
            s.land_transcript(tx);
        });
        settle(&mut rt);
        let keys = ["entry/images/file/0", "entry/images/file/1"];
        let cold = keys.map(|key| find(&rt, key).unwrap());
        let start = Instant::now();
        while rt.state.messages[0].photos.iter().any(|file| rt.state.media.preview(file).is_none()) {
            workspace_view::chat_media::poll(&mut rt.state);
            workspace_view::chat_media::load_visible(&mut rt.state);
            assert!(start.elapsed() < Duration::from_secs(3), "previews not ready: {:?}", requested.lock().unwrap());
            thread::sleep(Duration::from_millis(2));
        }
        rt.invalidate();
        settle(&mut rt);
        assert_eq!(keys.map(|key| find(&rt, key).unwrap()), cold, "decoded tiles must not shift layout");
        expected.push(rt.state.messages[0].photos.iter().map(|file| rt.state.media.preview(file).unwrap().id()).collect::<Vec<_>>());
    }
    assert_ne!(expected[0], expected[1]);
    assert_ne!(expected[1], expected[2]);
    assert_ne!(expected[2], expected[3]);
    for (index, page) in pages.iter().enumerate() {
        rt.state.switch_conversation(page.clone());
        assert_eq!(rt.state.messages[0].photos.iter().map(|file| rt.state.media.preview(file).unwrap().id()).collect::<Vec<_>>(), expected[index]);
        workspace_view::chat_media::load_visible(&mut rt.state);
    }
    let another_connection = state("http://127.0.0.1:1", false);
    assert!(another_connection.media.preview(&rt.state.messages[0].photos[0]).is_none());
    let mut fetched = requested.lock().unwrap().clone();
    fetched.sort_unstable();
    assert_eq!(fetched.iter().map(|(page, photo, path)| (*page, *photo, path.as_str())).collect::<Vec<_>>(),
        [(0,0,"/api/media"), (0,1,"/api/photo"), (1,0,"/api/agent"), (1,1,"/api/agent"),
         (2,0,"/api/agent"), (2,1,"/api/agent"), (3,0,"/api/agent"), (3,1,"/api/agent")]);
    stopped.store(true, Ordering::Relaxed);
    server.join().unwrap();
}

#[test]
fn desktop_thread_image_lightbox_shows_cached_pixels_and_reopens_without_downloading() {
    use std::sync::{Arc, Mutex};
    let png = rune::FramePixels {
        width: 2560, height: 1600, scale: 1.,
        rgba: [40, 100, 180, 255].repeat(2560 * 1600).into(),
    }.to_png().unwrap();
    let size = png.len();
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        uploads: vec![("preview".into(), "Fixture.png".into(), "image/png".into(), png)],
        native_media_delay: Duration::from_millis(250),
        ..Default::default()
    }));
    let endpoint = serve_attachment_host(fixture.clone());
    let mut s = state(&endpoint, false);
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.next_read = f64::MAX;
    s.messages = vec![serde_json::from_value(json!({
        "id":"image-message", "role":"assistant", "text":"Fixture attachment",
        "photos":[{"id":"preview","type":"image","name":"Fixture.png","mimeType":"image/png",
                   "sizeBytes":size,"threadId":"child","itemId":"image-message"}],
    })).unwrap()];
    let mut rt = Runtime::new(s, view, (1124., 690.), Env::new(true, 1.));
    let tick = |rt: &mut Runtime<State>| {
        if workspace_view::chat_media::poll(&mut rt.state) { rt.invalidate(); }
        rt.frame(1. / 60.);
    };
    let tile = "entry/image-message/file/0";
    settle(&mut rt);
    assert!(workspace_view::chat_media::load_visible(&mut rt.state));
    let start = Instant::now();
    while rt.state.media.preview(&rt.state.messages[0].photos[0]).is_none() {
        tick(&mut rt);
        assert!(start.elapsed() < Duration::from_secs(5), "thumbnail did not load");
        thread::sleep(Duration::from_millis(2));
    }
    settle(&mut rt);
    for repeat in [false, true] {
        let start = Instant::now();
        press(&mut rt, tile);
        let [_, _, width, _] = find(&rt, "draft-preview-image").expect("the click frame shows image pixels");
        let first_pixels = start.elapsed();
        if repeat {
            assert_eq!(rt.state.media.viewer.as_ref().unwrap().picture.as_ref().unwrap().size(), Some([2560, 1600]));
        } else {
            assert_eq!(width, 352., "the temporary thumbnail is not stretched");
        }
        loop {
            tick(&mut rt);
            let viewer = rt.state.media.viewer.as_ref().expect("the tile opens a lightbox");
            assert!(viewer.error.is_none(), "{:?}", viewer.error);
            if let Some(picture) = &viewer.picture {
                assert_eq!(picture.size(), Some([2560, 1600]));
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(5), "large image did not load");
            thread::sleep(Duration::from_millis(2));
        }
        eprintln!("repeat={repeat} first_pixels_ms={:.2} detailed_ms={:.2} requests={} png_bytes={size}",
            first_pixels.as_secs_f64() * 1000., start.elapsed().as_secs_f64() * 1000.,
            fixture.lock().unwrap().attachment_reads.len());
        settle(&mut rt);
        press(&mut rt, "draft-preview-close");
        settle(&mut rt);
    }
    assert_eq!(fixture.lock().unwrap().attachment_reads,
        vec!["/api/agent?threadId=child&itemId=image-message&attachmentId=preview"; 2]);
}

#[test]
fn generated_images_fit_chat_width_and_keep_their_aspect_ratio() {
    for width in [380., 1124.] {
        let mut s = state("http://127.0.0.1:1", false);
        s.messages = vec![serde_json::from_value(json!({
            "id":"art", "role":"assistant", "text":"",
            "photos":[{"id":"photo", "type":"image", "name":"Generated image.png",
                "mimeType":"image/png", "imageDimensions":{"width":1536,"height":1024}}],
        })).unwrap()];
        let mut rt = Runtime::new(s, view, (width, 800.), Env::new(true, 1.));
        settle(&mut rt);
        let [x, _, w, h] = find(&rt, "entry/art/file/0").unwrap();
        assert!(x >= 0. && x + w <= width && w <= 560. && h <= 420.);
        assert!((w - 1.5 * h).abs() < 2.);
        if width > 800. { assert!(w > 352.); }
    }
}

#[test]
fn image_tile_stays_the_same_size_when_loading_fails() {
    let mut s = state("http://127.0.0.1:1", false);
    s.messages = vec![serde_json::from_value(json!({
        "id":"reply", "role":"assistant", "text":"",
        "photos":[{"id":"missing", "type":"image", "name":"Generated image.png",
                   "mimeType":"image/png", "url":"/api/media?messageId=reply&attachmentId=missing"}],
    })).unwrap()];
    let mut rt = Runtime::new(s, view, (1124., 690.), Env::new(true, 1.));
    assert!(workspace_view::chat_media::load_visible(&mut rt.state));
    settle(&mut rt);
    let frame = find(&rt, "entry/reply/file/0").unwrap();
    assert!(find(&rt, "image-shimmer").is_some());
    rt.set_system_reduced_motion(true);
    settle(&mut rt);
    assert_eq!(find(&rt, "entry/reply/file/0"), Some(frame));
    assert!(find(&rt, "image-shimmer").is_none());

    let start = Instant::now();
    while !workspace_view::chat_media::poll(&mut rt.state) {
        assert!(start.elapsed().as_secs() < 3, "thumbnail did not resolve");
        thread::sleep(std::time::Duration::from_millis(5));
    }
    rt.set_system_reduced_motion(false);
    rt.invalidate();
    settle(&mut rt);
    assert_eq!(find(&rt, "entry/reply/file/0"), Some(frame));
    assert!(rt.elements().iter().any(|node| node.text.as_deref() == Some("Image unavailable")));
    assert!(find(&rt, "image-shimmer").is_none());
    assert!(!workspace_view::chat_media::load_visible(&mut rt.state), "failure backs off before retry");
}

#[test]
fn image_generation_status_requires_current_running_evidence_for_this_thread() {
    let mut s = state("http://127.0.0.1:1", false);
    s.catalog = serde_json::from_value(json!({
        "generatingImage":true,
        "projectBots":[{"id":"project","name":"Project","threadId":"bot-thread","imageGenerations":[
            {"threadId":"bot-thread","status":"running"},
            {"threadId":"worker-thread","status":"pending"}
        ]}],
        "personas":[{"id":"editor","name":"Editor","threadId":"persona-thread","imageGenerations":[
            {"threadId":"persona-thread","status":"running"},
            {"threadId":"persona-side","status":"completed"}
        ]}]
    })).unwrap();
    let mut rt = Runtime::new(s, view, (1124., 690.), Env::new(true, 1.));
    for (page, visible) in [
        (Page::Main, true),
        (Page::Project("project".into()), true),
        (Page::Worker { project:"project".into(), thread:"worker-thread".into() }, false),
        (Page::Persona { id:"editor".into(), thread:None }, true),
        (Page::Persona { id:"editor".into(), thread:Some("persona-side".into()) }, false),
    ] {
        rt.state.page = page;
        rt.invalidate();
        settle(&mut rt);
        assert_eq!(find(&rt, "image-generation").is_some(), visible);
    }
    rt.state.page = Page::Main;
    rt.invalidate();
    settle(&mut rt);
    let frame = find(&rt, "image-generation").unwrap();
    assert!(find(&rt, "image-shimmer").is_some());
    rt.set_system_reduced_motion(true);
    settle(&mut rt);
    assert_eq!(find(&rt, "image-generation"), Some(frame));
    assert!(find(&rt, "image-shimmer").is_none());
    rt.state.catalog_error = Some("Host disconnected".into());
    rt.invalidate();
    settle(&mut rt);
    assert!(find(&rt, "image-generation").is_none());
}

#[test]
#[ignore]
fn worker_history_loopback_navigation() {
    let Ok(endpoint) = std::env::var("TOT_WORKER_HISTORY_FIXTURE_URL") else { return };
    let baseline = std::env::var_os("TOT_WORKER_HISTORY_BASELINE").is_some();
    let mut s = state(&endpoint, false);
    s.catalog = serde_json::from_value(json!({"projectBots":[{
        "id":"project", "name":"Fixture project", "threadId":"bot-thread", "workers":[
            {"threadId":"child", "title":"Long worker", "status":"running"},
            {"threadId":"other", "title":"Short worker", "status":"running"},
            {"threadId":"empty", "title":"Empty worker", "status":"running"}
        ]
    }]})).unwrap();
    s.page = Page::Project("project".into());
    s.show_team = true;
    s.catalog_loaded = true;
    s.history_loaded = true;
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    let read = |rt: &mut Runtime<State>, id: &str| {
        let start = Instant::now();
        press(rt, &format!("team/{id}"));
        let first_frame = rt.state.history_loaded && rt.state.transcript_opening.is_none();
        let frame_ms = start.elapsed().as_secs_f64() * 1000.;
        pump(rt, id, |s| s.history_loaded && !s.history_pending() && s.transcript_opening.is_none());
        assert!(rt.state.history_error.is_none());
        eprintln!("navigation {id} {:.2} ms first_frame={frame_ms:.2} ms cached={first_frame}",
            start.elapsed().as_secs_f64() * 1000.);
    };
    read(&mut rt, "child");
    assert_eq!(rt.state.messages.len(), 50);
    assert!(rt.state.messages.iter().all(|m| m.worker_activity.is_some()));
    assert_eq!(find(&rt, "worker-history-context").is_some(), !baseline);
    assert!(find(&rt, "load-earlier").is_some());
    let first = workspace_view::entry_key(&rt.state.messages[0], 0);
    let group = format!("worker-details/{first}");
    assert!(find(&rt, &group).is_some());
    let before = Instant::now();
    press(&mut rt, "load-earlier");
    pump(&mut rt, "earlier worker messages", |s| !s.older_messages.is_empty());
    assert!(rt.state.older_messages.iter().any(|m| m.text.starts_with("Visible fixture message")));
    assert!(find(&rt, "worker-history-context").is_none());
    if !baseline { assert!(rt.state.worker_page_seams.contains(&rt.state.messages[0].id.clone().unwrap())); }
    eprintln!("earlier {:.2} ms", before.elapsed().as_secs_f64() * 1000.);
    read(&mut rt, "other");
    assert!(find(&rt, "entry/other-reply").is_some());
    read(&mut rt, "child");
    assert!(!rt.state.older_messages.is_empty());
    assert!(find(&rt, "entry/other-reply").is_none());
    read(&mut rt, "empty");
    assert!(find(&rt, "worker-history-empty").is_some());

    if let Ok(dir) = std::env::var("TOT_WORKER_HISTORY_SNAP_DIR") {
        let mut s = state(&endpoint, false);
        s.catalog = rt.state.catalog;
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.show_team = true;
        s.recent_loaded(s.host.history_with_receipt(Some("child"), false, None, None, None).unwrap());
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("Worker history fixture", (1100., 734.), || unreachable!(), view)
        };
        let side = if baseline { "before" } else { "after" };
        let path = format!("{dir}/worker-history-{side}.png");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &path, "--size", "1100x734", "--theme", "dark", "--settle"].map(String::from))
            .try_run().unwrap();
    }
}

#[test]
#[ignore]
fn worker_first_readable_text_fixture() {
    let endpoint = std::env::var("TOT_WORKER_HISTORY_FIXTURE_URL").unwrap();
    let mut s = state(&endpoint, false);
    s.catalog = serde_json::from_value(json!({"projectBots":[{
        "id":"project", "name":"Fixture project", "threadId":"bot-thread", "workers":[
            {"threadId":"child", "title":"Long worker", "status":"running"},
            {"threadId":"slow-a", "title":"Slow A", "status":"running"},
            {"threadId":"slow-b", "title":"Slow B", "status":"running"},
            {"threadId":"rapid", "title":"Rapid final worker", "status":"running"}
        ]
    }]})).unwrap();
    s.page = Page::Project("project".into());
    s.show_team = true;
    s.catalog_loaded = true;
    s.history_loaded = true;
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    let readable = |rt: &Runtime<State>| rt.elements().iter().any(|node| {
        node.text.as_deref().is_some_and(|text| text.starts_with("Visible fixture message"))
            && node.visible[2] > 0. && node.visible[3] > 0.
            && node.opacity * node.layer_opacity > 0.95 && !node.exiting
    });
    let open = |rt: &mut Runtime<State>, id: &str| {
        assert!(!readable(rt), "{id} already shows fixture text");
        let start = Instant::now();
        press(rt, &format!("team/{id}"));
        while !readable(rt) {
            assert!(start.elapsed() < Duration::from_secs(5), "No visible text for {id}");
            rt.key(KeyEvent { key: Key::Pause, mods: Default::default() });
            rt.frame(1. / 60.);
            thread::sleep(Duration::from_millis(2));
        }
        assert!(rt.state.history_error.is_none());
        eprintln!("readable {id} {:.2} ms", start.elapsed().as_secs_f64() * 1000.);
    };
    open(&mut rt, "child");
    for id in ["slow-a", "slow-b"] {
        press(&mut rt, &format!("team/{id}"));
        thread::sleep(Duration::from_millis(30));
    }
    open(&mut rt, "rapid");
    if rt.state.messages.iter().all(|message| message.worker_activity.is_none()) {
        assert!(find(&rt, "worker-log-toggle").is_none());
        let latest = rt.state.messages.last().unwrap().id.clone().unwrap();
        pump(&mut rt, "inline work activity", |s| !s.worker_log.segments.is_empty());
        assert!(rt.state.worker_log.segments[0].rows.iter().any(|message| message.worker_activity.is_some()));
        assert!(find(&rt, &format!("entry/{latest}")).is_some());
        let Some(HistoryCursor::Thread(position)) = rt.state.worker_log.segments[0].older else {
            panic!("long worker must be paginated");
        };
        let earlier = format!("worker-activity-before/{position}/action");
        press(&mut rt, &earlier);
        assert!(rt.state.worker_log.pending(), "earlier activity did not handle the click");
        pump(&mut rt, "earlier activity", |s| !s.worker_log.pending());
        assert!(rt.state.worker_log.error.is_none());
        assert!(find(&rt, &earlier).is_none());
        if rt.state.older_messages.is_empty() {
            press(&mut rt, "load-earlier");
            pump(&mut rt, "earlier messages", |s| !s.older_messages.is_empty());
        }
        assert!(rt.state.older_messages.iter().all(|message| message.worker_activity.is_none()));
    }
}

#[test]
#[ignore]
fn worker_history_fixture_snapshots() {
    let Ok(dir) = std::env::var("TOT_WORKER_SNAP_DIR") else { return };
    for (name, size, loaded) in [("loading", "1420x823", false), ("loaded", "1050x734", true)] {
        let mut s = state("http://127.0.0.1:1", false);
        s.page = Page::Worker { project: "project".into(), thread: "child".into() };
        s.show_team = true;
        let (release, wait) = std::sync::mpsc::channel::<()>();
        if loaded {
            s.recent_loaded(HistoryPage {
                earlier_conversation: None,
                tracked_send: None, messages: vec![reply("fixture reply")], older: None,
            });
        } else {
            s.worker_history.request(move || {
                let _ = wait.recv();
                Ok(HistoryPage { earlier_conversation: None, tracked_send: None, messages: vec![], older: None })
            }, None);
        }
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("Worker history fixture", (1420., 823.), || unreachable!(), view)
        };
        let out = format!("{dir}/{name}.png");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &out, "--size", size, "--theme", "dark", "--settle"].map(String::from))
            .try_run().unwrap();
        drop(release);
    }
}

/// Renders each desktop surface against a running host for visual review:
/// `TOT_GALLERY_URL=http://127.0.0.1:4317 TOT_GALLERY_DIR=/tmp/g cargo test --lib refresh_gallery -- --ignored`
#[test]
#[ignore]
fn refresh_gallery() {
    let endpoint = std::env::var("TOT_GALLERY_URL").unwrap();
    let dir = std::env::var("TOT_GALLERY_DIR").unwrap();
    let theme = std::env::var("TOT_GALLERY_THEME").unwrap_or_else(|_| "dark".into());
    let only = std::env::var("TOT_GALLERY_ONLY").ok();
    let settle_ms = std::env::var("TOT_GALLERY_SETTLE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(2500);
    let settle = |s: &mut State| {
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(settle_ms) {
            s.surfaces.poll(start.elapsed().as_secs_f64());
            thread::sleep(Duration::from_millis(50));
        }
    };
    let snap_sized = |name: &str, s: State, (w, h): (f32, f32)| {
        if only.as_deref().is_some_and(|o| !name.contains(o)) { return; }
        let spec = rune::AppSpec {
            fonts: crate::APP_FONTS,
            families: crate::APP_FAMILIES,
            ..rune::AppSpec::new("Gallery", (w, h), || unreachable!(), view)
        };
        let path = format!("{dir}/{name}.png");
        let size = format!("{w}x{h}");
        rune::App::new(spec).init(move || s)
            .args(["--snap", &path, "--size", &size, "--theme", &theme, "--settle"].map(String::from))
            .try_run().unwrap();
    };
    let snap = |name: &str, s: State| snap_sized(name, s, (1100., 734.));
    let live = |s: &mut State| {
        if let Ok(catalog) = s.host.catalog(false, None) { s.catalog = catalog; }
    };
    for tab in desktop_surfaces::SettingsTab::ALL {
        let mut s = state(&endpoint, false);
        live(&mut s);
        s.surfaces.select_settings_tab(*tab);
        s.surfaces.open(desktop_surfaces::DesktopSurface::Settings);
        settle(&mut s);
        snap(&format!("settings-{tab:?}").to_lowercase(), s);
    }
    let mut s = state(&endpoint, false);
    live(&mut s);
    s.surfaces.open(desktop_surfaces::DesktopSurface::Usage);
    settle(&mut s);
    snap("usage", s);
    let mut s = state(&endpoint, false);
    live(&mut s);
    s.surfaces.open(desktop_surfaces::DesktopSurface::Usage);
    settle(&mut s);
    s.surfaces.open_usage_providers_for_test();
    snap("usage-providers", s);
    let mut s = state(&endpoint, false);
    live(&mut s);
    let pick = s.catalog.project_bots.iter()
        .find(|p| p.name.contains("pickem")).or(s.catalog.project_bots.first())
        .map(|p| (p.id.clone(), p.project_id.clone()));
    if let Some((bot, project)) = pick {
        for panel in ["project-chat", "project-jobs", "project-context"] {
            let mut s = state(&endpoint, false);
            live(&mut s);
            s.page = Page::Project(bot.clone());
            s.catalog_loaded = true;
            s.show_team = panel == "project-jobs";
            if panel == "project-context" && let Some(project) = project.clone() {
                crate::workspace_view::project_context::open_for_test(&mut s, project);
            }
            let start = Instant::now();
            while start.elapsed() < Duration::from_millis(settle_ms) {
                s.project_context.poll();
                s.surfaces.poll(start.elapsed().as_secs_f64());
                thread::sleep(Duration::from_millis(50));
            }
            snap(panel, s);
        }
    }
    {
        let mut s = state(&endpoint, false);
        live(&mut s);
        s.catalog_loaded = true;
        s.show_personas = true;
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(settle_ms) {
            s.surfaces.poll(start.elapsed().as_secs_f64());
            thread::sleep(Duration::from_millis(50));
        }
        snap("personas", s);
    }
    {
        let mut s = state(&endpoint, false);
        live(&mut s);
        if let Ok(page) = s.host.history_with_receipt(None, false, None, None, None) { s.recent_loaded(page); }
        s.catalog_loaded = true;
        let started = time::OffsetDateTime::now_utc() - time::Duration::seconds(37);
        s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
            state: "running".into(),
            executing: Some(true),
            step: Some("Looking into it\u{2026}".into()),
            step_started_at: started.format(&time::format_description::well_known::Rfc3339).ok(),
            ..Default::default()
        }));
        s.catalog.activity_workers = serde_json::from_value(serde_json::json!([
            {"threadId":"gallery-w1","rootThreadId":"gallery-root"},
            {"threadId":"gallery-w2","rootThreadId":"gallery-root"}
        ])).ok();
        s.catalog.activity_workers_current = Some(true);
        snap("composer-status", s);
    }
    {
        let mut s = state(&endpoint, false);
        live(&mut s);
        if let Ok(page) = s.host.history_with_receipt(None, false, None, None, None) { s.recent_loaded(page); }
        s.catalog_loaded = true;
        let started = time::OffsetDateTime::now_utc() - time::Duration::seconds(12);
        s.activity.set_coordinator_session_for_test(Some(crate::host::CoordinatorSession {
            state: "running".into(), executing: Some(true), step: Some("Thinking\u{2026}".into()),
            step_started_at: started.format(&time::format_description::well_known::Rfc3339).ok(),
            ..Default::default()
        }));
        snap("composer-thinking", s);
    }
    for name in ["review-list", "review-detail", "review-detail-narrow"] {
        let mut s = state(&endpoint, false);
        live(&mut s);
        s.catalog_loaded = true;
        s.show_review = true;
        let at = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap();
        let item = |n: u64, project: &str, title: &str, status: &str, checks: serde_json::Value, proof: u32, task: Option<&str>| serde_json::json!({
            "key": format!("github.com/me/{project}#{n}"),
            "ref": {"projectId": project, "host": "github.com", "repository": format!("me/{project}"), "number": n},
            "project": {"id": project, "title": project}, "title": title, "url": format!("https://github.com/me/{project}/pull/{n}"),
            "state": "open", "headSha": "abc123", "headBranch": "t3/dark-mode", "baseBranch": "main",
            "additions": 182, "deletions": 34, "changedFiles": 7, "updatedAt": at, "checks": checks,
            "mergeability": "mergeable", "blockers": [], "status": status, "byTot": task.is_some(), "proofCount": proof,
            "author": "hapwi", "task": task.map(|t| serde_json::json!({"id": "w1", "title": t})),
        });
        let green = serde_json::json!({"passed": 4, "failed": 0, "pending": 0, "total": 4});
        let running = serde_json::json!({"passed": 2, "failed": 0, "pending": 2, "total": 4});
        let red = serde_json::json!({"passed": 3, "failed": 1, "pending": 0, "total": 4});
        let items = serde_json::json!([
            item(1862, "tot", "Project bot activity and status", "needs-review", green.clone(), 3, Some("Show running work on the project page")),
            item(1858, "tot", "Capture the composer status line in the gallery", "updated", running, 1, Some("Show the status line")),
            item(214, "nfl-pickem", "Lock picks at kickoff for late games", "needs-review", red, 0, Some("Picks should lock at kickoff")),
            item(37, "Daily Golf", "Bump dependencies", "needs-review", green.clone(), 0, None),
            item(212, "nfl-pickem", "Live scores without refresh", "changes-requested", green.clone(), 2, Some("Live scores")),
        ]);
        let detail = name.starts_with("review-detail").then(|| {
            let mut detail = items[0].clone();
            detail["body"] = serde_json::json!("## What changed\n- Project pages show active work and pending replies.\n- The header shows the project bot and task count.\n\n## Checks\n- Project activity tests passed.");
            detail["allChecks"] = serde_json::json!([
                {"name": "typecheck", "status": "success"}, {"name": "unit tests", "status": "success"},
                {"name": "rune tests", "status": "success"}, {"name": "lint", "status": "success"}]);
            detail["proof"] = serde_json::json!([
                {"id": format!("{}.png", "a".repeat(64)), "name": "project-chat.png", "mimeType": "image/png", "sizeBytes": 220000, "type": "image", "recordedAt": at},
                {"id": format!("{}.png", "b".repeat(64)), "name": "chat-header.png", "mimeType": "image/png", "sizeBytes": 180000, "type": "image", "recordedAt": at},
                {"id": format!("{}.mp4", "c".repeat(64)), "name": "walkthrough.mp4", "mimeType": "video/mp4", "sizeBytes": 4200000, "type": "file", "recordedAt": at}]);
            detail
        });
        s.review.load_for_test(serde_json::json!({"items": items, "waiting": 3, "errors": []}), detail);
        settle(&mut s);
        if name.ends_with("narrow") { snap_sized(name, s, (390., 760.)); } else { snap(name, s); }
    }
    for (name, done) in [("update-running", false), ("update-done", true)] {
        let mut s = state(&endpoint, false);
        live(&mut s);
        if let Ok(page) = s.host.history_with_receipt(None, false, None, None, None) { s.recent_loaded(page); }
        s.surfaces.show_sample_update_run_for_test(done);
        settle(&mut s);
        snap(name, s);
    }
    let mut s = state(&endpoint, false);
    live(&mut s);
    if let Ok(page) = s.host.history_with_receipt(None, false, None, None, None) { s.recent_loaded(page); }
    if std::env::var("TOT_GALLERY_PINS").is_ok() {
        s.surfaces.open(desktop_surfaces::DesktopSurface::Usage);
        settle(&mut s);
        let ids = s.surfaces.usage.as_ref().map(|u| u.accounts.iter().take(3).map(|a| a.id.clone()).collect()).unwrap_or_default();
        s.surfaces.pin_usage_for_test(ids);
        s.surfaces.close();
    }
    snap("main", s);
}

#[test]
fn a_streamed_reply_flows_in_steadily_between_uneven_batches() {
    let mut s = state("http://127.0.0.1:1", false);
    s.window_actions.visible = true;
    s.history_loaded = true;
    let reply = |text: &str, streaming: bool| -> crate::transcript::Message {
        serde_json::from_value(json!({"role":"assistant","id":"r1","text":text,"streaming":streaming})).unwrap()
    };
    let user = || -> crate::transcript::Message {
        serde_json::from_value(json!({"role":"user","id":"u1","text":"Plan the launch"})).unwrap()
    };
    s.messages = vec![user()];
    let mut rt = Runtime::new(s, view, (1100., 740.), Env::new(true, 1.));
    let mut now = 0.0;
    super::poll_stream_reveal(&mut rt.state, now);
    rt.frame(0.);
    let shown = |rt: &Runtime<State>| rt.elements().iter().filter_map(|e| e.text.as_deref())
        .filter(|t| t.contains("Launch") || t.contains("checklist") || t.contains("rollback"))
        .map(str::len).sum::<usize>();
    // Text arrives in three big, uneven batches, as refetched history delivers it.
    let batches = [
        "Launch plan, step one: freeze the branch, write the checklist and tag the build. ",
        "Launch plan, step one: freeze the branch, write the checklist and tag the build. Then run the smoke tests on staging and post the results in the channel before lunch. ",
        "Launch plan, step one: freeze the branch, write the checklist and tag the build. Then run the smoke tests on staging and post the results in the channel before lunch. Finally, write the rollback note, flip the flag at noon and watch the error rate for an hour.",
    ];
    let mut samples = Vec::new();
    for (i, text) in batches.iter().enumerate() {
        rt.state.messages = vec![user(), reply(text, true)];
        for _ in 0..24 {
            let (changed, _) = super::poll_stream_reveal(&mut rt.state, now);
            if changed { rt.invalidate(); }
            rt.frame(1. / 60.);
            now += 1. / 60.;
            samples.push(shown(&rt));
        }
        assert!(samples.last().copied().unwrap_or(0) <= text.len(), "batch {i} showed text that had not arrived");
    }
    rt.state.messages = vec![user(), reply(batches[2], false)];
    for _ in 0..40 {
        let (changed, _) = super::poll_stream_reveal(&mut rt.state, now);
        if changed { rt.invalidate(); }
        rt.frame(1. / 60.);
        now += 1. / 60.;
        samples.push(shown(&rt));
    }
    assert!(samples.windows(2).all(|w| w[1] >= w[0]), "the reveal went backwards: {samples:?}");
    let distinct = samples.iter().collect::<std::collections::BTreeSet<_>>().len();
    assert!(distinct >= 20, "text should flow through many lengths, not three jumps: {distinct} in {samples:?}");
    let largest = samples.windows(2).map(|w| w[1] - w[0]).max().unwrap();
    assert!(largest < 60, "no frame should add a whole batch at once (largest step {largest}): {samples:?}");
    assert!(!rt.state.stream_reveal.active(), "a finished reply stops pacing");
    assert!(samples.last().unwrap() + 4 >= batches[2].len(), "the whole reply shows at the end: {samples:?}");
}

#[test]
fn assistant_files_wait_for_the_reply_to_finish_revealing() {
    let mut s = state("http://127.0.0.1:1", false);
    s.window_actions.visible = true;
    s.history_loaded = true;
    let message = |role: &str, id: &str, text: &str, streaming| {
        serde_json::from_value::<crate::transcript::Message>(json!({
            "role": role, "id": id, "text": text, "streaming": streaming,
            "photos": [{"id": id, "type": "file", "name": "notes.txt", "mimeType": "text/plain", "sizeBytes": 12}]
        })).unwrap()
    };
    s.messages = vec![
        message("assistant", "saved", "This partial reply was saved before work stopped.", false),
        message("user", "user", "Include my independent reference.", false),
        message("assistant", "only", "", true),
    ];
    super::poll_stream_reveal(&mut s, 0.);
    let mut rt = Runtime::new(s, view, (1100., 850.), Env::new(true, 1.));
    let update = |rt: &mut Runtime<State>, now| {
        if super::poll_stream_reveal(&mut rt.state, now).0 { rt.invalidate(); }
        rt.frame(1. / 60.);
    };
    let chip = |rt: &Runtime<State>, id| find(rt, &format!("entry/{id}/file/0")).is_some();
    let part = "The preview is ready for the next check.";
    rt.state.messages.push(message("assistant", "stream", "", true));
    rt.invalidate();
    update(&mut rt, 0.005);
    assert!(!chip(&rt, "stream"), "an attachment must not flash before the first text token");
    assert!(!chip(&rt, "only"), "only a finalized empty reply is known to be attachment-only");
    for id in ["saved", "user"] {
        assert!(chip(&rt, id), "the unrelated row {id} must show its file");
    }

    rt.state.messages[2].streaming = false;
    *rt.state.messages.last_mut().unwrap() = message("assistant", "stream", part, true);
    rt.invalidate();
    update(&mut rt, 0.01);
    assert!(chip(&rt, "only"), "a finalized file-only message must appear immediately");
    assert!(rt.state.stream_reveal.shown("stream").is_some());
    assert!(!chip(&rt, "stream"), "a streaming reply must not show its attachment");

    let completed = format!("{part} {} The file contains the checklist.", "Review the full transcript. ".repeat(6));
    *rt.state.messages.last_mut().unwrap() = message("assistant", "stream", &completed, false);
    update(&mut rt, 0.03);
    let shown = rt.state.stream_reveal.shown("stream").expect("the final batch is still draining");
    assert!(shown < completed.len());
    assert!(!chip(&rt, "stream"), "server completion must not overtake visible text");
    for n in 3..20 {
        update(&mut rt, 0.03 + f64::from(n) / 60.);
    }
    assert_eq!(rt.state.stream_reveal.shown("stream"), None);
    assert!(chip(&rt, "stream"), "the final attachment must appear once the text settles");
}

#[test]
fn pinned_usage_survives_missing_claude_reading() {
    let mut s = state("http://127.0.0.1:1", false);
    s.surfaces.pin_usage_for_test(vec!["claudeAgent".into()]);
    for accounts in [json!([]), json!([{"id":"other","provider":"claudeAgent","label":"Other",
        "windows":[{"id":"5h","label":"Session","kind":"session","usedPercent":42}]}])] {
        s.surfaces.usage = Some(serde_json::from_value(json!({"accounts":accounts})).unwrap());
        let meters = s.surfaces.pinned_usage_meters();
        assert_eq!(meters[0].1, "claudeAgent");
        assert_eq!(meters[0].2, None);
    }
    s.surfaces.usage = Some(serde_json::from_value(json!({"accounts":[{"id":"claudeAgent",
        "provider":"claudeAgent","label":"Claude","windows":[{"id":"5h","label":"Session","kind":"session","usedPercent":42}]}]})).unwrap());
    assert_eq!(s.surfaces.pinned_usage_meters()[0].2, Some(58.));
    s.surfaces.providers_data = Some(serde_json::from_value(json!({"available":true,"providers":[
        {"instanceId":"claudeAgent","driver":"claudeAgent","enabled":false}
    ]})).unwrap());
    assert!(s.surfaces.pinned_usage_meters().is_empty());
    s.surfaces.usage = None;
    assert!(s.surfaces.pinned_usage_meters().is_empty());
    s.surfaces.providers_data.as_mut().unwrap().providers[0].enabled = true;
    assert_eq!(s.surfaces.pinned_usage_meters().len(), 1);
}

#[test]
fn pinned_usage_shows_in_the_top_bar_with_the_percent_left() {
    let mut s = state("http://127.0.0.1:1", false);
    s.surfaces.pin_usage_for_test(Vec::new());
    s.surfaces.usage = Some(serde_json::from_value(json!({"accounts": [
        {"id": "codex", "label": "Codex", "provider": "codex", "windows": [
            {"id": "5h", "kind": "session", "label": "5 hour", "usedPercent": 95.0, "resetsAt": "2999-01-01T00:00:00Z"},
            {"id": "week", "kind": "weekly", "label": "Weekly", "usedPercent": 20.0, "resetsAt": "2999-01-01T00:00:00Z"}]},
        {"id": "claudeAgent", "label": "Claude", "provider": "claudeAgent", "windows": [
            {"id": "5h", "kind": "session", "label": "5 hour", "usedPercent": 81.0, "resetsAt": "2999-01-01T00:00:00Z"}]},
        {"id": "grok", "label": "Grok", "provider": "grok", "windows": [
            {"id": "5h", "kind": "session", "label": "5 hour", "usedPercent": 1.0, "resetsAt": "2999-01-01T00:00:00Z"}]}
    ]})).unwrap());
    let mut rt = Runtime::new(s, view, (1180., 760.), Env::new(true, 1.));
    for font in APP_FONTS { rt.add_font(*font); }
    rt.set_font_families(APP_FAMILIES.0, APP_FAMILIES.1);
    rt.frame(0.);
    assert!(find(&rt, "chrome-usage-pins").is_none(), "nothing pinned, nothing shown");
    rt.state.surfaces.pin_usage_for_test(vec!["codex".into(), "claudeAgent".into()]);
    rt.invalidate();
    settle(&mut rt);
    let labels: Vec<String> = rt.elements().iter()
        .filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with("chrome-usage-pin-")))
        .filter_map(|e| e.label.clone()).collect();
    assert_eq!(labels, ["Codex · 5 hour: 5% left", "Claude · 5 hour: 19% left"]);
    let [pins_x, _, pins_w, _] = find(&rt, "chrome-usage-pins").unwrap();
    assert!(pins_x + pins_w <= 1180., "the pins stay inside the window");
    let actions = find(&rt, "chrome-actions").unwrap();
    for count in [3, 1, 0, 1, 2, 3] {
        rt.state.surfaces.pin_usage_for_test(["codex", "claudeAgent", "grok"][..count]
            .iter().map(|id| id.to_string()).collect());
        rt.invalidate();
        for _ in 0..30 {
            rt.frame(1. / 60.);
            assert_eq!(find(&rt, "chrome-actions").unwrap(), actions);
            for e in rt.elements().iter().filter(|e| e.key.as_deref().is_some_and(|k| k.starts_with("chrome-usage-pin"))) {
                assert!(e.rect[0] + e.rect[2] <= actions[0] - 8., "overlap at {count} pins: {:?}", e.rect);
            }
        }
    }
    rt.state.work_area_state.show_browser();
    rt.state.browser.new_tab("https://example.com/");
    let check_panes = |rt: &Runtime<State>| {
        let [sx, _, sw, _] = find(rt, "sidebar-toggle").unwrap();
        let lane = sx + sw + 8.;
        let pins = find(rt, "chrome-usage-pins");
        if rt.state.work_area && !rt.state.work_area_state.bench.split() {
            assert!(pins.is_none(), "full-width Work hides the thread and its meters");
        } else {
            let [chat, _, width, _] = find(rt, "conversation-pane").unwrap();
            let [x, _, w, _] = pins.unwrap();
            assert!((chat.max(lane) - x).abs() <= 1. && x + w <= chat + width, "pins {x} thread {chat}");
        }
        if rt.state.work_area {
            let [pane, _, _, _] = find(rt, "work-area-page").unwrap();
            let [x, _, w, _] = find(rt, "work-area-tabs").unwrap();
            assert!((x - pane.max(lane)).abs() <= 1., "tabs {x} pane {pane}");
            let [actions_x, _, actions_w, _] = find(rt, "chrome-actions").unwrap();
            if rt.state.work_area_state.bench.split() {
                assert!(actions_x + actions_w <= x);
                assert!(x + w <= find(rt, "work-area").unwrap()[0] - 8.);
            } else {
                assert!(x + w <= actions_x - 8.);
            }
        }
    };
    for key in ["work-area", "sidebar-toggle", "sidebar-toggle", "work-area"] {
        press(&mut rt, key);
        settle(&mut rt);
        check_panes(&rt);
    }
    for width in [940., 1024., 1900.] {
        rt.set_viewport((width, 760.), 1.);
        settle(&mut rt);
        press(&mut rt, "work-area");
        settle(&mut rt);
        check_panes(&rt);
        press(&mut rt, "work-area");
        settle(&mut rt);
    }
    rt.set_viewport((1180., 760.), 1.);
    settle(&mut rt);
    if let Some(path) = std::env::var_os("TOT_PIN_CAPTURE") {
        let gpu = rune::Gpu::headless();
        let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        let target = rune::render::Offscreen::new(&gpu.device, 1180, 760);
        renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
        rune::render::write_png(std::path::Path::new(&path), 1180, 760, &target.read(&gpu.device)).unwrap();
    }
    if let Some(dir) = std::env::var_os("TOT_WORK_TOGGLE_CAPTURE") {
        let gpu = rune::Gpu::headless();
        let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
        rt.state.history_loaded = true;
        rt.state.catalog.project_bots[0].workers.clear();
        rt.state.catalog.project_bots[0].attention = None;
        rt.state.catalog.project_bots[0].project_id = Some("field-notes".into());
        rt.invalidate();
        for (name, width, action) in [
            ("closed", 1180, None),
            ("open", 1180, Some("work-area")),
            ("tabs-940", 940, None),
            ("tabs-1024", 1024, None),
            ("tabs-1900", 1900, None),
            ("collapsed", 1180, Some("sidebar-toggle")),
        ] {
            rt.set_viewport((width as f32, 760.), 1.);
            if let Some(key) = action { press(&mut rt, key); }
            rt.pointer_move(480., 340.);
            settle(&mut rt);
            let target = rune::render::Offscreen::new(&gpu.device, width, 760);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            let path = std::path::PathBuf::from(&dir).join(format!("{name}.png"));
            rune::render::write_png(&path, width, 760, &target.read(&gpu.device)).unwrap();
        }
        press(&mut rt, "work-area");
        settle(&mut rt);
    }
    press(&mut rt, "chrome-usage-pin-grok");
    settle(&mut rt);
    assert_eq!(rt.state.surfaces.active(), None);
    let grok = find(&rt, "usage-popup").unwrap();
    assert!(grok[3] > 80.);
    press(&mut rt, "chrome-usage-pin-codex");
    settle(&mut rt);
    let codex = find(&rt, "usage-popup").unwrap();
    assert!(codex[0] < grok[0] && codex[3] > grok[3]);
    capture_surface(&mut rt, "usage-popup", 1180, 760);
    press(&mut rt, "chrome-usage-pin-codex");
    assert!(rt.state.surfaces.usage_popup.is_none());
    press(&mut rt, "chrome-usage-pin-grok");
    settle(&mut rt);
    rt.pointer_down(700., 500.);
    rt.pointer_up(700., 500.);
    rt.frame(0.);
    assert!(rt.state.surfaces.usage_popup.is_none());
}

#[test]
fn the_closed_sidebar_button_never_covers_a_page_title() {
    use crate::desktop_surfaces::DesktopSurface;
    let pages: [(&str, fn(&mut State)); 5] = [
        ("Tot chat", |_| {}),
        ("Personas", |s| s.open_personas()),
        ("Review", |s| s.open_review()),
        ("Settings", |s| s.open_surface(DesktopSurface::Settings)),
        ("Project", |s| { let id = s.catalog.project_bots[0].id.clone(); s.open(Page::Project(id)); }),
    ];
    for (name, open) in pages {
        for width in [1440., 1100., 900., 600.] {
            let mut s = state("http://127.0.0.1:1", false);
            s.catalog_loaded = true;
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            open(&mut rt.state);
            rt.state.rail_hidden = true;
            rt.invalidate();
            settle(&mut rt);
            let Some(toggle) = find(&rt, "sidebar-toggle") else { continue };
            for e in rt.elements() {
                if e.exiting || e.opacity <= 0. || e.text.as_deref().is_none_or(|t| t.trim().is_empty()) { continue; }
                assert!(!overlaps(toggle, e.rect),
                    "{name} at {width}: the sidebar button {toggle:?} covers {:?} {:?} {:?}", e.key, e.text, e.rect);
            }
        }
    }
}

#[test]
fn a_worker_result_reads_as_a_compact_card_with_its_report_behind_a_toggle() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Main;
    s.messages.push(serde_json::from_value(json!({
        "id":"tot-fact:fixture", "role":"assistant",
        "text":"**Sol's update** · Run completed · Hapstack: Release Hapstack 0.7.1\n\n> Hapstack 0.7.1 is released on `origin/main`.\n>\n> The worktree was kept.\n\n_Reported by the worker._"
    })).unwrap());
    let visible = |rt: &Runtime<State>, text: &str| rt.elements().iter()
        .any(|e| !e.exiting && e.text.as_deref().is_some_and(|t| t.contains(text)));
    let mut rt = Runtime::new(s, view, (1180., 844.), Env::new(true, 1.));
    settle(&mut rt);
    let key = "entry/tot-fact:fixture";
    assert!(find(&rt, &format!("{key}/worker-result")).is_some());
    assert!(visible(&rt, "Hapstack: Release Hapstack 0.7.1") && visible(&rt, "Done"));
    assert!(visible(&rt, "Hapstack 0.7.1 is released on origin/main."), "the first lines summarize the result");
    assert!(!visible(&rt, "The worktree was kept."), "the rest of the report stays folded");
    assert!(rt.elements().iter().all(|e| e.text.as_deref().is_none_or(|text| !text.contains("Run completed"))));
    press(&mut rt, &format!("{key}/worker-result-toggle"));
    settle(&mut rt);
    assert!(visible(&rt, "The worktree was kept."), "Show report opens the full report");
}

#[test]
fn generated_attachment_waits_for_its_exact_run_and_the_sibling_text() {
    let mut s = state("http://127.0.0.1:1", false);
    s.window_actions.visible = true;
    s.history_loaded = true;
    let finished = "Release plan keeps all of the validation and rollback steps together. The final plan includes a receipt before notifying the team.";
    let rows = |pending, streaming, text: &str| {
        let file = |thread: &str, run: &str, name: &str, pending: bool| json!({
            "role": "assistant", "id": name, "text": "", "sourceThreadId": thread, "run_id": run,
            "attachmentRunPending": pending,
            "photos": [{"id": name, "name": name, "type": "file", "mimeType": "image/png", "sizeBytes": 123}],
        });
        let mut data = vec![
            file("thread", "older", "Previous-run.png", false),
            file("another-thread", "exact", "Other-thread.png", false),
            file("thread", "exact", "Generated.png", pending),
        ];
        if !text.is_empty() {
            data.push(json!({"role":"assistant","id":"same-run-text","text":text,
                "sourceThreadId":"thread","run_id":"exact","streaming":streaming}));
        }
        data.into_iter().map(|row| serde_json::from_value(row).unwrap()).collect()
    };
    s.messages = rows(true, false, "");
    let mut rt = Runtime::new(s, view, (1100., 740.), Env::new(true, 1.));
    let file = |rt: &Runtime<State>, name: &str| {
        rt.elements().iter().any(|node| node.text.as_deref() == Some(name))
    };
    let frame = |rt: &mut Runtime<State>, now| {
        super::poll_stream_reveal(&mut rt.state, now);
        rt.invalidate();
        rt.frame(1. / 60.);
    };
    frame(&mut rt, 0.);
    assert!(!file(&rt, "Generated.png"), "host marks the early sibling before any prose arrives");
    assert!(file(&rt, "Previous-run.png"));
    assert!(file(&rt, "Other-thread.png"));
    rt.state.messages = rows(true, true, finished);
    frame(&mut rt, 0.1);
    assert!(!file(&rt, "Generated.png"));
    rt.state.messages = rows(false, false, finished);
    frame(&mut rt, 0.15);
    assert!(rt.state.stream_reveal.shown("same-run-text").is_some());
    assert!(!file(&rt, "Generated.png"), "terminal status alone must not bypass the visual drain");
    for step in 10..80 {
        frame(&mut rt, f64::from(step) / 60.);
    }
    assert!(file(&rt, "Generated.png"));
    rt.state.messages = rows(false, false, "");
    frame(&mut rt, 1.4);
    assert!(file(&rt, "Generated.png"), "a final attachment-only run does not need a text reply");

    let page = crate::host::HistoryPage::from_thread_event(r#"{"items":[{
        "type":"assistant_message","itemId":"generated","text":"","runId":"run","sourceThreadId":"worker",
        "attachmentRunPending":true,"photos":[{"id":"image","name":"Generated.png","type":"image"}]
    }]}"#, false).unwrap();
    assert!(page.messages[0].attachment_run_pending);
    assert_eq!(page.messages[0].thread_run(), Some(("worker", "run")));
}

#[test]
fn chat_find_opens_the_nearest_earlier_result_without_losing_focus() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        earlier_pages: [
            json!({"messages":[{"role":"user","id":"gap1","text":"Other"}],"hasOlder":true,"cursor":"40"}),
            json!({"messages":[],"hasOlder":true,"cursor":"30"}),
        ].into(),
        history: (0..50).map(|i| json!({"id":format!("old{i}"),"role":"assistant",
            "text":if i == 5 || i == 20 { "Needle" } else { "Other" }})).collect(),
        ..Default::default()
    }));
    let mut s = state(&serve_attachment_host(fixture), false);
    s.next_read = f64::MAX;
    s.history_loaded = true;
    s.transcript_windowed = Some(true);
    s.older = Some(HistoryCursor::Main("50".into()));
    s.messages = vec![reply("needle")];
    s.editor = TextEdit::new("unsent");
    let mut rt = Runtime::new(s, view, (495., 670.), Env::new(true, 1.));
    rt.on_key = Some(crate::on_key);
    rt.poll = Some(poll);
    settle(&mut rt);
    rt.key(chord('f'));
    settle(&mut rt);
    rt.key(KeyEvent { key: Key::Text("needle".into()), mods: Default::default() });
    settle(&mut rt);
    assert_eq!(rt.state.chat_find.current.as_deref(), Some("entry/needle"));
    press(&mut rt, "chat-find-earlier");
    pump(&mut rt, "nearest older result", |s| s.chat_find.current.as_deref() == Some("entry/old20"));
    settle(&mut rt);
    assert!(!rt.state.chat_find.searching());
    assert_eq!(rt.state.older_messages.len(), 51);
    capture_surface(&mut rt, "history-match", 495, 670);
    assert!(find(&rt, "chat-find-earlier").is_none());
    assert!(rt.elements().into_iter().any(|e| e.key.as_deref() == Some("chat-find-query") && e.focused));
    assert!((0. ..670.).contains(&find(&rt, "entry/old20").unwrap()[1]));
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    settle(&mut rt);
    assert!(!rt.state.chat_find.open);
    assert_eq!(rt.state.editor.text, "unsent");
}

#[test]
fn chat_find_limits_automatic_pages_and_can_resume_or_stop() {
    use std::sync::{Arc, Mutex};
    let fixture = Arc::new(Mutex::new(AttachmentHost {
        earlier_pages: (1..=12).rev().map(|i| json!({
            "messages":[],"hasOlder":true,"cursor":i.to_string()
        })).collect(),
        ..Default::default()
    }));
    let mut s = state(&serve_attachment_host(fixture.clone()), false);
    s.next_read = f64::MAX;
    s.history_loaded = true;
    s.older = Some(HistoryCursor::Main("13".into()));
    s.messages = vec![reply("other")];
    let mut rt = Runtime::new(s, view, (395., 670.), Env::new(true, 1.));
    rt.on_key = Some(crate::on_key);
    rt.poll = Some(poll);
    settle(&mut rt);
    rt.key(chord('f'));
    settle(&mut rt);
    rt.key(KeyEvent { key: Key::Text("missing".into()), mods: Default::default() });
    settle(&mut rt);
    press(&mut rt, "chat-find-earlier");
    pump(&mut rt, "end of search batch", |s| !s.chat_find.searching());
    assert_eq!(fixture.lock().unwrap().earlier_pages.len(), 4);
    settle(&mut rt);
    assert!(find(&rt, "load-earlier").is_none());
    assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some("Continue")));
    capture_surface(&mut rt, "history-continue", 395, 670);
    rt.poll = None;
    press(&mut rt, "chat-find-earlier");
    assert!(rt.state.chat_find.searching());
    settle(&mut rt);
    press(&mut rt, "chat-find-earlier");
    assert!(!rt.state.chat_find.searching());
    rt.poll = Some(poll);
    pump(&mut rt, "outstanding read", |s| s.older == Some(HistoryCursor::Main("4".into())));
    settle(&mut rt);
    assert_eq!(fixture.lock().unwrap().earlier_pages.len(), 3);
}

#[test]
fn chat_find_reveals_loaded_matches_and_preserves_the_draft() {
    let mut s = state("http://127.0.0.1:1", false);
    s.history_loaded = true;
    s.transcript_windowed = Some(true);
    s.editor = TextEdit::new("draft");
    s.messages = serde_json::from_value(json!((0..80).map(|i| json!({
        "id":format!("find-{i}"), "role":"assistant",
        "text": match i { 4 => "Needle’s eye".to_owned(), 62 => "Needle's eye".to_owned(), _ => format!("Other {i}") }
    })).collect::<Vec<_>>())).unwrap();
    let mut rt = Runtime::new(s, view, (1100., 735.), Env::new(true, 1.));
    rt.on_key = Some(crate::on_key);
    settle(&mut rt);
    rt.key(chord('f'));
    settle(&mut rt);
    rt.key(KeyEvent { key: Key::Text("needle’s".into()), mods: Default::default() });
    settle(&mut rt);
    assert_eq!(rt.state.chat_find.current.as_deref(), Some("entry/find-62"));
    rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
    settle(&mut rt);
    assert_eq!(rt.state.chat_find.current.as_deref(), Some("entry/find-4"));
    let y = find(&rt, "entry/find-4").unwrap()[1];
    assert!((0. ..735.).contains(&y), "offscreen result at {y}");
    rt.key(KeyEvent { key: Key::Escape, mods: Default::default() });
    settle(&mut rt);
    assert!(!rt.state.chat_find.open);
    assert_eq!(rt.state.editor.text, "draft");
}

#[test]
fn peer_project_exchanges_show_both_directions_in_the_callers_thread() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    let item: transcript::ThreadItem = serde_json::from_value(json!({
        "itemId":"consult", "type":"assistant_message", "text":"Messaged Editor",
        "consultation":{"id":"editor","name":"Editor","threadId":"tot-persona:editor",
            "request":"Draft a release note.","reply":"The inbox now shows recent messages.","from":"Field Notes"}
    })).unwrap();
    s.messages = vec![item.present(true).unwrap()];
    let mut rt = Runtime::new(s, view, (1100.,734.), Env::new(true,1.));
    settle(&mut rt);
    assert!(find(&rt,"messaged/consult").is_some());
    assert!(find(&rt,"received/consult").is_some());
    for text in ["Messaged", "Message from"] {
        assert!(rt.elements().iter().any(|e| e.text.as_deref() == Some(text)));
    }
    assert!(!rt.elements().iter().any(|e| matches!(e.text.as_deref(),
        Some("Draft a release note." | "The inbox now shows recent messages." | "Open persona"))));
    press(&mut rt, "received/consult");
    settle(&mut rt);
    assert_eq!(rt.state.page, Page::Persona { id: "editor".into(), thread: None });
    let mut s = state("http://127.0.0.1:1", false);
    s.page = rt.state.page.clone();
    s.catalog.project_bots[0].threads.push(serde_json::from_value(json!({"threadId":"release"})).unwrap());
    s.messages = vec![serde_json::from_value::<transcript::ThreadItem>(json!({
        "itemId":"question","type":"user_message","createdBy":"agent","text":"Draft a release note.",
        "senderThreadId":"release","senderIdentity":{"kind":"projectBot","name":"Field Notes","id":"project"}
    })).unwrap().present(true).unwrap()];
    let mut rt = Runtime::new(s, view, (1100.,734.), Env::new(true,1.));
    settle(&mut rt);
    press(&mut rt, "entry/question/sender-heading");
    settle(&mut rt);
    assert_eq!(rt.state.page, Page::ProjectThread { project: "project".into(), thread: "release".into() });
}

#[test]
fn main_project_exchanges_expand_only_the_selected_report() {
    let mut s = many_projects(10);
    let names = ["Juniper Notes", "Atlas", "Mosaic", "Lighthouse", "Relay", "Orbit", "Field Guide", "Beacon", "Harbor", "Pocket Studio"];
    let bots: Vec<_> = names.iter().enumerate().map(|(i,n)| json!({"name":n,"id":format!("p{i}"),"threadId":format!("t{i}"),"request":"Add ten new short stories and preserve existing files.","reply":"Created and verified ten new stories. The original eleven are unchanged."})).collect();
    s.messages = serde_json::from_value(json!([{"id":"msg","role":"user","text":"10 more stories in each","projectHandoffs":bots},{"id":"response","role":"assistant","text":"All ten projects reported back. Each added ten stories."}])).unwrap();
    let mut rt = Runtime::new(s, view, (1100.,734.), Env::new(true,1.));
    settle(&mut rt);
    assert!(find(&rt,"messaged/msg/p0").is_none());
    press(&mut rt,"messaged/msg");
    settle(&mut rt);
    press(&mut rt,"messaged/msg/p0");
    settle(&mut rt);
    capture_surface(&mut rt,"exchange",1100,734);
    assert_eq!(rt.elements().iter().filter(|e| e.text.as_deref() == Some("Reported back to Tot")).count(), 1);
    assert!(rt.elements().iter().any(|e|e.text.as_deref().is_some_and(|t|t.starts_with("Created and verified"))));
}

#[test]
fn source_chat_card_opens_the_source_pull_in_the_work_area() {
    let mut s = main_activity_fixture();
    let url = "https://source.tanstack.com/@acme/demo/pull/1";
    s.review.load_for_test(json!({"pullEvents": [{
        "key":"source.tanstack.com/acme/demo#1",
        "ref":{"host":"source.tanstack.com","projectId":"demo","repository":"acme/demo","number":1},
        "projectTitle":"Demo","title":"Fix sidebar","state":"open","url":url,"createdAt":"2026-12-08T10:00:00Z"
    }]}), None);
    let mut rt = Runtime::new(s, view, (980., 650.), Env::new(true, 1.));
    settle(&mut rt);
    press(&mut rt, "chat-review/source.tanstack.com/acme/demo#1");
    assert!(rt.state.work_area);
    assert_eq!(rt.state.work_area_state.take_open_url().as_deref(), Some(url));
}

#[test]
fn bot_exchange_receipts_open_independently_around_tots_reply() {
    let mut s = state("http://127.0.0.1:1", false);
    let bot = json!({"id":"project","name":"Field Notes","threadId":"bot-thread",
        "request":"Check the index and verify each link.","reply":"All links are working."});
    s.messages = serde_json::from_value(json!([
        {"id":"ask","role":"user","text":"Can you check the index?","projectHandoffs":[bot]},
        {"id":"sent","role":"assistant","text":"I asked Field Notes to check the index and verify each link."},
        {"id":"answer","role":"assistant","text":"Field Notes verified all 24 links. The index is ready.","projectHandoffs":[bot]}
    ])).unwrap();
    let mut rt = Runtime::new(s, view, (980., 650.), Env::new(true,1.));
    settle(&mut rt);
    capture_surface(&mut rt, "bot-tags", 980, 650);
    assert!(find(&rt,"messaged/ask").unwrap()[1] < find(&rt,"received/answer").unwrap()[1]);
    press(&mut rt,"received/answer");
    settle(&mut rt);
    assert!(rt.state.expanded_messages.contains("received/answer"));
    assert!(!rt.state.expanded_messages.contains("messaged/ask"));
    press(&mut rt, "received/answer");
    settle(&mut rt);
    let [x, y, _, h] = rt.elements().into_iter().find(|e|
        e.text.as_deref().is_some_and(|text| text.starts_with("Field Notes verified"))).unwrap().rect;
    rt.pointer_move(x + 12., y + h / 2.);
    rt.pointer_down(x + 12., y + h / 2.);
    rt.pointer_up(x + 12., y + h / 2.);
    settle(&mut rt);
    assert_eq!(rt.state.page, Page::Project("project".into()));
}

#[test]
fn project_receipt_and_later_review_share_one_incoming_row() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.messages = [
        json!({"itemId":"incoming","type":"user_message","clientRequestId":"same-input","runId":"lead",
            "senderIdentity":{"kind":"main","name":"Tot"},"text":"Check the layout."}),
        json!({"itemId":"review","type":"assistant_message","runId":"review","projectRequestId":"same-input",
            "projectRequest":"Check the layout.","text":"Checked the layout."}),
        json!({"itemId":"direct","type":"user_message","text":"My direct request."}),
        json!({"itemId":"queued","type":"user_message","clientRequestId":"follow-up","runId":"next",
            "senderIdentity":{"kind":"main","name":"Tot"},"queueStatus":"queued","text":"Also check the sidebar."}),
    ].into_iter().map(|value| serde_json::from_value::<transcript::ThreadItem>(value).unwrap().present(true).unwrap()).collect();
    let mut rt = Runtime::new(s, view, (980., 650.), Env::new(true,1.));
    settle(&mut rt);
    capture_surface(&mut rt, "project-prompts", 980, 650);
    for (id, text) in [("incoming", "Check the layout."), ("queued", "Also check the sidebar.")] {
        let [x, _, width, _] = find(&rt, &format!("entry/{id}")).unwrap();
        let [sx, _, sw, _] = find(&rt, &format!("entry/{id}/sender-heading")).unwrap();
        assert!((sx + sw / 2. - (x + width / 2.)).abs() <= 1., "{id} sender should be centered");
        assert!(!rt.elements().iter().any(|el| el.text.as_deref() == Some(text)));
    }
    assert!(find(&rt, "entry/queued/delivery-status").is_some());
    assert!(find(&rt, "received/entry/review").is_none());
    let [left, _, width, _] = find(&rt, "entry/review").unwrap();
    let [x, _, w, _] = find(&rt, "messaged/entry/review").unwrap();
    assert!((x + w / 2. - left - width / 2.).abs() <= 1.);
    let reply = rt.elements().into_iter().find(|el| el.text.as_deref() == Some("Checked the layout.")).unwrap();
    assert!((reply.rect[0] - left).abs() <= 1.);
    assert!(rt.elements().iter().any(|el| el.text.as_deref() == Some("My direct request.")));
    assert!(find(&rt, "received/entry/direct").is_none());
}

#[test]
fn project_tot_activity_restores_missing_marker_and_keeps_the_reply_visible() {
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.messages = serde_json::from_value(json!([
        {"id":"report","role":"assistant","text":"Checked the layout.","projectRequest":"Check the layout.",
         "sourceThreadId":"bot-thread","runId":"run"},
        {"id":"direct","role":"assistant","text":"Your direct reply."}
    ])).unwrap();
    let mut rt = Runtime::new(s, view, (980., 650.), Env::new(true,1.));
    settle(&mut rt);
    assert!(find(&rt, "entry/direct").is_some());
    assert!(find(&rt, "received/entry/report").is_some());
    let [x, _, _, _] = find(&rt, "entry/report").unwrap();
    assert!(!rt.elements().iter().any(|el| el.text.as_deref() == Some("Check the layout.")));
    for text in ["Checked the layout.", "Your direct reply."] {
        let reply = rt.elements().into_iter().find(|el| el.text.as_deref() == Some(text)).unwrap();
        assert!((reply.rect[0] - x).abs() <= 1.);
    }
    press(&mut rt, "messaged/entry/report");
    settle(&mut rt);
    assert_eq!(rt.state.page, Page::Main);
}

#[test]
fn project_chat_stays_mounted_through_work_area_toggle() {
    let mut s = main_activity_fixture();
    s.page = Page::Project("project".into());
    s.rail_hidden = true;
    s.catalog.project_bots[0].project_id = Some("tot".into());
    s.show_project_pulls("tot", "Tot", None);
    s.close_work_area();
    s.review.load_for_test(json!({"pullEvents": [{
        "key": "tot#7", "ref": {"projectId":"tot","repository":"me/tot","number":7},
        "projectTitle":"Tot", "title":"Fix sidebar", "state":"merged",
        "url":"https://github.com/me/tot/pull/7", "createdAt":"2026-12-08T10:00:00Z"
    }]}), None);
    s.messages = numbered_replies(0, 3);
    s.messages[0].text = "I put the pull request in the Work area so you can read the changes next to our conversation. The files are grouped by folder, with the most recent edits at the top.".into();
    s.messages[1].text = (s.messages[0].text.clone() + " ").repeat(12);
    s.messages[2].role = "user".into();
    let mut rt = Runtime::new(s, view, (1240., 680.), Env::new(true, 1.));
    for font in APP_FONTS { rt.add_font(*font); }
    rt.set_font_families(APP_FAMILIES.0, APP_FAMILIES.1);
    rt.poll = Some(|s: &mut State, now, tx| s.poll_work_area_reveal(now, tx));
    settle(&mut rt);
    let chat_path = |rt: &Runtime<State>| {
        let mut panes = rt.elements().into_iter().filter(|e| e.key.as_deref() == Some("conversation-pane"));
        let pane = panes.next().unwrap();
        assert!(!pane.exiting && panes.next().is_none(), "chat must not cross-fade with a second copy");
        pane.path
    };
    let path = chat_path(&rt);
    let reply = |rt: &Runtime<State>| find(rt, "entry/reply-0").unwrap();
    for _ in 0..2 {
        let [start, _, width, height] = reply(&rt);
        press(&mut rt, "work-area");
        rt.frame(1. / 60.);
        assert_eq!(chat_path(&rt), path);
        let mut frames = vec![reply(&rt)];
        let mut clearances = Vec::new();
        for _ in 0..45 {
            rt.frame(1. / 60.);
            let row = reply(&rt);
            let [x, _, w, _] = find(&rt, "chat-review/tot#7").unwrap();
            assert!((x + w / 2. - row[0] - row[2] / 2.).abs() <= 1., "merge badge detached from column");
            let long = find(&rt, "entry/reply-1").unwrap();
            let next = find(&rt, "entry/reply-2").unwrap();
            let right = row[0] + row[2];
            assert!((next[0] + next[2] - right).abs() <= 1., "sent row detached from column at {next:?}, expected {right}");
            clearances.push((long[2], next[1] - long[1]));
            frames.push(row);
        }
        settle(&mut rt);
        let [end, _, new_width, new_height] = reply(&rt);
        let long = find(&rt, "entry/reply-1").unwrap();
        assert!(clearances.iter().all(|&(w, space)| w != long[2] || space >= long[3]),
            "the full last line must fit before the next message");
        let mut widths = vec![width];
        widths.extend(frames.iter().map(|r| r[2]));
        widths.dedup();
        assert_eq!(widths, [width, new_width], "each toggle should rewrap once");
        assert!((height - new_height).abs() > 10., "fixture must wrap to another line");
        assert!(frames.iter().all(|r| r[2] == new_width && r[3] == new_height), "expected {new_width} × {new_height} from first frame, got {frames:?}");
        assert!(frames.iter().any(|&[x, ..]| start.min(end) < x && x < start.max(end)));
        assert!(frames.iter().all(|&[x, ..]| (start.min(end) - 1. ..=start.max(end) + 1.).contains(&x)),
            "message jumped outside its travel as the slide settled");
    }
}
