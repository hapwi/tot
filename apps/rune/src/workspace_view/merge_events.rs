use super::{Colors, LABEL, META, State, glyph, icons, label};
use crate::transcript::Message;
use rune::{Cursor, El, Icon, col};

// T3 Code's GitHub source-control icon. See apps/rune/GitHub-icon.NOTICE.txt.
const GITHUB: Icon = Icon {
    name: "github",
    view: 16.,
    body: r#"<path fill="currentColor" fill-rule="evenodd" d="M8 0C3.58 0 0 3.58 0 8C0 11.54 2.29 14.53 5.47 15.59C5.87 15.66 6.02 15.42 6.02 15.21C6.02 15.02 6.01 14.39 6.01 13.72C4 14.09 3.48 13.23 3.32 12.78C3.23 12.55 2.84 11.84 2.5 11.65C2.22 11.5 1.82 11.13 2.49 11.12C3.12 11.11 3.57 11.7 3.72 11.94C4.44 13.15 5.59 12.81 6.05 12.6C6.12 12.08 6.33 11.73 6.56 11.53C4.78 11.33 2.92 10.64 2.92 7.58C2.92 6.71 3.23 5.99 3.74 5.43C3.66 5.23 3.38 4.41 3.82 3.31C3.82 3.31 4.49 3.1 6.02 4.13C6.66 3.95 7.34 3.86 8.02 3.86C8.7 3.86 9.38 3.95 10.02 4.13C11.55 3.09 12.22 3.31 12.22 3.31C12.66 4.41 12.38 5.23 12.3 5.43C12.81 5.99 13.12 6.7 13.12 7.58C13.12 10.65 11.25 11.33 9.47 11.53C9.76 11.78 10.01 12.26 10.01 13.01C10.01 14.08 10 14.94 10 15.21C10 15.42 10.15 15.67 10.55 15.59C13.71 14.53 16 11.53 16 8C16 3.58 12.42 0 8 0Z"/>"#,
};

pub(super) fn row(message: &Message, entry: &str, column: f32, c: &Colors) -> El {
    col()
        .key(entry.to_owned())
        .w(column)
        .gap(3.)
        .children(message.merged_pull_requests.iter().map(|pr| {
            let url = pr.url.clone();
            let reference = format!("{} #{}", pr.repository, pr.number);
            let description = format!(
                "Merged pull request {reference}: {}. Open on GitHub",
                pr.title
            );
            rune::row()
                .key(format!("{entry}/{}", pr.url))
                .w_full()
                .min_h(36.)
                .px(9.)
                .gap(8.)
                .items_center()
                .radius(7.)
                .fill(c.card)
                .hover_fill(c.hover)
                .focus_ring(2., 1.5, c.secondary)
                .role("link")
                .label(description)
                .help(format!("{reference} · {}", pr.title))
                .cursor(Cursor::Pointer)
                .focusable(true)
                .press_on_return()
                .on_press_tx(move |s: &mut State, tx| {
                    if let crate::ChatLink::System(url) = s.route_chat_link(&url) {
                        let _ = tx.open_url(&url);
                    }
                })
                .child(glyph(&GITHUB, 15., c.text))
                .child(label("Merged", META, c.secondary))
                .child(
                    label(&reference, LABEL, c.text)
                        .max_lines(1)
                        .min_w(0.)
                        .shrink(),
                )
                .child(
                    label(&pr.title, META, c.secondary)
                        .max_lines(1)
                        .min_w(0.)
                        .grow(1.)
                        .shrink(),
                )
                .child(glyph(&icons::CHEVRON_RIGHT, 13., c.secondary))
        }))
}

#[cfg(test)]
mod tests {
    use super::super::{Page, State, view};
    use crate::{HistoryPage, on_key};
    use crate::{
        tests::{find, press, settle, state},
        transcript::ThreadItem,
    };
    use rune::{Env, Key, KeyEvent, Runtime};
    use serde_json::json;

    fn fixture() -> State {
        let mut s = state("http://127.0.0.1:1", false);
        s.rail_hidden = true;
        s.page = Page::Project("project".into());
        let items = [
            json!({"type":"user_message","itemId":"user","runId":"before","text":"Please check the integration."}),
            json!({"type":"assistant_message","itemId":"claim","runId":"before","text":"I’ll finish the checks before merging."}),
            json!({"type":"notification","itemId":"merge","runId":"merge-run","mergeStartsRun":true,"mergedPullRequests":[
                {"repository":"example/tot","number":1535,"title":"Recover worker reports saved through another SQLite connection","url":"https://github.com/example/tot/pull/1535"}
            ],"text":"Internal worker handoff"}),
            json!({"type":"assistant_message","itemId":"related","runId":"merge-run","text":"The database visibility fix is merged. All 15 focused checks passed."}),
            json!({"type":"assistant_message","itemId":"related-extra","runId":"merge-run","text":"The running desktop app still uses the installed version."}),
            json!({"type":"assistant_message","itemId":"other","runId":"another","text":"The sidebar change is ready for review."}),
            json!({"type":"assistant_message","itemId":"late","runId":"merge-run","text":"The developer checkout is clean."}),
            json!({"type":"notification","itemId":"unverified","runId":"unverified","text":"A message saying that a PR merged."}),
        ];
        s.messages = items
            .into_iter()
            .filter_map(|mut item| {
                item["sourceThreadId"] = json!("bot-thread");
                serde_json::from_value::<ThreadItem>(item)
                    .unwrap()
                    .present(true)
            })
            .collect();
        s
    }

    #[test]
    fn merged_pr_thread_event_preserves_order_and_separates_other_runs() {
        for (width, height) in [(1040., 760.), (390., 760.)] {
            let mut rt = Runtime::new(fixture(), view, (width, height), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            let bounds = |key| find(&rt, key).unwrap();
            let event = bounds("entry/merge");
            let related = bounds("entry/related");
            let extra = bounds("entry/related-extra");
            let other = bounds("entry/other");
            let late = bounds("entry/late");
            assert!(bounds("entry/claim")[1] < event[1]);
            assert!(
                event[1] < related[1]
                    && related[1] < extra[1]
                    && extra[1] < other[1]
                    && other[1] < late[1]
            );
            assert!(related[1] - event[1] - event[3] < other[1] - extra[1] - extra[3], "{event:?} {related:?} {extra:?} {other:?} {late:?}");
            assert!(extra[1] - related[1] - related[3] < late[1] - other[1] - other[3]);
            assert!(find(&rt, "entry/unverified").is_none());
            let key = "entry/merge/https://github.com/example/tot/pull/1535";
            let link = rt
                .elements()
                .into_iter()
                .find(|el| el.key.as_deref() == Some(key))
                .unwrap();
            assert_eq!(link.role, "link");
            assert!(
                link.label
                    .unwrap()
                    .contains("Merged pull request example/tot #1535")
            );
            let [x, _, w, _] = bounds(key);
            assert!(x >= 0. && x + w <= width);
            rt.update(|s, _| s.messages[2].merge_starts_run = false);
            settle(&mut rt);
            let unbound = find(&rt, "entry/related").unwrap();
            assert!(unbound[1] - event[1] > related[1] - event[1]);
            if width > 400. {
                press(&mut rt, key);
            } else {
                for _ in 0..20 {
                    rt.key(KeyEvent {
                        key: Key::Tab,
                        mods: Default::default(),
                    });
                    rt.frame(0.);
                    if rt
                        .elements()
                        .iter()
                        .any(|el| el.focused && el.key.as_deref() == Some(key))
                    {
                        break;
                    }
                }
                assert!(
                    rt.elements()
                        .iter()
                        .any(|el| el.focused && el.key.as_deref() == Some(key))
                );
                rt.key(KeyEvent {
                    key: Key::Enter,
                    mods: Default::default(),
                });
                rt.frame(0.);
            }
            assert!(rt.state.work_area);
        }
    }

    #[test]
    fn merged_pr_thread_event_keeps_its_place_when_verified_after_paging() {
        for paged in [2, 3] {
            let mut s = fixture();
            s.messages.remove(2);
            s.older_messages = s.messages.drain(..paged).collect();

            for _ in 0..2 {
                s.recent_loaded(HistoryPage {
                    earlier_conversation: None,
                    messages: fixture().messages,
                    older: None,
                    tracked_send: None,
                });
                let ids: Vec<_> = s.older_messages.iter().chain(&s.messages)
                    .filter_map(|message| message.id.as_deref()).collect();
                assert_eq!(ids, ["user", "claim", "merge", "related", "related-extra", "other", "late"]);
            }
        }
    }

    #[test]
    #[ignore]
    fn merged_pr_thread_event_fixture_snapshots() {
        let Ok(dir) = std::env::var("TOT_MERGE_SNAP_DIR") else {
            return;
        };
        for (name, size, dims, theme) in [
            ("desktop", "1040x760", (1040., 760.), "dark"),
            ("narrow", "390x760", (390., 760.), "light"),
        ] {
            let spec = rune::AppSpec {
                fonts: crate::APP_FONTS,
                families: crate::APP_FAMILIES,
                ..rune::AppSpec::new("Merged pull request fixture", dims, fixture, view)
            };
            let out = format!("{dir}/{name}.png");
            rune::App::new(spec)
                .args(
                    ["--snap", &out, "--size", size, "--theme", theme, "--settle"]
                        .map(String::from),
                )
                .try_run()
                .unwrap();
        }
    }
}
