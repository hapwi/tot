use super::{Colors, LABEL, META, State, glyph, icons, label, pull_request_links};
use crate::transcript::MergedPullRequest;
use rune::{Cursor, El};

pub(super) fn row<'a>(pulls: impl Iterator<Item = &'a MergedPullRequest>, entry: &str, column: f32, c: &Colors, embedded: bool) -> El {
    let merged = pull_request_links::merged_tone(c);
    rune::row()
        .key(entry.to_owned())
        .w(column)
        .items_start()
        .flex_wrap()
        .gap(5.)
        .children(pulls.map(|pr| {
            let url = pr.url.clone();
            let reference = format!("{} #{}", pr.repository, pr.number);
            let description = format!(
                "Merged pull request {reference}: {}",
                pr.title
            );
            rune::row()
                .key(format!("{entry}/{}", pr.url))
                .max_w(column)
                .min_w(0.)
                .min_h(if embedded { 44. } else { 28. })
                .px(7.)
                .gap(7.)
                .items_center()
                .radius(5.)
                .fill(merged.alpha(0.08))
                .hover_fill(merged.alpha(0.15))
                .focus_ring(2., 1.5, merged)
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
                .child(glyph(&crate::hugeicons::GIT_MERGE, 14., merged).a11y_hidden())
                .child(label("Merged", META, merged))
                .child(label(&pr.repository, LABEL, c.text).max_lines(1)
                    .max_w((column - 184.).clamp(20., 230.)).min_w(0.).shrink())
                .child(label(&format!("#{}", pr.number), LABEL, c.text).max_lines(1))
                .child(glyph(&icons::CHEVRON_RIGHT, 12., c.secondary).a11y_hidden())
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

    const MERGED: &str = "https://github.com/example/tot/pull/1535";
    const OTHER_REPO: &str = "https://github.com/example/notes/pull/1535";
    const GUIDE: &str = "https://example.com/guide";
    const CODE_ONLY: &str = "https://github.com/example/tot/pull/1536";
    const MERGED_TWO: &str = "https://github.com/example/tot/pull/1537";
    const OPEN: &str = "https://github.com/example/tot/pull/1550";
    const DRAFT: &str = "https://github.com/example/tot/pull/1551";
    const FAILED: &str = "https://github.com/example/tot/pull/1552";
    const FOREIGN: &str = "https://github.com/example/notes/pull/1552";

    fn linked_fixture() -> State {
        let mut s = fixture();
        s.messages[3].text = format!("All 15 checks passed before merging <{MERGED}>.");
        s.messages[4].text = format!("Next up: [review the résumé export]({OTHER_REPO}). See [the test guide]({GUIDE}).");
        s.messages[6].text = format!("The example URL stays as code: `{CODE_ONLY}`.");
        s
    }

    fn observed(url: &str, project: &str, repository: &str, number: u64, draft: bool, failing: bool) -> serde_json::Value {
        json!({"projectId":project, "host":"github.com", "repository":repository, "number":number,
            "url":url, "state":"open", "isDraft":draft, "observedAt":1_797_600_629_000u64, "checksFailing":failing})
    }

    fn status_fixture() -> State {
        let mut s = linked_fixture();
        s.catalog_loaded = true;
        s.catalog.project_bots[0].project_id = Some("fixture-tot".into());
        s.messages[2].merged_pull_requests.push(crate::transcript::MergedPullRequest {
            repository: "example/tot".into(), number: 1537, title: "Keep notes sorted".into(), url: MERGED_TWO.into(),
        });
        s.messages[3].text = format!("Merged <{MERGED}> and <{MERGED_TWO}>.");
        s.messages[4].text = format!("Review <{OPEN}>, draft <{DRAFT}>, and open <{FAILED}>.");
        s.messages[5].text = format!("An external reference: <{FOREIGN}>.");
        s.review.load_for_test(json!({"chatPullRequests":[
            observed(OPEN, "fixture-tot", "example/tot", 1550, false, false),
            observed(DRAFT, "fixture-tot", "example/tot", 1551, true, false),
            observed(FAILED, "fixture-tot", "example/tot", 1552, false, true),
            observed(FOREIGN, "fixture-notes", "example/notes", 1552, true, false),
            observed(CODE_ONLY, "fixture-tot", "example/tot", 1536, false, true),
        ]}), None);
        s
    }

    #[test]
    fn statuses_stay_scoped_and_expire_without_replacing_chat_links() {
        let mut rt = Runtime::new(status_fixture(), view, (840., 790.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        let link = |rt: &Runtime<State>, url| rt.elements().into_iter()
            .find(|e| e.role == "link" && e.key.as_deref() == Some(url));
        let help = |rt: &Runtime<State>, url| link(rt, url).unwrap().help;
        settle(&mut rt);
        assert_eq!(help(&rt, OPEN).as_deref(), Some("Open pull request · example/tot #1550"));
        assert_eq!(help(&rt, DRAFT).as_deref(), Some("Draft pull request · example/tot #1551"));
        assert_eq!(help(&rt, FAILED).as_deref(), Some("Open pull request · example/tot #1552 · Checks failed"));
        assert_eq!(help(&rt, FOREIGN).as_deref(), Some("Pull request · example/notes #1552"));
        assert_eq!(help(&rt, MERGED_TWO).as_deref(), Some("Merged pull request · example/tot #1537"));
        assert!(find(&rt, &format!("Draft/{DRAFT}")).is_some());
        assert!(find(&rt, &format!("Checks failed/{FAILED}")).is_some());
        assert!(find(&rt, &format!("Draft/{FOREIGN}")).is_none());
        assert!(find(&rt, &format!("Checks failed/{CODE_ONLY}")).is_none());

        for _ in 0..40 {
            rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
            rt.frame(0.);
            if link(&rt, FAILED).is_some_and(|e| e.focused) { break; }
        }
        let before = link(&rt, FAILED).unwrap();
        assert!(before.focused);
        rt.update(|s, _| s.review.age_chat_prs_for_test());
        settle(&mut rt);
        let after = link(&rt, FAILED).unwrap();
        assert!(after.focused);
        assert_eq!(before.path, after.path);
        assert_eq!(before.text, after.text);
        assert_eq!(after.help.as_deref(), Some("Pull request · example/tot #1552"));
        assert!(find(&rt, &format!("Checks failed/{FAILED}")).is_none());
        assert_eq!(help(&rt, MERGED).as_deref(), Some("Merged pull request · example/tot #1535"));
        rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
        settle(&mut rt);
        assert_eq!(rt.state.work_area_state.take_open_url(), None);
        assert!(rt.state.work_area_state.active_tab().unwrap().title().starts_with("#1552 "));
    }

    const LINKED: &str = "entry/link-300";

    /// A long chat with a link in every other reply. Reply 300 names `OPEN`,
    /// far enough from the end that a normal window never mounts it.
    fn long_linked_fixture() -> State {
        let mut s = status_fixture();
        s.history_loaded = true;
        s.transcript_windowed = Some(true);
        s.messages = (0..600).map(|i| serde_json::from_value(json!({
            "id": format!("link-{i}"), "runId": format!("link-run-{i}"), "sourceThreadId": "bot-thread",
            "role": if i % 2 == 0 { "assistant" } else { "user" },
            "text": match i {
                300 => format!("Needle review <{OPEN}>."),
                596 => format!("Draft <{DRAFT}>, failing <{FAILED}> and [notes]({FOREIGN})."),
                i if i % 4 == 0 => format!("Update {i} on <https://github.com/example/tot/pull/{}>.", 2000 + i),
                i => format!("Update {i}."),
            },
        })).unwrap()).collect();
        s
    }

    fn link(rt: &Runtime<State>, url: &str) -> Option<rune::ElementInfo> {
        rt.elements().into_iter().find(|e| !e.exiting && e.role == "link" && e.key.as_deref() == Some(url))
    }

    fn help(rt: &Runtime<State>, url: &str) -> Option<String> { link(rt, url).unwrap().help }

    fn show(rt: &mut Runtime<State>, key: &'static str) {
        rt.update(move |_, tx| tx.scroll_into_view(key));
        settle(rt);
        assert!(find(rt, key).is_some(), "{key} is mounted");
    }

    fn status_rows(failing: bool, draft_card: bool) -> serde_json::Value {
        json!({"chatPullRequests":[
            observed(OPEN, "fixture-tot", "example/tot", 1550, false, failing),
            observed(DRAFT, "fixture-tot", "example/tot", 1551, true, false),
        ], "pullEvents": if draft_card { json!([{
            "key":"draft", "ref":{"projectId":"fixture-tot","host":"github.com","repository":"example/tot","number":1551},
            "projectTitle":"Tot", "url":DRAFT, "title":"Draft change", "createdAt":"2026-12-01T00:00:00Z", "state":"draft",
        }]) } else { json!([]) }})
    }

    #[test]
    fn offscreen_pr_links_build_only_when_their_row_is_shown() {
        let built = || crate::performance::BUILT_ROWS.replace(0);
        built();
        let mut rt = Runtime::new(long_linked_fixture(), view, (840., 790.), Env::new(true, 1.));
        settle(&mut rt);
        let first = built();
        assert!(first <= 60, "built {first} rows for one viewport");
        assert!(find(&rt, LINKED).is_none());
        assert_eq!(help(&rt, DRAFT).as_deref(), Some("Draft pull request · example/tot #1551"));
        assert_eq!(help(&rt, FAILED).as_deref(), Some("Open pull request · example/tot #1552 · Checks failed"));
        assert_eq!(help(&rt, FOREIGN).as_deref(), Some("Pull request · example/notes #1552"));

        rt.update(|_, tx| tx.focus("message", true));
        rt.frame(0.016);
        built();
        for (i, c) in "keep typing".chars().enumerate() {
            rt.key(KeyEvent { key: Key::Text(c.to_string()), mods: Default::default() });
            rt.frame(0.016);
            // The first key can move the mounted window by a row.
            if i == 0 { assert!(built() <= 2); }
        }
        assert_eq!(rt.state.editor.text, "keep typing");
        assert_eq!(built(), 0, "typing leaves every reply alone");

        // Refreshing every status also touches only the mounted window.
        rt.update(|s, _| s.review.load_for_test(status_rows(true, false), None));
        settle(&mut rt);
        let refreshed = built();
        assert!(refreshed <= 40, "a refresh rebuilt {refreshed} rows");
        assert!(help(&rt, FAILED).unwrap().starts_with("Pull request"));
    }

    #[test]
    fn offscreen_pr_links_use_the_latest_status_when_they_return() {
        for mini in [false, true] {
            let mut s = long_linked_fixture();
            if mini {
                s.work_area = true;
                s.work_area_state.bench.expanded = true;
                s.work_area_state.mini_chat.open = true;
            }
            let mut rt = Runtime::new(s, view, (1200., 790.), Env::new(true, 1.));
            rt.on_key = Some(on_key);
            settle(&mut rt);
            assert_eq!(find(&rt, "mini-chat-header").is_some(), mini);
            show(&mut rt, LINKED);
            assert_eq!(help(&rt, OPEN).as_deref(), Some("Open pull request · example/tot #1550"));

            // Changed while unmounted.
            show(&mut rt, "entry/link-599");
            assert!(find(&rt, LINKED).is_none());
            rt.update(|s, _| s.review.load_for_test(status_rows(true, false), None));
            settle(&mut rt);
            show(&mut rt, LINKED);
            assert_eq!(help(&rt, OPEN).as_deref(), Some("Open pull request · example/tot #1550 · Checks failed"));
            assert!(find(&rt, &format!("Checks failed/{OPEN}")).is_some());

            // Expired while unmounted, as when updates stop arriving, then restored in place.
            show(&mut rt, "entry/link-599");
            rt.update(|s, _| s.review.age_chat_prs_for_test());
            settle(&mut rt);
            show(&mut rt, LINKED);
            assert_eq!(help(&rt, OPEN).as_deref(), Some("Pull request · example/tot #1550"));
            assert!(find(&rt, &format!("Checks failed/{OPEN}")).is_none());
            rt.update(|s, _| s.review.load_for_test(status_rows(false, false), None));
            settle(&mut rt);
            assert_eq!(help(&rt, OPEN).as_deref(), Some("Open pull request · example/tot #1550"));

            // Proof can arrive after the reply is on screen and focused.
            for _ in 0..200 {
                if link(&rt, OPEN).is_some_and(|e| e.focused) { break; }
                rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
                rt.frame(0.016);
            }
            let before = link(&rt, OPEN).filter(|e| e.focused).expect("the link takes focus");
            let run = rt.state.messages[300].run_id.clone();
            rt.update(move |s, _| s.messages.push(serde_json::from_value::<ThreadItem>(json!({
                "type":"notification", "itemId":"late-proof", "sourceThreadId":"bot-thread", "runId":run, "text":"Merged",
                "mergedPullRequests":[{"repository":"example/tot","number":1550,"title":"Sort notes","url":OPEN}],
            })).unwrap().present(true).unwrap()));
            settle(&mut rt);
            let after = link(&rt, OPEN).unwrap();
            assert_eq!(after.help.as_deref(), Some("Merged pull request · example/tot #1550"));
            assert!(after.focused);
            assert_eq!(before.path, after.path);
            assert_eq!(before.text, after.text);
            rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            settle(&mut rt);
            assert!(rt.state.work_area_state.active_tab().unwrap().title().starts_with("#1550 "));
        }
    }

    #[test]
    fn offscreen_pr_links_keep_drafts_streaming_copy_and_search() {
        let mut rt = Runtime::new(long_linked_fixture(), view, (840., 790.), Env::new(true, 1.));
        rt.on_key = Some(on_key);
        settle(&mut rt);
        assert!(find(&rt, &format!("Draft/{DRAFT}")).is_some());
        rt.update(|s, _| s.review.load_for_test(status_rows(false, true), None));
        settle(&mut rt);
        show(&mut rt, "entry/link-596");
        assert!(find(&rt, &format!("Draft/{DRAFT}")).is_none(), "the draft card already says so");
        assert_eq!(help(&rt, DRAFT).as_deref(), Some("Draft pull request · example/tot #1551"));

        let shown = |rt: &Runtime<State>, text: &str| rt.elements().iter()
            .any(|e| !e.exiting && e.text.as_deref().is_some_and(|t| t.contains(text)));
        rt.update(|s, _| s.messages[596].streaming = true);
        settle(&mut rt);
        assert!(shown(&rt, DRAFT));
        assert_eq!(help(&rt, DRAFT), None);
        rt.update(|s, _| s.messages[596].streaming = false);
        settle(&mut rt);
        assert_eq!(help(&rt, DRAFT).as_deref(), Some("Draft pull request · example/tot #1551"));

        rt.key(KeyEvent { key: Key::Command('f'), mods: rune::Mods { cmd: true, ..Default::default() } });
        settle(&mut rt);
        rt.key(KeyEvent { key: Key::Text("needle review".into()), mods: Default::default() });
        settle(&mut rt);
        assert_eq!(rt.state.chat_find.current.as_deref(), Some(LINKED));
        let [x, y, w, h] = link(&rt, OPEN).expect("search mounts the reply").rect;
        assert!((0. ..790.).contains(&y));
        assert_eq!(help(&rt, OPEN).as_deref(), Some("Open pull request · example/tot #1550"));
        let clipboard = rune::clipboard::memory();
        rt.use_clipboard(&clipboard);
        rt.secondary_down(x + w / 2., y + h / 2.);
        rt.secondary_up(x + w / 2., y + h / 2.);
        settle(&mut rt);
        press(&mut rt, "message-action-copy");
        assert_eq!(clipboard.text().as_deref().map(String::as_str), Some(format!("Needle review <{OPEN}>.").as_str()));
    }

    #[test]
    fn multiple_verified_merge_chips_preserve_pr_numbers_in_a_narrow_chat() {
        let mut rt = Runtime::new(status_fixture(), view, (390., 760.), Env::new(true, 1.));
        settle(&mut rt);
        for (url, number) in [(MERGED, "#1535"), (MERGED_TWO, "#1537")] {
            let key = format!("entry/merge/{url}");
            let [x, _, width, _] = find(&rt, &key).unwrap();
            assert!(x >= 0. && x + width <= 390.);
            let head = rt.elements().iter().find(|el| el.key.as_deref() == Some(&key)).unwrap().path.clone();
            assert!(rt.elements().iter().any(|el| el.path.starts_with(&head)
                && el.text.as_deref() == Some(number) && !el.text_cut && el.visible[2] > 0.));
        }
    }

    #[test]
    fn inline_pr_requires_same_run_proof_and_keeps_link_navigation() {
        for (width, dark) in [(1040., true), (390., false)] {
            let page = Page::Project("project".into());
            let mut s = linked_fixture();
            s.editor = rune::TextEdit::new("keep my draft");
            let mut rt = Runtime::new(s, view, (width, 760.), Env::new(dark, 1.));
            rt.on_key = Some(on_key);
            let link = |rt: &Runtime<State>, url| rt.elements().into_iter()
                .find(|e| e.role == "link" && e.key.as_deref() == Some(url));
            let help = |rt: &Runtime<State>, url| link(rt, url).unwrap().help;
            settle(&mut rt);
            assert_eq!(help(&rt, MERGED).as_deref(), Some("Merged pull request · example/tot #1535"));
            assert_eq!(help(&rt, OTHER_REPO).as_deref(), Some("Pull request · example/notes #1535"));
            assert_eq!(help(&rt, GUIDE), None);
            assert!(link(&rt, CODE_ONLY).is_none());
            let visible = |rt: &Runtime<State>, needle: &str| rt.elements().iter().any(|e| {
                e.text.as_deref().is_some_and(|text| {
                    text.replace(['\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}'], "").contains(needle)
                })
            });
            assert!(visible(&rt, "All 15 checks passed before merging example/tot #1535."));
            assert!(visible(&rt, "review the résumé export"));
            assert!(rt.state.messages[3].text.contains(MERGED));

            rt.update(|s, _| s.messages[3].streaming = true);
            settle(&mut rt);
            assert!(visible(&rt, MERGED), "streaming does not replace the address");
            assert_eq!(help(&rt, MERGED), None, "streaming does not enrich an incomplete URL");
            rt.update(|s, _| {
                s.messages[3].streaming = false;
                s.messages[3].run_id = Some("another".into());
            });
            settle(&mut rt);
            assert_eq!(help(&rt, MERGED).as_deref(), Some("Pull request · example/tot #1535"));
            rt.update(|s, _| s.messages[3].run_id = Some("merge-run".into()));
            settle(&mut rt);
            assert_eq!(help(&rt, MERGED).as_deref(), Some("Merged pull request · example/tot #1535"));

            if width > 400. {
                let [x, y, w, h] = link(&rt, MERGED).unwrap().rect;
                rt.pointer_down(x + w / 2., y + h / 2.);
                rt.pointer_up(x + w / 2., y + h / 2.);
            } else {
                for _ in 0..30 {
                    rt.key(KeyEvent { key: Key::Tab, mods: Default::default() });
                    rt.frame(0.);
                    if link(&rt, MERGED).is_some_and(|e| e.focused) { break; }
                }
                assert!(link(&rt, MERGED).is_some_and(|e| e.focused && e.focus_visible));
                rt.key(KeyEvent { key: Key::Enter, mods: Default::default() });
            }
            settle(&mut rt);
            assert!(rt.state.work_area_state.is_browser_visible());
            assert_eq!(rt.state.work_area_state.take_open_url().as_deref(), Some(MERGED));
            assert_eq!(rt.state.page, page);
            assert_eq!(rt.state.editor.text, "keep my draft");
        }
    }

    #[test]
    fn merged_pr_thread_event_preserves_order_and_separates_other_runs() {
        for (width, height) in [(1040., 760.), (390., 760.)] {
            let mut s = fixture();
            s.catalog.project_bots[0].project_id = Some("fixture-tot".into());
            let mut rt = Runtime::new(s, view, (width, height), Env::new(true, 1.));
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
            assert_eq!(rt.state.work_area_state.take_open_url(), None);
            assert!(rt.state.work_area_state.active_tab().unwrap().title().starts_with("#1535 "));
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
                ..rune::AppSpec::new("Pull request references fixture", dims, status_fixture, view)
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
