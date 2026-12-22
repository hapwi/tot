use super::*;
use crate::transcript::DeploymentActivity;

pub(super) fn button(s: &State, event: &DeploymentActivity, key: String, open: bool, column: f32, c: &Colors) -> El {
    let (status, icon, tone) = if event.failed {
        ("Deploy failed", &icons::STATUS_FAILED, c.error)
    } else {
        ("Deployed", &icons::STATUS_DONE, crate::work_area_project::view::status_color("open", c))
    };
    let mut detail = format!("{} · {}", event.environment, event.commit);
    if event.count > 1 { detail.push_str(&format!(" · {} updates", event.count)); }
    let project = project_mark(s, &event.project_id, &event.project, 17., c).key(format!("{key}/icon"));
    let caption = label(&event.project, LABEL, c.text).max_lines(1)
        .max_w((column - 145.).clamp(50., 230.)).min_w(0.).shrink();
    activity_row(key.clone(), column, s.embedded, tone, icon, [label(status, META, tone), project, caption], &detail, open, c)
        .role("button").expanded(open)
        .label(format!("{status} {} · {detail}", event.project))
        .on_press_tx(move |s: &mut State, tx| {
            tx.keep_on_screen(key.clone());
            if !s.expanded_messages.remove(&key) { s.expanded_messages.insert(key.clone()); }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{capture_surface, find, press, settle, state};
    use rune::{Env, Runtime};
    use serde_json::json;

    #[test]
    fn deployment_activity_expands_in_place() {
        let mut s = state("http://127.0.0.1:1", false);
        s.rail_hidden = true;
        s.page = Page::Main;
        s.marks.insert("pickem".into(), crate::host::decode_mark(
            include_bytes!("../provider-antigravity.png").to_vec(), "image/png"));
        s.messages = [false, true].into_iter().map(|failed| {
            serde_json::from_value(json!({
                "id": if failed { "failure" } else { "success" },
                "role": "assistant",
                "text": if failed { "Build failed. [Logs](https://example.com/log)" }
                    else { "GitHub recorded a successful Production deployment for nfl-pickem at 2026-12-20T13:52:52.000Z. [Commit 2613d2c1](https://example.com/commit) · [Deployment](https://example.com/deploy)" },
                "deployment": { "projectId": "pickem", "project": "nfl-pickem", "environment": "Production",
                    "commit": if failed { "cb1073fa" } else { "2613d2c1" }, "failed": failed, "count": 1 }
            })).unwrap()
        }).collect();
        s.messages.insert(0, serde_json::from_value(json!({"id":"intro", "role":"assistant",
            "text":"Here are the latest production updates for Pick’em."})).unwrap());
        s.messages.push(serde_json::from_value(json!({"id":"question","role":"user","text":"What failed?"})).unwrap());
        let mut rt = Runtime::new(s, view, (726., 540.), Env::new(true, 2.));
        for font in crate::APP_FONTS { rt.add_font(*font); }
        rt.set_font_families(crate::APP_FAMILIES.0, crate::APP_FAMILIES.1);
        settle(&mut rt);
        for key in ["entry/success/deployment", "entry/failure/deployment"] {
            let [x, y, w, h] = find(&rt, key).unwrap();
            let [_, top, width, height] = find(&rt, &format!("{key}/icon")).unwrap();
            assert_eq!(width, 17.);
            assert!((top + height / 2. - y - h / 2.).abs() < 1.);
            assert!((x + w / 2. - 363.).abs() < 2.);
        }
        assert!(find(&rt, "entry/success/sender").is_none());
        capture_surface(&mut rt, "deployment-rows", 1452, 1080);
        press(&mut rt, "entry/success/deployment");
        settle(&mut rt);
        assert!(rt.state.expanded_messages.contains("entry/success/deployment"));
        assert!(!rt.state.expanded_messages.contains("entry/failure/deployment"));
    }
}
