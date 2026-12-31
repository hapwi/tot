//! Per-tab search sessions. The host owns file policy and cursor validation.
use super::*;
use crate::work_area_client::{CodeQuery, SearchLine, SearchPage};

pub(super) type SearchResult = (CodeQuery, Result<SearchPage, String>);

#[derive(Default)]
pub(crate) struct ProjectSearch {
    pub open: bool,
    pub query: TextEdit,
    pub case: bool,
    pub word: bool,
    pub regex: bool,
    pub page: Option<SearchPage>,
    pub error: Option<String>,
    pub selected: usize,
    pub loading: bool,
    pub previous: Vec<String>,
    cursor: String,
    open_first: bool,
    /// Windows left before a sparse search waits for the user.
    remaining: usize,
}

const SEARCH_WINDOWS: usize = 8;

impl ProjectTab {
    fn code_query(&self) -> CodeQuery {
        CodeQuery {
            project: self.project_id.clone(),
            target: self.target.clone(),
            text: self.search.query.text.clone(),
            case: self.search.case,
            word: self.search.word,
            regex: self.search.regex,
            cursor: self.search.cursor.clone(),
        }
    }

    fn search_page(&mut self, client: WorkAreaClient) {
        self.search.loading = true;
        let windows = self.search.remaining;
        self.local.search_job.request(self.code_query(), move |query| {
            let page = client.search_project(&query, windows);
            (query, page)
        });
    }

    pub(super) fn poll_search(&mut self, client: &WorkAreaClient, visible: bool) -> (bool, Option<usize>) {
        if !visible {
            self.search.open_first = false;
        }
        let Some((query, result)) = self.local.search_job.take() else {
            return (false, None);
        };
        if !self.search.open || query != self.code_query() {
            return (false, None);
        }
        self.search.loading = false;
        match result {
            Ok(page) => {
                // Continue a sparse search without accumulating an unbounded
                // response. Stop after eight windows, on interaction, or at a hit.
                self.search.remaining = self.search.remaining.saturating_sub(page.windows.max(1));
                let more = page.matches.is_empty()
                    && !page.cursor.is_empty()
                    && self.search.remaining > 0
                    && visible;
                if more {
                    self.search.cursor = page.cursor.clone();
                } else if !page.position.is_empty() {
                    // Previous returns to the window shown, not to where a
                    // response covering several windows began.
                    self.search.cursor = page.position.clone();
                }
                self.search.page = Some(page);
                if more {
                    self.search_page(client.clone());
                    return (true, None);
                }
            }
            Err(message) => self.search.error = Some(message),
        }
        let open = std::mem::take(&mut self.search.open_first);
        (true, (open && self.search.error.is_none()).then_some(0))
    }
}

impl WorkAreaState {
    pub(crate) fn search_project(&mut self, id: u64, tx: &mut Tx) {
        self.set_project_view(id, ProjectSubView::Files);
        self.clear_selected_file(id);
        if let Some(p) = self.project_tab_mut(id) {
            p.search.open = true;
            tx.focus_when_shown("project-query", true);
            tx.select_all_text("project-query");
        }
    }

    pub(crate) fn close_search(&mut self, id: u64) {
        if let Some(p) = self.project_tab_mut(id) {
            p.local.search_job.cancel();
            p.search.open = false;
            p.search.open_first = false;
            p.search.loading = false;
        }
    }

    pub(crate) fn run_search(&mut self, id: u64, direction: i8) {
        let client = self.client.clone();
        let Some(p) = self.project_tab_mut(id) else { return };
        let s = &mut p.search;
        if !s.open {
            return;
        }
        if direction > 0 {
            let Some(page) = s.page.as_ref().filter(|p| !p.cursor.is_empty()) else {
                return;
            };
            s.previous
                .push(std::mem::replace(&mut s.cursor, page.cursor.clone()));
        } else if direction < 0 {
            let Some(previous) = s.previous.pop() else { return };
            s.cursor = previous;
        } else {
            s.previous.clear();
            s.cursor.clear();
        }
        p.local.search_job.cancel();
        s.page = None;
        s.error = None;
        s.selected = 0;
        s.remaining = SEARCH_WINDOWS;
        s.loading = false;
        s.open_first = false;
        if !s.query.text.trim().is_empty() {
            p.search_page(client);
        }
    }

    pub(crate) fn open_hit(&mut self, id: u64, index: usize, new_tab: bool) {
        let Some(p) = self.project_tab_mut(id) else { return };
        if p.search.loading {
            p.search.open_first = true;
            return;
        }
        let Some(SearchLine { path, line, .. }) = p
            .search
            .page
            .as_ref()
            .and_then(|page| page.matches.get(index))
            .cloned()
        else {
            return;
        };
        p.search.selected = index;
        if new_tab {
            self.open_project_file_link(id, &path, Some(line));
            return;
        }
        self.request_file(id, &path, true);
        if let Some(p) = self.project_tab_mut(id) {
            p.file_position = Default::default();
            p.file_find = Default::default();
            p.render_markdown = false;
            p.extra.document.line = Some((line, p.extra.document.next_line_request()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{io::{BufRead, BufReader, Write}, time::{Duration, Instant}};

    /// A host with 20 windows of files and one hit, answering up to `wide` empty windows at once.
    /// An older host (`None`) ignores the request's window count and does not report its own.
    /// Returns each request's (cursor, windows) pair as it arrives.
    fn search_host(hit: usize, wide: Option<usize>, drop_after: usize) -> (String, std::sync::mpsc::Receiver<(String, usize)>) {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", server.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut searches = 0;
            for stream in server.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
                let Some(first) = lines.next() else { continue };
                for line in lines { if line.is_empty() { break; } }
                let mut body = json!({"entries":[]});
                if first.contains("view=search") {
                    let url = reqwest::Url::parse(&format!("http://x{}", first.split(' ').nth(1).unwrap())).unwrap();
                    let arg = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned()).unwrap_or_default();
                    let (cursor, windows) = (arg("cursor"), arg("windows").parse::<usize>().unwrap());
                    searches += 1;
                    if tx.send((cursor.clone(), windows)).is_err() { return; }
                    if searches > drop_after { continue; }
                    let start = cursor.parse::<usize>().unwrap_or(0);
                    let mut at = start;
                    while at != hit && at < 19 && at + 1 - start < wide.unwrap_or(1).min(windows) { at += 1; }
                    body = json!({"matches": if at == hit { json!([{"path":"a.rs","line":1,"text":"needle"}]) } else { json!([]) },
                        "cursor": if at == 19 { String::new() } else { (at + 1).to_string() },
                        "scanned":(at + 1) * 800, "total":16000, "skipped":0});
                    if wide.is_some() {
                        body["windows"] = json!(at + 1 - start);
                        body["position"] = json!(if at == start { cursor } else { at.to_string() });
                    }
                }
                let body = body.to_string();
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        (endpoint, rx)
    }

    fn searching(endpoint: &str) -> (WorkAreaState, u64) {
        let connection = crate::host::Connection { endpoint: endpoint.into(), instance_id: String::new(), access_token: String::new() };
        let client = WorkAreaClient::new(endpoint, "", "", None).unwrap();
        let mut wa = WorkAreaState::new(client, Host::new(connection, None).unwrap());
        wa.open_project("demo", "Demo");
        let id = wa.active_tab().unwrap().id;
        let p = wa.project_tab_mut(id).unwrap();
        p.search.open = true;
        p.search.query.text = "needle".into();
        (wa, id)
    }

    #[test]
    fn project_search_keeps_its_file_bound_and_pages_on_old_and_new_hosts() {
        // Direction to run, then the requests expected from it and the files scanned at the end.
        type Step = (i8, Vec<(&'static str, usize)>, usize);
        let old = |from: usize| (0..8).map(|i| (["", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"][from + i], 8 - i)).collect::<Vec<_>>();
        let cases: Vec<(&str, usize, Option<usize>, Vec<Step>)> = vec![
            // Sparse: both hosts stop after 6,400 files, and Next allows another 6,400.
            ("old host", 99, None, vec![(0, old(0), 6400), (1, old(8), 12800), (-1, vec![("7", 8)], 0)]),
            ("wide host", 99, Some(8), vec![(0, vec![("", 8)], 6400), (1, vec![("8", 8)], 12800)]),
            ("host out of time", 99, Some(3), vec![(0, vec![("", 8), ("3", 5), ("6", 2)], 6400)]),
            // Previous returns to the window that was shown, not where its response began.
            ("old hit", 2, None, vec![(0, old(0)[..3].to_vec(), 2400), (1, vec![("3", 8)], 0), (-1, vec![("2", 8)], 2400)]),
            ("wide hit", 2, Some(8), vec![(0, vec![("", 8)], 2400), (1, vec![("3", 8)], 8800), (-1, vec![("2", 8)], 2400)]),
        ];
        for (name, hit, wide, steps) in cases {
            let (endpoint, requests) = search_host(hit, wide, usize::MAX);
            let (mut wa, id) = searching(&endpoint);
            for (direction, expected, scanned) in steps {
                wa.run_search(id, direction);
                for (cursor, windows) in &expected {
                    let deadline = Instant::now() + Duration::from_secs(10);
                    let request = loop {
                        wa.poll_local_project(0, true);
                        if let Ok(request) = requests.try_recv() { break request; }
                        assert!(Instant::now() < deadline, "{name}: no request at {cursor:?}");
                        std::thread::sleep(Duration::from_millis(2));
                    };
                    assert_eq!((request.0.as_str(), request.1), (*cursor, *windows), "{name}");
                }
                if scanned == 0 { continue; }
                wait_for_search(&mut wa, id);
                let page = wa.project_tab_mut(id).unwrap().search.page.as_ref().unwrap();
                assert_eq!(page.scanned, scanned, "{name}");
                assert!(requests.recv_timeout(Duration::from_millis(300)).is_err(), "{name}: searched past its bound");
            }
        }
    }

    fn wait_for_search(wa: &mut WorkAreaState, id: u64) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while wa.project_tab_mut(id).unwrap().search.loading {
            assert!(Instant::now() < deadline);
            wa.poll_local_project(0, true);
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn project_search_reports_a_connection_dropped_between_windows() {
        let (endpoint, requests) = search_host(99, Some(3), 1);
        let (mut wa, id) = searching(&endpoint);
        wa.run_search(id, 0);
        wait_for_search(&mut wa, id);
        let search = &wa.project_tab_mut(id).unwrap().search;
        assert!(search.error.is_some());
        assert_eq!(search.page.as_ref().unwrap().scanned, 2400);
        assert_eq!(requests.try_iter().map(|r| r.0).collect::<Vec<_>>(), ["", "3"]);
    }
}
