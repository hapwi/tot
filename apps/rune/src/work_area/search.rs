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
    remaining: usize,
}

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
        self.local.search_job.request(self.code_query(), move |query| {
            let page = client.search_project(&query);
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
                // response. Stop after eight pages, on interaction, or at a hit.
                let more = page.matches.is_empty()
                    && !page.cursor.is_empty()
                    && self.search.remaining > 0
                    && visible;
                if more {
                    self.search.remaining -= 1;
                    self.search.cursor = page.cursor.clone();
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
        s.remaining = 7;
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
