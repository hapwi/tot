use super::*;
use std::sync::{Arc, Mutex, mpsc};

#[test]
fn project_sender_identity_survives_live_delta_and_history_at_both_widths() {
    let names = ["Layout worker", "Accessibility worker", "Tot", "Field Notes", "Editor", "Unknown agent"];
    let senders = [
        json!({"kind":"worker","name":names[0]}),
        json!({"kind":"worker","name":names[1]}),
        json!({"kind":"main","name":names[2]}),
        json!({"kind":"projectBot","name":names[3],"id":"project"}),
        json!({"kind":"persona","name":names[4],"id":"editor"}),
        Value::Null,
    ];
    let rows = senders.into_iter().enumerate().map(|(i, sender)| json!({
        "type":"user_message","createdBy":"agent","creationSource":"server",
        "itemId":format!("sender-{i}"),"messageId":format!("message-{i}"),"position":i,
        "senderIdentity":sender,"text":format!("Fixture delivery {}", i + 1)
    })).collect::<Vec<_>>();
    let capture = std::env::var_os("TOT_SENDER_FIXTURE_CAPTURES").map(std::path::PathBuf::from);
    for width in [390., 1180.] {
        let height = 840.;
        let (stream, scoped_events) = mpsc::channel();
        let fixture = Arc::new(Mutex::new(AttachmentHost {
            scoped_events: Some(scoped_events),
            worker_history: rows.clone(),
            ..Default::default()
        }));
        let mut s = state(&serve_attachment_host(fixture.clone()), false);
        s.page = Page::Project("project".into());
        s.catalog.ordered_chat_delivery = true;
        s.history_loaded = true;
        s.next_read = f64::MAX;
        s.next_history_read = f64::MAX;
        s.wake = Some(Arc::new(|| {}));
        s.catalog.project_bots[0].project_id = Some("field-notes".into());
        s.marks.insert("field-notes".into(), host::decode_mark(include_bytes!("../provider-antigravity.png").to_vec(), "image/png"));
        s.catalog.personas[0].icon = Some("file:fixture".into());
        s.persona_marks.insert("editor".into(), (None, host::decode_mark(
            include_bytes!("../../../../public/favicon.png").to_vec(), "image/png")));
        let mut rt = Runtime::new(s, view, (width, height), Env::new(true, 1.));
        rt.poll = Some(poll);
        for font in APP_FONTS { rt.add_font(*font); }
        rt.set_font_families(APP_FAMILIES.0, APP_FAMILIES.1);
        rt.frame(0.);
        let push = |frame: Value| {
            let event = format!("event: thread-history-v1\ndata: {frame}");
            stream.send(Box::leak(event.into_boxed_str()) as &str).unwrap();
        };
        push(json!({"v":1,"sequence":10,"page":{"items":rows[..5]}}));
        pump(&mut rt, "first live history page", |s| s.messages.len() == 5);
        push(json!({"v":1,"sequence":11,"base":10,"drop":0,"keep":5,"items":rows[5..]}));
        pump(&mut rt, "compact delta with an unknown sender", |s| s.messages.len() == 6);
        let assert_headers = |rt: &Runtime<State>| {
            let mut last = -f32::INFINITY;
            for (i, name) in names.iter().enumerate() {
                let key = format!("entry/sender-{i}/sender");
                let label = rt.elements().into_iter().find(|el| el.key.as_deref() == Some(&key) && !el.exiting).unwrap();
                assert_eq!(label.text.as_deref(), Some(*name), "sender {i} at width {width}");
                assert!(label.rect[1] > last, "stored order preserved");
                last = label.rect[1];
                let avatar = find(rt, &format!("entry/sender-{i}/sender-avatar")).unwrap();
                assert!(avatar[0] >= 0. && avatar[0] + avatar[2] <= width);
            }
        };
        settle(&mut rt);
        assert_headers(&rt);
        if let Some(dir) = &capture {
            let gpu = rune::Gpu::headless();
            let mut renderer = rune::render::Renderer::new(&gpu.device, rune::render::OFFSCREEN_FORMAT);
            let (w, h) = (width as u32, height as u32);
            let target = rune::render::Offscreen::new(&gpu.device, w, h);
            renderer.render_runtime_to_offscreen(&gpu.device, &gpu.queue, &target, &mut rt);
            rune::render::write_png(&dir.join(format!("senders-{w}.png")), w, h, &target.read(&gpu.device)).unwrap();
        }
        let reads = fixture.lock().unwrap().project_history_reads;
        drop(stream);
        pump(&mut rt, "reload saved history after disconnect", |s|
            fixture.lock().unwrap().project_history_reads > reads && !s.history_pending());
        settle(&mut rt);
        assert_headers(&rt);
        assert_eq!(rt.state.messages.len(), rows.len());
    }
}
