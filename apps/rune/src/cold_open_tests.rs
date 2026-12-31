use super::tests::{find, press, state};
use super::*;
use rune::{Env, Runtime};
use rune::render::{Offscreen, Renderer, OFFSCREEN_FORMAT, write_png};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::{Arc, mpsc},
    thread,
    time::Instant,
};

fn fixture_catalog() -> Value {
    json!({
        "latestReplyId": "reply-49",
        "projectBots": [{
            "id": "project", "name": "Field Notes", "threadId": "bot-thread",
            "latestReplyId": "reply-49"
        }]
    })
}

fn fixture_response(path: &str) -> (&'static str, String) {
    let rows = (0..50).map(|index| {
        let id = format!("reply-{index}");
        let text = format!(
            "Fixture reply {index}.\n\n{}",
            "A synthetic update with a **decision**. ".repeat(14)
        );
        if path.starts_with("/api/agent?") {
            json!({"type":"assistant_message","itemId":id,"messageId":id,"text":text})
        } else {
            json!({"role":"assistant","id":id,"text":text})
        }
    });
    let value = if path == "/api/act-as" || path.starts_with("/api/act-as?") {
        fixture_catalog()
    } else if path.starts_with("/api/messages?") {
        json!({"messages":rows.collect::<Vec<_>>()})
    } else if path.starts_with("/api/agent?") && path.contains("threadId=bot-thread") {
        json!({"items":rows.collect::<Vec<_>>()})
    } else {
        return ("404 Not Found", "{}".into());
    };
    ("200 OK", value.to_string())
}

type Observation = (&'static str, Instant, Instant, usize);

fn serve(catalog_delay: Duration) -> (String, mpsc::Receiver<Observation>) {
    serve_with(catalog_delay, fixture_response)
}

fn serve_with(
    catalog_delay: Duration,
    response: impl Fn(&str) -> (&'static str, String) + Send + Sync + 'static,
) -> (String, mpsc::Receiver<Observation>) {
    serve_history_fixture(catalog_delay, None, response)
}

fn serve_history_fixture(
    catalog_delay: Duration,
    bytes_per_ms: Option<usize>,
    response: impl Fn(&str) -> (&'static str, String) + Send + Sync + 'static,
) -> (String, mpsc::Receiver<Observation>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (sent, observed) = mpsc::channel();
    let response = Arc::new(response);
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let sent = sent.clone();
            let response = response.clone();
            thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let path = request.split_whitespace().nth(1).unwrap_or("");
                let mut accepts_gzip = false;
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n <= 2 {
                        break;
                    }
                    accepts_gzip |= line.trim().eq_ignore_ascii_case("accept-encoding: gzip");
                    line.clear();
                }
                let received = Instant::now();
                let family = if path.starts_with("/api/act-as") {
                    thread::sleep(catalog_delay);
                    "catalog"
                } else if path.starts_with("/api/messages?") {
                    "main"
                } else if path.starts_with("/api/agent?") {
                    "project"
                } else {
                    "other"
                };
                let (status, body) = response(path);
                let rate = bytes_per_ms.filter(|_| family == "project");
                let mut body = body.into_bytes();
                let mut encoding = "";
                if rate.is_some() && accepts_gzip && body.len() >= 1024 {
                    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
                    gzip.write_all(&body).unwrap();
                    let encoded = gzip.finish().unwrap();
                    if encoded.len() < body.len() {
                        body = encoded;
                        encoding = "Content-Encoding: gzip\r\n";
                    }
                }
                let wrote = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{encoding}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len())
                    .and_then(|()| {
                        let started = Instant::now();
                        let shaped = rate.filter(|&rate| rate > 0);
                        for (index, chunk) in body.chunks(shaped.map_or(body.len().max(1), |rate| rate * 4)).enumerate() {
                            if shaped.is_some() {
                                let due = started + Duration::from_millis(4 * (index as u64 + 1));
                                thread::sleep(due.saturating_duration_since(Instant::now()));
                            }
                            stream.write_all(chunk)?;
                        }
                        Ok(())
                    });
                if wrote.is_ok() && status == "200 OK" {
                    let _ = sent.send((family, received, Instant::now(), body.len()));
                }
            });
        }
    });
    (endpoint, observed)
}

#[test]
fn warm_project_switch_paints_the_cached_tail_before_history_refresh() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let reply = |id: &str, n| format!("{id}-reply-{n}");
    let catalog = move |head| json!({
        "projectBots": (["orchard", "river"].map(|id| json!({
            "id": id, "name": id, "threadId": id, "latestReplyId": reply(id, head)
        })))
    });
    let head = Arc::new(AtomicUsize::new(1799));
    let server_head = head.clone();
    let (endpoint, _) = serve_with(Duration::ZERO, move |path| {
        let end = server_head.load(Ordering::Relaxed);
        if path.starts_with("/api/act-as") { return ("200 OK", catalog(end).to_string()); }
        let Some(id) = ["orchard", "river"].into_iter()
            .find(|id| path.starts_with(&format!("/api/agent?threadId={id}&"))) else {
            return ("404 Not Found", "{}".into());
        };
        if end == 0 { return ("403 Forbidden", "{}".into()); }
        if end > 1799 { thread::sleep(Duration::from_millis(400)); }
        let items: Vec<_> = (end - 49..=end).flat_map(|index| [
            json!({"type":"user_message","itemId":format!("{id}-ask-{index}"),"text":"How did the validation go?"}),
            json!({"type":"assistant_message","itemId":reply(id,index),"messageId":reply(id,index),
                "text": format!("**{id} report {index}.**\n\n{}", "Checked the boundary and recorded follow-up work. ".repeat(8))}),
        ]).collect();
        ("200 OK", json!({"items":items,"historyBefore":2*(end-49)}).to_string())
    });
    let mut s = state(&endpoint, false);
    s.refreshed(Ok(serde_json::from_value(catalog(1799)).unwrap()));
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    s.read_receipts = ["orchard", "river"].map(|id| (id.to_owned(), reply(id, 1799))).into();
    let mut rt = Runtime::new(s, view, (860., 734.), Env::new(true, 1.));
    let mut snapshots = None;
    rt.poll = Some(poll);
    rt.frame(0.);
    let open = |rt: &mut Runtime<State>, id: &str| {
        press(rt, &format!("project/{id}"));
    };
    for id in ["orchard", "river"] {
        open(&mut rt, id);
        drive(&mut rt, Instant::now(), id, |rt| find(rt, &format!("entry/{}", reply(id,1799))).is_some());
        assert!(rt.state.transcript_scroll.get().unwrap().at_end());
    }
    for round in 1..=3 {
        let latest = 1799 + round;
        head.store(latest, Ordering::Relaxed);
        rt.update(|s, _| { s.refreshed(Ok(serde_json::from_value(catalog(latest)).unwrap())); });
        for (id, other) in [("orchard", "river"), ("river", "orchard")] {
            let start = Instant::now();
            open(&mut rt, id);
            let loading = find(&rt, "transcript-opening").is_some();
            let cache = find(&rt, &format!("entry/{}", reply(id,latest-1))).is_some();
            let first_frame_ms = start.elapsed().as_millis();
            assert!(!loading && cache, "warm {id} first frame at {first_frame_ms} ms: loading={loading}, cached_tail={cache}");
            assert!(rt.state.messages.iter().all(|message| message.id.as_deref().is_none_or(|key| key.starts_with(id))));
            let other_key = format!("entry/{}", reply(other,latest-1));
            assert!(!rt.elements().iter().any(|element| element.key.as_deref() == Some(&other_key)
                && element.visible[2] > 0. && element.visible[3] > 0.),
                "outgoing {other} reply is still visible when {id} opens");
            assert!(rt.state.transcript_scroll.get().unwrap().at_end());
            if round == 3 && id == "river" { project_switch_snapshot(&mut rt, &mut snapshots, "cached", (860, 734)); }
            let fresh = drive(&mut rt, start, "fresh project reply", |rt|
                find(rt, &format!("entry/{}", reply(id,latest))).is_some());
            let [_, top, _, height] = find(&rt, "transcript").unwrap();
            let [_, divider, _, divider_height] = find(&rt, "unread-divider").unwrap();
            let [_, first, ..] = find(&rt, &format!("entry/{}", reply(id,latest))).unwrap();
            assert!(divider >= top && divider + divider_height <= first && first < top + height,
                "unread divider and first unread should land together in the viewport: top={top}, divider={divider}, first={first}");
            println!("round {round} {id}: cached first frame {first_frame_ms} ms, fresh unread reply {} ms", fresh.duration_since(start).as_millis());
            if round == 3 && id == "river" { project_switch_snapshot(&mut rt, &mut snapshots, "fresh", (860, 734)); }
            rt.update(|s, tx| s.jump_to_latest(tx));
            drive(&mut rt, start, "read receipt", |rt| rt.state.read_receipts[id] == reply(id,latest));
        }
    }
    head.store(0, Ordering::Relaxed);
    open(&mut rt, "orchard");
    drive(&mut rt, Instant::now(), "access revoked", |rt| {
        matches!(rt.state.history_error, Some(HistoryNotice::Failed(_)))
    });
    assert!(find(&rt, "entry/orchard-reply-1802").is_none());
}

fn project_switch_snapshot(
    rt: &mut Runtime<State>, snapshots: &mut Option<(rune::Gpu, Renderer, Offscreen)>, name: &str,
    (width, height): (u32, u32),
) {
    let Some(dir) = std::env::var_os("TOT_PROJECT_SWITCH_SNAPSHOT_DIR") else { return; };
    let (gpu, renderer, target) = snapshots.get_or_insert_with(|| {
        let gpu = rune::Gpu::headless();
        let renderer = Renderer::new(&gpu.device, OFFSCREEN_FORMAT);
        let target = Offscreen::new(&gpu.device, width, height);
        (gpu, renderer, target)
    });
    renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, target, rt);
    let out = std::path::PathBuf::from(dir).join(format!("{name}.png"));
    write_png(&out, width, height, &target.read(&gpu.device)).unwrap();
}

fn drive(
    rt: &mut Runtime<State>,
    start: Instant,
    label: &str,
    mut check: impl FnMut(&Runtime<State>) -> bool,
) -> Instant {
    loop {
        rt.frame(start.elapsed().as_secs_f64());
        if check(rt) {
            return Instant::now();
        }
        assert!(
            start.elapsed() < Duration::from_secs(6),
            "{label} never arrived"
        );
        rt.update(|_, tx| tx.request_poll());
        thread::sleep(Duration::from_millis(2));
    }
}

fn first_switch_with_prefetch(rows: usize, delay_ms: u64, expire_opening: bool) -> Value {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let (requested, requests) = mpsc::channel();
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    let head = if rows == 8 { 7 } else { 1799 };
    let tail = format!("entry/project-{head}");
    let (endpoint, served) = serve_with(Duration::ZERO, move |path| {
        if path.starts_with("/api/agent?threadId=bot-thread&") {
            calls.fetch_add(1, Ordering::Relaxed);
            let _ = requested.send(Instant::now());
            thread::sleep(Duration::from_millis(delay_ms));
            let items: Vec<_> = (head + 1 - rows..=head).map(|n| json!({
                "type": "assistant_message", "itemId": format!("project-{n}"),
                "messageId": format!("project-{n}"),
                "text": format!("**Project note {n}.**\n\n{}", "Fixture decision. ".repeat(if rows == 8 { 8 } else { 120 })),
            })).collect();
            let cursor = (rows > 8).then_some(head + 1 - rows);
            return ("200 OK", json!({"items": items, "historyBefore": cursor}).to_string());
        }
        fixture_response(path)
    });
    let mut s = state(&endpoint, false);
    s.refreshed(Ok(serde_json::from_value(fixture_catalog()).unwrap()));
    s.history_loaded = true;
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    rt.state.warm_recent_project();
    let requested_at = requests.recv_timeout(Duration::from_secs(2)).unwrap();
    thread::sleep(Duration::from_millis(delay_ms / 2));
    let visible = |rt: &Runtime<State>, key: &str| rt.elements().iter().any(|el|
        el.key.as_deref() == Some(key) && !el.exiting && el.opacity > 0. && el.visible[3] > 0.);
    let click = Instant::now();
    press(&mut rt, "project/project");
    if expire_opening {
        rt.update(|s, tx| {
            s.transcript_opening.as_mut().unwrap().expires = Instant::now();
            tx.request_poll();
        });
    }
    let mut loading = false;
    let mut reconnecting = false;
    let usable = drive(&mut rt, click, "cold project frame", |rt| {
        loading |= visible(rt, "transcript-opening");
        reconnecting |= visible(rt, "history-reconnecting");
        visible(rt, &tail)
    });
    assert_eq!(rt.state.messages.len(), rows);
    assert!(rt.state.transcript_scroll.get().unwrap().at_end());
    assert_eq!(rt.state.older.is_some(), rows > 8);
    assert!(!visible(&rt, "history-reconnecting"));
    let count_at_paint = count.load(Ordering::Relaxed);
    let history = served.try_iter().filter(|(family, ..)| *family == "project").collect::<Vec<_>>();
    assert!(!history.is_empty());
    press(&mut rt, "main");
    let revisit = Instant::now();
    press(&mut rt, "project/project");
    assert!(!visible(&rt, "transcript-opening"));
    let warm = drive(&mut rt, revisit, "cached project frame", |rt| visible(rt, &tail));
    json!({
        "rows": rows, "hostDelayMs": delay_ms, "hostBytes": history[0].3,
        "prefetchHeadStartMs": click.duration_since(requested_at).as_millis(),
        "clickToHistoryMs": history.last().unwrap().2.saturating_duration_since(click).as_millis(),
        "firstFrameMs": usable.duration_since(click).as_millis(),
        "warmFrameMs": warm.duration_since(revisit).as_millis(),
        "readsAtFirstFrame": count_at_paint, "loading": loading, "reconnecting": reconnecting,
    })
}

#[test]
fn first_switch_reuses_started_project_prefetch_without_claiming_reconnect() {
    let sample = first_switch_with_prefetch(50, 600, true);
    println!("{sample}");
    assert_eq!(sample["readsAtFirstFrame"], 1, "a started prefetch is the same authorized read");
    assert_eq!(sample["reconnecting"], false, "the host has not reported an interruption");
    assert_eq!(sample["loading"], true);
}

#[test]
fn first_switch_shows_a_confirmed_interruption_in_the_transcript() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let offline = Arc::new(AtomicBool::new(true));
    let backend = offline.clone();
    let (endpoint, _) = serve_with(Duration::ZERO, move |path| {
        if path.starts_with("/api/agent?threadId=bot-thread&") && backend.load(Ordering::Relaxed) {
            return ("503 Service Unavailable", json!({"code": "conversation-backend-unavailable"}).to_string());
        }
        fixture_response(path)
    });
    let mut s = state(&endpoint, false);
    s.refreshed(Ok(serde_json::from_value(fixture_catalog()).unwrap()));
    s.next_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    let start = Instant::now();
    press(&mut rt, "project/project");
    drive(&mut rt, start, "reconnect notice", |rt| find(rt, "history-reconnecting").is_some());
    let [_, top, _, height] = find(&rt, "transcript").unwrap();
    let [_, notice, ..] = find(&rt, "history-reconnecting").unwrap();
    assert!((top..top + height).contains(&notice));
    assert!(find(&rt, "transcript-opening").is_none());
    offline.store(false, Ordering::Relaxed);
    drive(&mut rt, start, "authorized reply after retry", |rt| find(rt, "entry/reply-49").is_some());
    assert!(find(&rt, "history-reconnecting").is_none());
    assert!(rt.state.transcript_scroll.get().unwrap().at_end());
}

#[test]
#[ignore = "timing fixture"]
fn first_switch_prefetch_timings() {
    for (rows, delay_ms) in [(8, 360), (50, 700)] {
        println!("{}", first_switch_with_prefetch(rows, delay_ms, false));
    }
}

#[test]
fn windowed_main_restores_the_same_rows_after_project_switch() {
    let (endpoint, _) = serve_with(Duration::ZERO, |path| {
        if path.starts_with("/api/messages?") {
            let messages: Vec<_> = (0..50).map(|index| json!({
                "role": "assistant", "id": format!("reply-{index}"),
                "text": format!("Main marker {index:02}\n\n{}",
                    "A synthetic paragraph with a **decision**. ".repeat(4 + index % 9))
            })).collect();
            ("200 OK", json!({"messages": messages}).to_string())
        } else {
            fixture_response(path)
        }
    });
    let mut s = state(&endpoint, false);
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let start = Instant::now();
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    setup_workspace(&mut rt.state, Arc::new(|| {}));
    drive(&mut rt, start, "windowed Main at the latest reply", |rt| {
        rt.state.catalog_loaded && rt.state.transcript_opening.is_none()
            && rt.state.transcript_scroll.get().is_some_and(TranscriptScroll::at_end)
    });
    assert!(find(&rt, "entry/reply-49").is_some());
    assert!(find(&rt, "entry/reply-0").is_none(), "cold Main must not mount offscreen rows");
    let [x, y, w, h] = find(&rt, "transcript").unwrap();
    let visible_rows = |rt: &Runtime<State>| {
        rt.elements().into_iter().filter_map(|row| {
            let id = row.key.as_deref()?.strip_prefix("entry/reply-")?.parse::<usize>().ok()?;
            (row.visible[3] > 1. && !row.exiting).then_some((id, row.rect[1] - y))
        }).collect::<Vec<_>>()
    };
    for _ in 0..8 {
        rt.wheel(x + w / 2., y + h / 2., 200.);
        rt.frame(start.elapsed().as_secs_f64());
    }
    let before = visible_rows(&rt);
    assert!(rt.state.away_from_latest && !before.is_empty() && before.last().unwrap().0 < 49);
    let before_y = rt.state.transcript_scroll.get().unwrap().offset;
    press(&mut rt, "project/project");
    drive(&mut rt, Instant::now(), "project history", |rt| {
        matches!(rt.state.page, Page::Project(_)) && rt.state.transcript_opening.is_none() && rt.state.history_loaded
    });
    press(&mut rt, "main");
    drive(&mut rt, Instant::now(), "restored Main", |rt| {
        rt.state.page == Page::Main && rt.state.transcript_opening.is_none()
    });
    let after = visible_rows(&rt);
    let after_y = rt.state.transcript_scroll.get().unwrap().offset;
    println!("Main visible rows {before:?} at {before_y} before, {after:?} at {after_y} after");
    assert_eq!(before.iter().map(|row| row.0).collect::<Vec<_>>(), after.iter().map(|row| row.0).collect::<Vec<_>>());
    assert!(before.iter().zip(after).all(|(before, after)| (before.1 - after.1).abs() <= 2.));
}

#[test]
fn warm_main_switch_keeps_the_latest_transcript_still_from_the_first_frame() {
    for size in [(992, 696), (1120, 734)] {
        assert_stable_main_return(size);
    }
}

fn assert_stable_main_return(size: (u32, u32)) {
    let (endpoint, _) = serve_with(Duration::ZERO, |path| {
        if path.starts_with("/api/messages?") {
            let messages = (0..50).map(|index| {
                let text = match index {
                    47 => (0..30).map(|p| format!("Earlier section {p}: details and **decisions**.\n\n")).collect(),
                    48 => "An earlier prompt for Main.".into(),
                    49 => "The latest answer in Main.\n\n".repeat(5),
                    _ => format!("Earlier Main message {index}."),
                };
                json!({"role": if index == 48 { "user" } else { "assistant" },
                    "id": format!("main-{index}"), "text": text})
            }).collect::<Vec<_>>();
            return ("200 OK", json!({"messages": messages}).to_string());
        }
        if path.starts_with("/api/agent?threadId=bot-thread&") {
            thread::sleep(Duration::from_millis(350));
            return ("200 OK", json!({"items": [{
                "type": "assistant_message", "itemId": "project-tail",
                "text": "Field Notes has a short transcript."
            }]}).to_string());
        }
        fixture_response(path)
    });
    let mut s = state(&endpoint, false);
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (size.0 as f32, size.1 as f32), Env::new(true, 1.));
    rt.poll = Some(poll);
    setup_workspace(&mut rt.state, Arc::new(|| {}));
    drive(&mut rt, Instant::now(), "Main history", |rt| find(rt, "entry/main-49").is_some());
    super::tests::settle(&mut rt);
    let ink = |rt: &Runtime<State>| rt.elements().into_iter().filter_map(|el| {
        let words = el.text?;
        (el.visible[3] > 1. && el.opacity > 0.1
            && (words.starts_with("Earlier section ") || words.starts_with("The latest answer in Main.")))
            .then_some((words, el.visible[1]))
    }).collect::<Vec<_>>();
    let expected = ink(&rt);
    assert!(expected.iter().any(|(words, _)| words.starts_with("Earlier section ")));
    assert!(expected.iter().any(|(words, _)| words.starts_with("The latest answer in Main.")));
    let mut snapshots = None;
    project_switch_snapshot(&mut rt, &mut snapshots, &format!("main-before-switch-{}", size.0), size);
    press(&mut rt, "project/project");
    drive(&mut rt, Instant::now(), "short project history", |rt| find(rt, "entry/project-tail").is_some());
    super::tests::settle(&mut rt);
    press(&mut rt, "main");
    let mut drift = Vec::new();
    for frame in 0..30 {
        let actual = ink(&rt);
        let stable = actual.len() == expected.len() && actual.iter().zip(&expected)
            .all(|((text, y), (before, before_y))| text == before && (y - before_y).abs() <= 2.);
        if !stable {
            drift.push((frame, actual.first().cloned(), actual.len()));
        }
        if frame == 0 {
            project_switch_snapshot(&mut rt, &mut snapshots, &format!("main-first-return-frame-{}", size.0), size);
        }
        assert!(!rt.elements().iter().any(|el|
            matches!(el.key.as_deref(), Some("conversation-header" | "jump-latest"))
                && el.opacity > 0.1 && el.visible[3] > 1.),
            "Project header or Jump to latest remained visible after returning to Main at {size:?}, frame {frame}");
        rt.frame(1. / 60.);
    }
    assert!(drift.is_empty(), "Main text moved on warm return at {size:?}. Expected first line {:?}, {} text elements. Different frames: {drift:?}",
        expected.first(), expected.len());
}

#[test]
fn cold_project_opens_at_latest_and_can_prepend_earlier_messages() {
    let (endpoint, _) = serve_with(Duration::ZERO, |path| {
        if path.contains("beforePosition=100") {
            let items: Vec<_> = (0..10).map(|index| json!({
                "type": "assistant_message", "itemId": format!("earlier-{index}"),
                "text": format!("Earlier fixture reply {index}.")
            })).collect();
            return ("200 OK", json!({"items": items}).to_string());
        }
        let (status, payload) = fixture_response(path);
        if path.starts_with("/api/agent?") && status == "200 OK" {
            let mut value: Value = serde_json::from_str(&payload).unwrap();
            value["historyBefore"] = json!(100);
            (status, value.to_string())
        } else {
            (status, payload)
        }
    });
    let mut s = state(&endpoint, false);
    s.refreshed(Ok(serde_json::from_value(fixture_catalog()).unwrap()));
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let start = Instant::now();
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    press(&mut rt, "project/project");
    let visible = |rt: &Runtime<State>, key: &str| rt.elements().iter().any(|element|
        element.key.as_deref() == Some(key) && element.visible[3] > 0. && !element.exiting);
    drive(&mut rt, start, "latest project reply", |rt| visible(rt, "entry/reply-49"));
    assert_eq!(rt.state.messages.len(), 50, "windowing must not truncate the fetched history");
    assert!(find(&rt, "entry/reply-0").is_none(), "offscreen history should not be mounted on first paint");
    assert!(rt.state.transcript_scroll.get().unwrap().at_end());
    rt.update(|_, tx| tx.scroll_to_y("transcript", 0.));
    drive(&mut rt, start, "load earlier control", |rt| visible(rt, "load-earlier"));
    super::tests::settle(&mut rt);
    let reply_y = |rt: &Runtime<State>| {
        find(rt, "entry/reply-0").unwrap()[1] - find(rt, "transcript").unwrap()[1]
    };
    let before = reply_y(&rt);
    press(&mut rt, "load-earlier");
    drive(&mut rt, start, "earlier project page", |rt| rt.state.older_messages.len() == 10);
    super::tests::settle(&mut rt);
    let after = reply_y(&rt);
    println!("Project reply offset: {before} -> {after}");
    assert!((after - before).abs() <= 2., "loading older replies moved the reader from {before} to {after}");
    let mut snapshots = None;
    project_switch_snapshot(&mut rt, &mut snapshots, "earlier-page", (1120, 734));
    rt.update(|s, tx| s.jump_to_latest(tx));
    drive(&mut rt, start, "jump to last project reply", |rt| visible(rt, "entry/reply-49"));
    project_switch_snapshot(&mut rt, &mut snapshots, "latest", (1120, 734));
}

#[test]
fn windowed_main_prepend_keeps_reply_text_in_place_across_speaker_groups() {
    let (endpoint, _) = serve_with(Duration::ZERO, |path| {
        if path.starts_with("/api/messages?") && path.contains("before=earlier-page") {
            let mut messages: Vec<_> = (0..10).map(|index| json!({
                "role": "assistant", "id": format!("earlier-{index}"),
                "text": format!("Earlier fixture reply {index}.")
            })).collect();
            messages.push(json!({"role": "assistant", "id": "reply-0", "text": "Duplicate overlap."}));
            return ("200 OK", json!({"messages": messages}).to_string());
        }
        let (status, payload) = fixture_response(path);
        if path.starts_with("/api/messages?") {
            let mut value: Value = serde_json::from_str(&payload).unwrap();
            value["hasOlder"] = json!(true);
            value["cursor"] = json!("earlier-page");
            return (status, value.to_string());
        }
        (status, payload)
    });
    let mut s = state(&endpoint, false);
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let start = Instant::now();
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    setup_workspace(&mut rt.state, Arc::new(|| {}));
    drive(&mut rt, start, "windowed Main at the latest reply", |rt| {
        rt.state.catalog_loaded && rt.state.transcript_opening.is_none()
            && rt.state.transcript_windowed == Some(true)
            && rt.state.transcript_scroll.get().is_some_and(TranscriptScroll::at_end)
    });
    assert!(find(&rt, "entry/reply-0").is_none());
    rt.update(|_, tx| tx.scroll_to_y("transcript", 0.));
    super::tests::settle(&mut rt);
    let reply_y = |rt: &Runtime<State>| {
        let viewport_y = find(rt, "transcript").unwrap()[1];
        rt.elements().into_iter().find_map(|el| {
            (el.text.as_deref() == Some("Fixture reply 0.") && !el.exiting && el.visible[3] > 1.)
                .then_some(el.rect[1] - viewport_y)
        }).unwrap()
    };
    let before = reply_y(&rt);
    assert!(find(&rt, "entry/reply-0/sender").is_none());
    press(&mut rt, "load-earlier");
    drive(&mut rt, start, "earlier Main page", |rt| rt.state.older.is_none());
    super::tests::settle(&mut rt);
    assert!(find(&rt, "entry/reply-0/sender").is_none());
    assert!(find(&rt, "entry/reply-49").is_none(), "paging should keep distant replies unmounted");
    let ids = rt.state.older_messages.iter().chain(&rt.state.messages)
        .map(|message| message.id.as_deref().unwrap()).collect::<Vec<_>>();
    let expected = (0..10).map(|i| format!("earlier-{i}"))
        .chain((0..50).map(|i| format!("reply-{i}"))).collect::<Vec<_>>();
    assert_eq!(ids, expected);
    let after = reply_y(&rt);
    println!("Main reply text offset: {before} -> {after}");
    assert!((after - before).abs() <= 2., "prepending moved visible reply text from {before} to {after}");
}

#[test]
#[ignore = "timing fixture"]
fn empty_cache_open_stage_timings() {
    for delay in [Duration::ZERO, Duration::from_millis(240)] {
        for trial in 0..3 {
            let (endpoint, _) = serve_with(Duration::ZERO, move |path| {
                if path.starts_with("/api/messages?") || path.starts_with("/api/agent?") {
                    thread::sleep(delay);
                }
                fixture_response(path)
            });
            let start = Instant::now();
            let mut s = state(&endpoint, false);
            s.catalog = Catalog::default();
            s.next_read = f64::MAX;
            s.next_history_read = f64::MAX;
            let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
            rt.poll = Some(poll);
            setup_workspace(&mut rt.state, Arc::new(|| {}));
            let measure = |rt: &mut Runtime<State>, at: Instant, surface: &str| {
                let mut loading = None;
                let usable = drive(rt, at, surface, |rt| {
                    let frame = rt.elements();
                    let visible = |key| frame.iter().any(|el| el.key.as_deref() == Some(key)
                        && !el.exiting && el.opacity > 0. && el.visible[3] > 0.);
                    if visible("transcript-opening") { loading.get_or_insert_with(Instant::now); }
                    visible("entry/reply-49") && visible("message") && !visible("transcript-opening")
                });
                println!("{}", json!({
                    "trial": trial, "surface": surface, "addedHistoryDelayMs": delay.as_millis(),
                    "usableMs": usable.duration_since(at).as_millis(),
                    "loadingVisibleMs": loading.map(|first| usable.duration_since(first).as_millis())
                }));
            };
            measure(&mut rt, start, "desktop-startup");
            drive(&mut rt, start, "catalog", |rt| rt.state.catalog_loaded);
            rt.state.recent.clear();
            let click = Instant::now();
            press(&mut rt, "project/project");
            measure(&mut rt, click, "first-project-click");
        }
    }
}

#[test]
#[ignore = "timing fixture"]
fn cold_project_transfer_timings() {
    let words = ["alignment", "backend", "candidate", "delivery", "evidence", "fixture", "geometry",
        "history", "intersection", "journal", "keyboard", "latency", "message", "navigation", "observer",
        "projection", "query", "renderer", "snapshot", "transfer", "upload", "viewport", "worker"];
    for (paragraphs, bytes_per_ms) in [(2, 1_000), (20, 1_000), (20, 0)] {
        let mut seed = 17u32;
        let items: Vec<_> = (1750..1800).map(|index| {
            let mut body = format!("**Readable project note {index}.**");
            for _ in 0..paragraphs {
                body.push_str("\n\n");
                for _ in 0..18 {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    body.push_str(words[(seed >> 16) as usize % words.len()]);
                    body.push(' ');
                }
            }
            body.push_str(&format!("\n\nVerified the project changes in note {index}."));
            json!({"type":"assistant_message", "itemId":format!("project-{index}"), "position":index,
                "messageId":format!("message-{index}"), "runId":format!("run-{index}"), "status":"completed",
                "sourceThreadId":"bot-thread", "visibility":"local", "text":body,
                "createdAt":"2026-06-01T12:30:00Z", "updatedAt":"2026-06-01T12:30:03Z"})
        }).collect();
        let runs: Vec<_> = (1750..1800).map(|n| json!({"runId":format!("run-{n}"),"ordinal":n,
            "model":"fixture-model","status":"completed","providerInstanceId":"fixture-provider",
            "requestedAt":"2026-06-01T12:29:00Z","startedAt":"2026-06-01T12:29:03Z","completedAt":"2026-06-01T12:30:03Z"})).collect();
        let payload = json!({"items":items,"historyBefore":1750,"recentRuns":runs,"thread":{"threadId":"bot-thread","itemCount":1800}}).to_string();
        let json_bytes = payload.len();
        let mut parse_us = Vec::new();
        for _ in 0..11 {
            let start = Instant::now();
            let page = host::HistoryPage::from_thread_event(&payload, true).unwrap();
            parse_us.push(start.elapsed().as_micros());
            assert_eq!(page.messages.len(), 50);
        }
        parse_us.sort_unstable();
        let (endpoint, served) = serve_history_fixture(Duration::ZERO, Some(bytes_per_ms), move |path| {
            if path.starts_with("/api/agent?threadId=bot-thread&") && path.contains("window=recent") {
                return ("200 OK", payload.clone());
            }
            fixture_response(path)
        });
        let mut s = state(&endpoint, false);
        let mut catalog = fixture_catalog();
        catalog["projectBots"][0]["latestReplyId"] = json!("project-1799");
        s.refreshed(Ok(serde_json::from_value(catalog).unwrap()));
        s.next_read = f64::MAX;
        s.next_history_read = f64::MAX;
        let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        rt.frame(0.);
        assert!(rt.state.recent.is_empty());
        let click = Instant::now();
        press(&mut rt, "project/project");
        let readable = drive(&mut rt, click, "readable project text", |rt| rt.elements().iter().any(|el| {
            el.text.as_deref().is_some_and(|text| text.contains("Verified the project changes in note 1799."))
                && !el.exiting && el.opacity > 0. && el.visible[2] > 0. && el.visible[3] > 0.
        }));
        let (_, requested, sent, wire_bytes) = served.try_iter().find(|(family, ..)| *family == "project").unwrap();
        assert_eq!(rt.state.messages.iter().filter_map(|row| row.id.clone()).collect::<Vec<_>>(),
            (1750..1800).map(|index| format!("project-{index}")).collect::<Vec<_>>());
        assert_eq!(rt.state.older, Some(host::HistoryCursor::Project { position: 1750, item_id: "project-1750".into() }));
        println!("{}", json!({"paragraphsPerRow":paragraphs,"bytesPerMs":bytes_per_ms,"jsonBytes":json_bytes,"bodyWireBytes":wire_bytes,
            "parseUs":parse_us[5],"requestThroughBodyMs":sent.duration_since(requested).as_millis(),
            "clickToReadableMs":readable.duration_since(click).as_millis()}));
    }
}

#[test]
#[ignore = "timing fixture"]
fn cold_open_stage_timings() {
    let root = std::env::temp_dir().join(format!("tot-cold-open-{}", uuid::Uuid::new_v4()));
    for width in [390., 1120.] {
        for slow_catalog in [false, true] {
            for trial in 0..5 {
                let (endpoint, observed) = serve(if slow_catalog {
                    Duration::from_millis(240)
                } else {
                    Duration::ZERO
                });
                let start = Instant::now();
                let mut s = state(&endpoint, false);
                s.catalog = serde_json::from_value(fixture_catalog()).unwrap();
                let receipts = startup_cache::ReadReceiptStore::in_root(
                    &root,
                    &format!("{width}-{slow_catalog}-{trial}"),
                );
                s.read_receipts = receipts
                    .initialize(&HashMap::from([("main".into(), "reply-46".into())]))
                    .unwrap();
                s.read_receipts_initialized = true;
                s.read_receipt_store = Some(receipts);
                s.next_read = f64::MAX;
                s.next_history_read = f64::MAX;
                let mut rt = Runtime::new(s, view, (width, 734.), Env::new(true, 1.));
                rt.poll = Some(poll);
                let init = Instant::now();
                setup_workspace(&mut rt.state, Arc::new(|| {}));
                let shell = drive(&mut rt, start, "composer", |rt| {
                    find(rt, "message").is_some()
                });
                let loaded = drive(&mut rt, start, "main response", |rt| {
                    rt.state.history_loaded
                });
                let paint = drive(&mut rt, start, "main message frame", |rt| {
                    find(rt, "entry/reply-47").is_some()
                });
                assert!(find(&rt, "unread-divider").is_some());
                let [_, top, ..] = find(&rt, "transcript").unwrap();
                let [_, divider, ..] = find(&rt, "unread-divider").unwrap();
                assert!((divider - top - 16.).abs() < 2.);
                assert_eq!(rt.state.read_receipts["main"], "reply-46");
                drive(&mut rt, start, "catalog", |rt| rt.state.catalog_loaded);
                let click = Instant::now();
                rt.update(|s, _| s.open(Page::Project("project".into())));
                let project = drive(&mut rt, start, "project message frame", |rt| {
                    find(rt, "entry/reply-49").is_some()
                });
                assert!(rt.state.history_error.is_none());
                rt.update(|s, _| s.open(Page::Main));
                drive(&mut rt, start, "main revisit", |rt| {
                    find(rt, "entry/reply-47").is_some()
                });
                let revisit = Instant::now();
                rt.update(|s, _| s.open(Page::Project("project".into())));
                let warm = drive(&mut rt, start, "project revisit", |rt| {
                    find(rt, "entry/reply-49").is_some()
                });
                let ms =
                    |end: Instant, begin: Instant| end.duration_since(begin).as_secs_f64() * 1000.;
                let observations: Vec<_> = observed.try_iter().collect();
                let (_, request, response, bytes) =
                    observations.iter().find(|row| row.0 == "main").unwrap();
                let (_, _, catalog, _) =
                    observations.iter().find(|row| row.0 == "catalog").unwrap();
                assert!(observations.iter().any(|r| r.0 == "project" && r.3 > 25000));
                println!(
                    "{}",
                    json!({
                        "width": width, "slowCatalog": slow_catalog, "trial": trial,
                        "initMs": ms(init, start), "shellFrameMs": ms(shell, start),
                        "requestMs": ms(*request, init), "fixtureResponseMs": ms(*response, *request),
                        "historyAppliedMs": ms(loaded, start), "paintMs": ms(paint, start),
                        "responseBytes": bytes, "catalogResponseMs": ms(*catalog, start),
                        "projectClickToPaintMs": ms(project, click), "warmClickToPaintMs": ms(warm, revisit),
                    })
                );
            }
        }
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cold_open_foreground_main_does_not_wait_for_background_work() {
    let (endpoint, observed) = serve(Duration::ZERO);
    let mut s = state(&endpoint, false);
    let (started, starts) = mpsc::channel();
    let blockers: Vec<_> = (0..4)
        .map(|_| {
            let job = Latest::default();
            let (release, blocked) = mpsc::channel::<()>();
            let started = started.clone();
            job.request((), move |_| {
                started.send(()).unwrap();
                let _ = blocked.recv();
            });
            (job, release)
        })
        .collect();
    for _ in 0..4 {
        starts.recv_timeout(Duration::from_secs(5)).unwrap();
    }
    s.load();
    let (family, _, _, _) = observed
        .recv_timeout(Duration::from_secs(2))
        .expect("Main history never reached the host while background work was held");
    assert_eq!(family, "main");
    let start = Instant::now();
    let mut rt = Runtime::new(s, view, (900., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    drive(&mut rt, start, "Main history", |rt| {
        find(rt, "entry/reply-49").is_some()
    });
    assert!(rt.state.history_error.is_none());
    drop(blockers);
}

#[test]
fn first_paired_main_opens_before_catalog_without_seeding_receipts() {
    let root = std::env::temp_dir().join(format!("tot-first-pair-{}", uuid::Uuid::new_v4()));
    let (endpoint, _) = serve(Duration::ZERO);
    let mut s = state(&endpoint, false);
    s.catalog = Default::default();
    s.host.read_receipt_identity = Some("paired:host\ndevice".into());
    s.read_receipt_store = Some(startup_cache::ReadReceiptStore::in_root(&root, "device"));
    s.next_read = f64::MAX;
    setup_workspace(&mut s, Arc::new(|| {}));
    s.refresh.cancel();
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    drive(&mut rt, Instant::now(), "first paired history", |rt| {
        find(rt, "entry/reply-49").is_some() && rt.state.transcript_opening.is_none()
    });
    assert!(!rt.state.catalog_loaded);
    assert!(rt.state.read_receipt_store.as_ref().unwrap().is_missing());
    assert!(find(&rt, "unread-divider").is_none());
    rt.state.refreshed(Ok(serde_json::from_value(fixture_catalog()).unwrap()));
    assert_eq!(rt.state.read_receipts["main"], "reply-49");
    assert_eq!(rt.state.read_receipts["project"], "reply-49");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cold_open_project_only_uses_a_saved_boundary_proven_by_its_history() {
    let root = std::env::temp_dir().join(format!("tot-cold-boundary-{}", uuid::Uuid::new_v4()));
    let (endpoint, _) = serve(Duration::ZERO);
    for (index, receipt, paints) in [(0, "reply-46", true), (1, "not-in-this-window", false)] {
        let mut s = state(&endpoint, false);
        s.catalog = serde_json::from_value(fixture_catalog()).unwrap();
        s.catalog.project_bots[0].latest_reply_id = Some("older-catalog-reply".into());
        let receipts = startup_cache::ReadReceiptStore::in_root(&root, &index.to_string());
        s.read_receipts = receipts
            .initialize(&HashMap::from([("project".into(), receipt.into())]))
            .unwrap();
        s.read_receipts_initialized = true;
        s.read_receipt_store = Some(receipts);
        s.next_read = f64::MAX;
        s.open(Page::Project("project".into()));
        s.refresh.cancel();
        let start = Instant::now();
        let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
        rt.poll = Some(poll);
        drive(&mut rt, start, "project history", |rt| {
            rt.state.history_loaded
        });
        rt.frame(start.elapsed().as_secs_f64());
        assert!(!rt.state.catalog_loaded);
        assert_eq!(find(&rt, "entry/reply-47").is_some(), paints);
        assert_eq!(find(&rt, "unread-divider").is_some(), paints);
        assert_eq!(rt.state.read_receipts["project"], receipt);
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cold_main_and_catalog_negotiate_gzip_on_slow_and_normal_connections() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let words = ["alignment", "backend", "candidate", "delivery", "evidence", "fixture", "geometry",
        "history", "intersection", "journal", "keyboard", "latency", "message", "navigation", "observer",
        "projection", "query", "renderer", "snapshot", "transfer", "upload", "viewport", "worker"];
    let mut seed = 29u32;
    let main_messages: Vec<_> = (0..50).map(|index| {
        let mut body = format!("**Main note {index}.**");
        for _ in 0..16 {
            body.push_str("\n\n");
            for _ in 0..18 {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                body.push_str(words[(seed >> 16) as usize % words.len()]);
                body.push(' ');
            }
        }
        body.push_str(&format!("\n\nVerified Main note {index}."));
        json!({"role":"assistant","id":format!("main-{index}"),"text":body})
    }).collect();
    let main_payload = json!({"messages": main_messages, "hasOlder": true, "cursor": "older-cursor"}).to_string();
    let project_bots: Vec<_> = (0..24).map(|i| json!({
        "id": format!("project-{i}"), "name": format!("Project {i}"), "projectId": format!("proj-{i}"),
        "threadId": format!("tot-project-bot:proj-{i}"), "latestReplyId": format!("reply-{i}"),
        "workers": (0..2).map(|w| json!({
            "threadId": format!("worker-{i}-{w}"), "title": format!("Task {w} for project {i}"),
            "status": "running", "model": "gpt-6.2-sol", "driverKind": "codex"
        })).collect::<Vec<_>>()
    })).collect();
    let catalog_payload = json!({"latestReplyId": "main-49", "projectBots": project_bots}).to_string();
    let gzip_requests = Arc::new(AtomicUsize::new(0));
    let gzip_seen = gzip_requests.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (sent, observed) = mpsc::channel();
    let main_raw_len = main_payload.len();
    let catalog_raw_len = catalog_payload.len();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let (sent, gzip_seen, main_payload, catalog_payload) = (
                sent.clone(), gzip_seen.clone(), main_payload.clone(), catalog_payload.clone(),
            );
            thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let path = request.split_whitespace().nth(1).unwrap_or("");
                let mut accepts_gzip = false;
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n <= 2 { break; }
                    if let Some(value) = line.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("accept-encoding")).map(|(_, v)| v) {
                        accepts_gzip |= value.to_ascii_lowercase().contains("gzip");
                    }
                    line.clear();
                }
                let (family, raw) = if path.starts_with("/api/messages?") {
                    ("main", main_payload)
                } else if path.starts_with("/api/act-as") {
                    ("catalog", catalog_payload)
                } else {
                    let _ = write!(stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                    return;
                };
                if accepts_gzip { gzip_seen.fetch_add(1, Ordering::Relaxed); }
                let mut body = raw.into_bytes();
                let mut encoding = "";
                if accepts_gzip && body.len() >= 1024 {
                    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
                    gz.write_all(&body).unwrap();
                    body = gz.finish().unwrap();
                    encoding = "Content-Encoding: gzip\r\n";
                }
                let started = Instant::now();
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{encoding}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                // Simulate a 500 KB/s link so transfer savings are directly observable.
                for (index, chunk) in body.chunks(2_000).enumerate() {
                    let due = started + Duration::from_millis(4 * (index as u64 + 1));
                    thread::sleep(due.saturating_duration_since(Instant::now()));
                    let _ = stream.write_all(chunk);
                }
                let _ = sent.send((family, started.elapsed().as_millis(), body.len()));
            });
        }
    });
    let host = Host::new(host::Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
    let page = host.history_page(None, false, None).unwrap();
    let catalog = host.catalog(false, None).unwrap();
    assert_eq!(page.messages.len(), 50);
    assert_eq!(page.messages.last().and_then(|m| m.id.as_deref()), Some("main-49"));
    assert_eq!(page.older, Some(host::HistoryCursor::Main("older-cursor".into())));
    assert_eq!(catalog.project_bots.len(), 24);
    let stats: Vec<_> = observed.try_iter().collect();
    println!("main_raw={main_raw_len} catalog_raw={catalog_raw_len} observed={stats:?} gzip_requests={}", gzip_requests.load(Ordering::Relaxed));
    assert_eq!(gzip_requests.load(Ordering::Relaxed), 2, "Main history and catalog must negotiate gzip");
    let main_wire = stats.iter().find(|s| s.0 == "main").unwrap().2;
    let catalog_wire = stats.iter().find(|s| s.0 == "catalog").unwrap().2;
    assert!(main_wire * 4 < main_raw_len, "expected >75% gzip reduction on Main history: {main_wire} vs {main_raw_len}");
    assert!(catalog_wire * 4 < catalog_raw_len, "expected >75% gzip reduction on catalog: {catalog_wire} vs {catalog_raw_len}");
}

#[test]
fn cold_project_open_with_live_sse_does_not_fire_duplicate_http_read() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let http_reads = Arc::new(AtomicUsize::new(0));
    let reads_seen = http_reads.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let page_json = json!({
        "items": [{
            "type": "assistant_message", "itemId": "project-49", "messageId": "project-49",
            "position": 49, "text": "Latest project reply."
        }],
        "historyBefore": 0
    }).to_string();
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let server_done = done.clone();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let (reads_seen, page_json, server_done) = (reads_seen.clone(), page_json.clone(), server_done.clone());
            thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let path = request.split_whitespace().nth(1).unwrap_or("");
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n <= 2 { break; }
                    line.clear();
                }
                if path.starts_with("/api/events?chatUpdates=1") {
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: ready\n\n");
                    while !server_done.load(Ordering::Relaxed) { thread::sleep(Duration::from_millis(20)); }
                } else if path.starts_with("/api/agent?") && path.contains("updates=1") {
                    let frame = json!({"v": 1, "sequence": 1, "page": serde_json::from_str::<Value>(&page_json).unwrap()}).to_string();
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: thread-history-v1\ndata: {frame}\n\n");
                    while !server_done.load(Ordering::Relaxed) { thread::sleep(Duration::from_millis(20)); }
                } else if path.starts_with("/api/agent?") && path.contains("view=messages") {
                    // The context meter also reads /api/agent, independently of history.
                    reads_seen.fetch_add(1, Ordering::Relaxed);
                    thread::sleep(Duration::from_millis(180));
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page_json}", page_json.len());
                } else if path.starts_with("/api/act-as") {
                    let body = json!({
                        "orderedChatDelivery": true, "latestReplyId": "reply-49",
                        "projectBots": [{"id": "project", "name": "Field Notes", "threadId": "bot-thread", "latestReplyId": "project-49"}]
                    }).to_string();
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                } else {
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                }
            });
        }
    });
    let mut s = state(&endpoint, false);
    s.catalog.ordered_chat_delivery = true;
    s.refreshed(Ok(serde_json::from_value(json!({
        "orderedChatDelivery": true, "latestReplyId": "reply-49",
        "projectBots": [{"id": "project", "name": "Field Notes", "threadId": "bot-thread", "latestReplyId": "project-49"}]
    })).unwrap()));
    s.wake = Some(Arc::new(|| {}));
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1120., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    rt.frame(0.);
    let start = Instant::now();
    press(&mut rt, "project/project");
    drive(&mut rt, start, "project reply visible", |rt| find(rt, "entry/project-49").is_some());
    // Let any redundant follow-up HTTP read start if reply_changed was falsely armed.
    let settle = Instant::now();
    while settle.elapsed() < Duration::from_millis(350) {
        thread::sleep(Duration::from_millis(25));
        rt.update(|_, tx| tx.request_poll());
        rt.frame(start.elapsed().as_secs_f64());
    }
    done.store(true, Ordering::Relaxed);
    assert_eq!(http_reads.load(Ordering::Relaxed), 1, "SSE initial snapshot during cold HTTP open must not trigger a second HTTP read");
}

#[test]
fn worker_transient_timeout_reconnects_and_recovers_in_place() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let stall_once = Arc::new(AtomicBool::new(true));
    let stall = stall_once.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let stall = stall.clone();
            thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let path = request.split_whitespace().nth(1).unwrap_or("");
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n <= 2 { break; }
                    line.clear();
                }
                if path.starts_with("/api/agent?threadId=child") {
                    if stall.swap(false, Ordering::Relaxed) {
                        thread::sleep(Duration::from_millis(400));
                        return;
                    }
                    let body = json!({"items":[{"type":"assistant_message","itemId":"worker-ok","messageId":"worker-ok","position":1,"text":"Recovered worker reply."}]}).to_string();
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                } else {
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                }
            });
        }
    });
    let mut s = state(&endpoint, false);
    s.host.set_history_fixture_timeout(Duration::from_millis(120));
    s.page = Page::Worker { project: "project".into(), thread: "child".into() };
    s.next_read = f64::MAX;
    s.next_history_read = f64::MAX;
    let mut rt = Runtime::new(s, view, (1100., 734.), Env::new(true, 1.));
    rt.poll = Some(poll);
    let start = Instant::now();
    rt.state.load();
    drive(&mut rt, start, "worker reconnect notice", |rt| matches!(rt.state.history_error, Some(HistoryNotice::Reconnecting)));
    assert!(rt.state.history_retry.is_some(), "transient worker timeout must arm automatic retry");
    drive(&mut rt, start, "automatic worker recovery", |rt| rt.state.messages.iter().any(|m| m.text == "Recovered worker reply."));
    assert!(rt.state.history_error.is_none());
}

#[test]
fn chat_updates_sse_recovers_from_silent_hang_using_read_timeout() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let connections = Arc::new(AtomicUsize::new(0));
    let seen = connections.clone();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let seen = seen.clone();
            thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n <= 2 { break; }
                    line.clear();
                }
                let attempt = seen.fetch_add(1, Ordering::Relaxed) + 1;
                if attempt == 1 {
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: ready\n\n");
                    // Stall silently without heartbeats to simulate a dropped mobile/Tailscale route.
                    thread::sleep(Duration::from_secs(10));
                } else {
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: main\n\n");
                    thread::sleep(Duration::from_secs(2));
                }
            });
        }
    });
    let mut host = Host::new(host::Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
    host.set_sse_fixture_read_timeout(Duration::from_millis(200));
    let updates = host::chat_updates::ChatUpdates::start(host, Arc::new(|| {}), true).unwrap();
    let start = Instant::now();
    while !updates.take(host::chat_updates::MAIN) {
        assert!(start.elapsed() < Duration::from_secs(3), "initial ready frame never arrived");
        thread::sleep(Duration::from_millis(10));
    }
    let hang_start = Instant::now();
    while !updates.take(host::chat_updates::MAIN) {
        assert!(hang_start.elapsed() < Duration::from_secs(4), "silent SSE stream never timed out and reconnected");
        thread::sleep(Duration::from_millis(20));
    }
    assert!(connections.load(Ordering::Relaxed) >= 2);
}

#[test]
fn main_chat_stream_resubscribes_on_a_missing_append_without_applying_bad_text() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (release, done) = mpsc::channel();
    thread::spawn(move || {
        // Keep the first socket open. Recovery must be triggered by the gap,
        // not a disconnect or a read timeout.
        let mut sockets = Vec::new();
        for text in ["Hi", "Hi again"] {
            let (mut stream, _) = listener.accept().unwrap();
            for line in BufReader::new(&stream).lines() {
                if line.unwrap().is_empty() { break; }
            }
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").unwrap();
            write!(stream, "event: thread\ndata: {}\n\n", json!({"type":"snapshot",
                "replies":[{"id":"reply","text":text,"streaming":true}]})).unwrap();
            if sockets.is_empty() {
                write!(stream, "event: thread\ndata: {}\n\n",
                    json!({"type":"append","id":"reply","base":8,"text":"bad suffix"})).unwrap();
            }
            sockets.push(stream);
        }
        let _ = done.recv_timeout(Duration::from_secs(5));
    });
    let host = Host::new(host::Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
    let updates = host::chat_updates::ChatUpdates::start(host, Arc::new(|| {}), true).unwrap();
    let mut messages = [serde_json::from_value(
        json!({"role":"assistant","id":"reply","text":"Hi","streaming":true})).unwrap()];
    let start = Instant::now();
    loop {
        updates.overlay(&mut messages, false);
        assert!(!messages[0].text.contains("bad suffix"));
        if messages[0].text == "Hi again" { break; }
        assert!(start.elapsed() < Duration::from_secs(3), "missing base did not reopen the feed");
        thread::sleep(Duration::from_millis(5));
    }
    assert!(updates.take(host::chat_updates::MAIN), "a gap must also refresh durable history");
    release.send(()).unwrap();
}

#[test]
fn main_chat_stream_carries_live_reply_text_without_a_refetch() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (asked, asked_live) = mpsc::channel();
    thread::spawn(move || {
        let Some(Ok(mut stream)) = listener.incoming().next() else { return };
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut request = String::new();
        reader.read_line(&mut request).unwrap();
        let _ = asked.send(request.contains("chatUpdates=1") && request.contains("live=1") && request.contains("delta=1"));
        let mut line = String::new();
        while let Ok(n) = reader.read_line(&mut line) {
            if n <= 2 { break; }
            line.clear();
        }
        let id = "tot-chat-message:env:m1";
        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: ready\n\n");
        let _ = write!(stream, "event: thread\ndata: {}\n\n", json!({"type":"snapshot","threadId":"t","runs":[],"activity":[{"title":"a".repeat(140_000)}],
            "replies":[{"id":id,"runId":"r","workId":null,"text":"Launch","streaming":true,"createdAt":""}]}));
        for (base, text) in [(6, " plan: freeze"), (19, " the branch"), (30, ", then ship.")] {
            thread::sleep(Duration::from_millis(30));
            let _ = write!(stream, "event: thread\ndata: {}\n\n", json!({"type":"append","id":id,"base":base,"text":text}));
        }
        let _ = write!(stream, "event: thread\ndata: {}\n\n", json!({"type":"run","run":{"id":"r","status":"running"}}));
        thread::sleep(Duration::from_secs(2));
    });
    let host = Host::new(host::Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
    let updates = host::chat_updates::ChatUpdates::start(host, Arc::new(|| {}), true).unwrap();
    assert!(asked_live.recv_timeout(Duration::from_secs(3)).unwrap(), "the main stream asks for live frames");
    let mut messages: Vec<crate::transcript::Message> = vec![serde_json::from_value(
        json!({"role":"assistant","id":"tot-chat-message:env:m1","text":"Launch","streaming":true})).unwrap()];
    let start = Instant::now();
    while messages[0].text != "Launch plan: freeze the branch, then ship." {
        assert!(start.elapsed() < Duration::from_secs(3), "live text never arrived: {:?}", messages[0].text);
        updates.overlay(&mut messages, false);
        thread::sleep(Duration::from_millis(10));
    }
    assert!(messages[0].streaming && updates.flowing());
}
