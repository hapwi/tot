use super::*;
use crate::transcript::DeploymentActivity;

pub(super) fn button(event: &DeploymentActivity, key: String, open: bool, column: f32, embedded: bool, c: &Colors) -> El {
    let (status, icon, tone) = if event.failed {
        ("Deploy failed", &icons::STATUS_FAILED, c.error)
    } else {
        ("Deployed", &icons::STATUS_DONE, crate::work_area_project::view::status_color("open", c))
    };
    let mut detail = format!("{} · {}", event.environment, event.commit);
    if event.count > 1 { detail.push_str(&format!(" · {} updates", event.count)); }
    activity_row(key.clone(), column, embedded, tone, icon, status, &event.project, &detail, open, c)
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
        s.messages = [false, true].into_iter().map(|failed| {
            serde_json::from_value(json!({
                "id": if failed { "failure" } else { "success" },
                "role": "assistant",
                "text": if failed { "Build failed. [Logs](https://example.com/log)" }
                    else { "GitHub recorded a successful Production deployment for nfl-pickem at 2026-12-20T13:52:52.000Z. [Commit 2613d2c1](https://example.com/commit) · [Deployment](https://example.com/deploy)" },
                "deployment": { "project": "nfl-pickem", "environment": "Production",
                    "commit": if failed { "cb1073fa" } else { "2613d2c1" }, "failed": failed, "count": 1 }
            })).unwrap()
        }).collect();
        let mut rt = Runtime::new(s, view, (760., 540.), Env::new(true, 1.));
        settle(&mut rt);
        for key in ["entry/success/deployment", "entry/failure/deployment"] {
            let [x, _, w, _] = find(&rt, key).unwrap();
            assert!((x + w / 2. - 380.).abs() < 2.);
        }
        assert!(find(&rt, "entry/success/sender").is_none());
        capture_surface(&mut rt, "deployment-rows", 760, 540);
        press(&mut rt, "entry/success/deployment");
        settle(&mut rt);
        assert!(rt.state.expanded_messages.contains("entry/success/deployment"));
        assert!(!rt.state.expanded_messages.contains("entry/failure/deployment"));
    }
}
