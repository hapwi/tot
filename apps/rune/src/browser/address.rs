//! Address editing belongs to Rune. Only a submitted address reaches Chromium.
use super::*;

const LIST: &str = "browser-address-suggestions";

pub(super) struct Edit {
    start: bool,
    matches: Vec<(Page, bool)>,
    selected: Option<usize>,
}

impl Browser {
    pub(super) fn edit_address(&mut self, start: bool) {
        self.select_address_on_click = false;
        let input = if start { &self.start_address } else { &self.address };
        let query = input.text.trim().to_lowercase();
        let mut matches = Vec::new();
        if !query.is_empty() && self.tab().is_some_and(|tab| tab.shareable() && !tab.bot_controlled())
            && self.panel.is_none() && (self.active_blank() || crate::browser_engine::chromium_requested())
        {
            let favorites = self.library.favorites.iter().map(|p| (p, true));
            let recent = self.library.recent.iter().map(|p| (p, false));
            let mut seen = HashSet::new();
            for (page, favorite) in favorites.chain(recent) {
                let url = page.url.to_lowercase();
                let title = page.title.to_lowercase();
                let rank = if host_of(&url).starts_with(&query) || url.starts_with(&query) { 0 }
                    else if title.starts_with(&query) { 1 }
                    else if url.contains(&query) || title.contains(&query) { 2 }
                    else { continue };
                if seen.insert(&page.url) && library::revisitable(&page.url) {
                    matches.push((rank, page, favorite));
                }
            }
            matches.sort_by_key(|(rank, ..)| *rank);
        }
        self.address_edit = Some(Edit {
            start, selected: None,
            matches: matches.into_iter().take(5).map(|(_, page, favorite)| (page.clone(), favorite)).collect(),
        });
    }

    pub(super) fn address_blur(&mut self, start: bool) {
        if self.address_edit.as_ref().is_some_and(|edit| edit.start == start) {
            if start { self.address_edit = None; } else { self.sync_address(); }
        }
    }

    pub(super) fn address_key(&mut self, start: bool, ev: &KeyEvent, tx: &mut Tx) -> bool {
        self.select_address_on_click = false;
        if ev.key == Key::Enter && ev.mods.alt && !ev.mods.cmd && !ev.mods.ctrl && !ev.mods.shift {
            self.go(start, true, tx);
            return true;
        }
        if ev.mods.alt || ev.mods.shift || ev.mods.cmd || ev.mods.ctrl { return false; }
        match ev.key {
            Key::Escape => {
                self.sync_address();
                if !start && self.tab().is_some_and(|t| !t.blank() && !t.bot_controlled()) {
                    tx.focus("browser-viewport", false);
                } else {
                    tx.blur();
                }
                true
            }
            Key::Up | Key::Down => {
                let Some(edit) = self.address_edit.as_mut().filter(|e| e.start == start && !e.matches.is_empty()) else {
                    return false;
                };
                let n = edit.matches.len();
                // Cycling through the unselected position always returns to the user's text.
                let step = if ev.key == Key::Down { 1 } else { n };
                let index = (edit.selected.unwrap_or(n) + step) % (n + 1);
                edit.selected = (index < n).then_some(index);
                if index < n { tx.scroll_into_view_in(LIST, format!("browser-suggestion-{index}")); }
                true
            }
            _ => false,
        }
    }

    pub(super) fn go(&mut self, start: bool, new_tab: bool, tx: &mut Tx) {
        let selected = self.address_edit.as_ref().filter(|e| e.start == start)
            .and_then(|e| e.matches.get(e.selected?));
        let input = match selected {
            Some((page, _)) => page.url.clone(),
            None => if start { &self.start_address } else { &self.address }.text.clone(),
        };
        if !input.trim().is_empty() && self.open_address(&input, new_tab) {
            if self.active_blank() { self.focus_start(tx); }
            else { tx.focus("browser-viewport", false); }
        }
    }
}

pub(super) fn combobox(input: El, b: &Browser, start: bool) -> El {
    let edit = b.address_edit.as_ref().filter(|e| e.start == start && !e.matches.is_empty());
    let input = input.role("combobox").has_popup(rune::HasPopup::Listbox).expanded(edit.is_some());
    let Some(edit) = edit else { return input; };
    let input = input.controls(LIST);
    match edit.selected {
        Some(i) => input.active_descendant(format!("browser-suggestion-{i}")),
        None => input,
    }
}

pub(super) fn suggestions<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    let edit = b.address_edit.as_ref().filter(|e| !e.matches.is_empty())?;
    let start = edit.start;
    let anchor = if start { "browser-start-field" } else { "browser-address-field" };
    let rows = edit.matches.iter().enumerate().map(|(i, (page, favorite))| {
        let selected = edit.selected == Some(i);
        let item = row().key(format!("browser-suggestion-{i}")).w_full().h(44.).px(10.).gap(10.)
            .items_center().radius(8.).continuous_corners().cursor(Cursor::Pointer)
            .role("option").focus_selected(selected).label(format!("{} · {}", page.title, page.url))
            .preserve_focus_on_press(true)
            .on_press_tx(move |s: &mut S, tx| {
                let b = get(s);
                if let Some(edit) = &mut b.address_edit {
                    edit.selected = Some(i);
                    b.go(start, tx.mods().cmd, tx);
                }
            })
            .child(icon(if *favorite { &icons::STAR_FILLED } else { &GLOBE }, 15.).color(c.secondary))
            .child(col().grow(1.).min_w(0.).shrink()
                .child(text(&page.title).font(ROW).color(c.text).w_full().truncate())
                .child(text(&page.url).font(META).color(c.secondary).w_full().truncate_middle()));
        if selected { item.fill(c.active) } else { item.hover_fill(c.well_hover) }
    });
    Some(col().key(LIST).role("listbox").label("Favorites and recent pages")
        .anchored_fit(anchor, rune::Side::Bottom, rune::Align::Start, 5.).anchored_in("browser")
        .w(b.address_widths[start as usize].max(280.)).min_h(0.).shrink().scroll(ScrollSpec::default())
        .padding(4.).radius(12.).continuous_corners().fill(c.card).border(1., c.edge)
        .shadow(5., 18., rune::Color::BLACK.alpha(0.18)).raise().instant_changes()
        .preserve_focus_on_press(true).children(rows))
}

#[cfg(all(test, feature = "chromium", any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;
    use rune::{Env, Mods, Runtime};

    fn surface(width: f32, start: bool) -> Runtime<Browser> {
        let mut b = Browser::new();
        b.library = Library::default();
        let favorite = Page::new("https://docs.example.test/reference", "Documentation").unwrap();
        b.library.favorite(favorite.clone());
        b.library.remember(favorite);
        b.library.remember(Page::new("https://www.example.test/search?q=docs", "Docs search").unwrap());
        b.library.remember(Page::new("https://docs.example.test/?code=secret", "Docs login").unwrap());
        b.new_tab(if start { HOME } else { "https://current.example.test/" });
        let mut rt = Runtime::new(b, |b, _| view(b, |b| b, &[], &ThemeColors::new(true)),
            (width, 560.), Env::new(true, 1.));
        rt.frame(0.);
        rt
    }

    fn click(rt: &mut Runtime<Browser>, key: &str) {
        let (x, y) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.);
    }

    fn key(rt: &mut Runtime<Browser>, key: Key, alt: bool) {
        rt.key(KeyEvent { key, mods: Mods { alt, ..Default::default() } });
        rt.frame(0.);
    }

    #[test]
    fn browser_address_suggestions_use_local_matches_and_preserve_the_typed_choice() {
        for (width, start) in [(360., true), (740., false)] {
            let mut rt = surface(width, start);
            click(&mut rt, if start { START_KEY } else { ADDRESS_KEY });
            rt.paste("dOcS");
            rt.frame(0.);
            let edit = rt.state.address_edit.as_ref().unwrap();
            assert_eq!(edit.matches.len(), 2);
            assert!(edit.matches[0].1);
            let bounds = rt.elements().into_iter().find(|e| e.key.as_deref() == Some(LIST)).unwrap().rect;
            assert!(bounds[0] >= 0. && bounds[0] + bounds[2] <= width && bounds[3] >= 88., "{bounds:?}");
            key(&mut rt, Key::Down, false);
            key(&mut rt, Key::Down, false);
            key(&mut rt, Key::Up, false);
            assert_eq!(rt.state.address_edit.as_ref().unwrap().selected, Some(0));
            key(&mut rt, Key::Enter, true);
            assert_eq!(rt.state.tabs.len(), 2);
            assert_eq!(rt.state.tabs[0].blank(), start);
            assert_eq!(rt.state.tab().unwrap().url, "https://docs.example.test/reference");
            assert!(rt.state.address_edit.is_none());
            assert_eq!(rt.presented_focus_key(), Some("browser-viewport"));
        }
    }

    #[test]
    fn browser_address_go_and_enter_apply_only_the_displayed_choice() {
        let mut rt = surface(620., false);
        click(&mut rt, ADDRESS_KEY);
        rt.paste("docs");
        rt.frame(0.);
        key(&mut rt, Key::Down, false);
        key(&mut rt, Key::Enter, false);
        assert_eq!(rt.state.tab().unwrap().url, "https://docs.example.test/reference");
        click(&mut rt, ADDRESS_KEY);
        rt.paste("find a page");
        rt.frame(0.);
        click(&mut rt, "browser-go");
        assert_eq!(rt.state.tab().unwrap().url, "https://www.google.com/search?q=find+a+page");
        rt.state.tabs[0].private_sign_in = true;
        click(&mut rt, ADDRESS_KEY);
        rt.paste("docs");
        rt.frame(0.);
        assert!(rt.find(LIST).is_none());
        key(&mut rt, Key::Enter, true);
        assert_eq!(rt.state.tabs.len(), 1);
    }

    #[test]
    fn browser_address_redirect_and_escape_restore_the_latest_location() {
        let mut rt = surface(620., false);
        click(&mut rt, ADDRESS_KEY);
        rt.paste("docs");
        rt.frame(0.);
        let id = rt.state.tab().unwrap().id;
        rt.state.apply(Event::Url { id, url: "https://current.example.test/redirect".into() });
        assert_eq!(rt.state.address.text, "docs");
        key(&mut rt, Key::Escape, false);
        assert_eq!(rt.state.address.text, "https://current.example.test/redirect");
        assert_eq!(rt.presented_focus_key(), Some("browser-viewport"));
        click(&mut rt, ADDRESS_KEY);
        rt.paste("docs");
        rt.frame(0.);
        click(&mut rt, "browser-suggestion-1");
        assert_eq!(rt.state.tab().unwrap().url, "https://www.example.test/search?q=docs");
        assert_eq!(rt.state.tabs.len(), 1);
    }

    #[test]
    fn browser_address_restore_allows_searches_but_never_auth_responses() {
        for url in ["https://example.test/results?q=red+fox&page=2", "https://example.test/file#L2-L12"] {
            let mut b = Browser::new();
            b.new_tab(url);
            b.close_tab(0);
            assert!(b.reopen_after(None));
            assert_eq!(b.tab().unwrap().url, url);
        }
        for url in ["https://example.test/callback?q=anything", "https://example.test/?q=test&%63ode=private",
            "https://example.test/#access_token=private", "https://accounts.google.com./?q=secret",
            "https://user:password@example.test/?q=secret", "https://example.test/?q=a&state=private"] {
            assert!(!library::revisitable(url), "{url}");
        }
    }
}
