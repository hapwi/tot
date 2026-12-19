//! A context menu in the Work area, bound to one Chromium document.
use super::*;
use crate::browser_engine::chromium::{
    Input,
    menus::{Menu, Target},
    prompts::popup_origin,
};
use browser_pane::{ContextMenuCommand as Command, ExtensionMenuItem, ExtensionMenuItemKind, PageContextMenu};

#[derive(Clone)]
enum Action {
    Native(Command),
    Copy(String),
    Open(String),
    Paste,
}

impl Browser {
    pub(super) fn poll_context(&mut self) -> bool {
        let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref()) else {
            return self.context_menu.take().is_some();
        };
        let next = engine.take_menu();
        let current = self
            .tab()
            .filter(|t| !t.floating && !t.loading && self.panel.is_none() && self.route_visible)
            .map(|t| t.id);
        let usable = |target: Target| current == Some(target.tab) && engine.menu_target_live(target);
        if next.is_none() && self.context_menu.as_ref().is_none_or(|m| usable(m.target)) {
            return false;
        }
        if let Some(menu) = self.context_menu.take() {
            engine.finish_menu(menu.target, None);
        }
        if let Some(menu) = next {
            if usable(menu.target) {
                self.context_menu = Some(menu);
            } else {
                engine.finish_menu(menu.target, None);
            }
        }
        true
    }

    pub(super) fn cancel_context(&mut self) {
        if let Some(menu) = self.context_menu.take()
            && let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref())
        {
            engine.finish_menu(menu.target, None);
        }
    }

    fn choose<S: 'static>(
        &mut self,
        target: Target,
        action: Action,
        get: fn(&mut S) -> &mut Browser,
        tx: &mut Tx,
    ) {
        if self.context_menu.as_ref().is_none_or(|m| m.target != target) {
            return;
        }
        if self.tab().is_none_or(|t| t.id != target.tab) || !self.user_input(self.active) {
            self.cancel_context();
            return;
        }
        self.context_menu = None;
        let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref()) else {
            return;
        };
        if !engine.menu_target_live(target) {
            return engine.finish_menu(target, None);
        }
        if let Action::Native(cmd) = action {
            return engine.finish_menu(target, Some(cmd));
        }
        engine.finish_menu(target, None);
        match action {
            Action::Copy(url) => tx.copy(url),
            Action::Open(url) => engine.open_child(target.tab, url, true),
            Action::Paste => tx.read_clipboard(move |s: &mut S, content, _| {
                let b = get(s);
                if b.tab().is_some_and(|t| t.id == target.tab)
                    && let Some(engine) = b.engine.as_ref()
                    && engine.chromium.as_ref().is_some_and(|e| e.menu_target_live(target))
                    && !content.text().is_empty()
                {
                    engine.chromium_input(target.tab, Input::Paste(content.text().to_owned()));
                }
            }),
            Action::Native(_) => unreachable!(),
        }
    }
}

type Item = (String, String, Action);

fn extension_items(rows: &mut Vec<Item>, id: &str, prefix: &str, items: &[ExtensionMenuItem]) {
    for item in items
        .iter()
        .filter(|i| i.enabled && i.kind != ExtensionMenuItemKind::Separator)
    {
        if rows.len() >= 32 {
            return;
        }
        let label = format!("{prefix} › {}", item.title);
        if item.children.is_empty() {
            rows.push((
                format!("extension-{}", rows.len()),
                label,
                Action::Native(Command::ExtensionItem {
                    ext_id: id.into(),
                    item_id: item.id.clone(),
                }),
            ));
        } else {
            extension_items(rows, id, &label, &item.children);
        }
    }
}

fn entries(page: &PageContextMenu, tab: &Tab) -> Vec<Item> {
    let mut rows = vec![];
    let mut add = |key: &str, label: &str, action| rows.push((key.into(), label.into(), action));
    if let Some(url) = page.link_url.as_ref().filter(|url| popup_origin(url).is_some()) {
        add("open-link", "Open link in new tab", Action::Open(url.clone()));
        add("copy-link", "Copy link address", Action::Copy(url.clone()));
    }
    if page.is_image {
        if page.has_image_contents {
            add("copy-image", "Copy image", Action::Native(Command::CopyImage));
        }
        if let Some(url) = page.src_url.as_ref().filter(|url| popup_origin(url).is_some()) {
            add("image-link", "Copy image address", Action::Copy(url.clone()));
            add(
                "save-image",
                "Save image as…",
                Action::Native(Command::SaveImage { url: url.clone() }),
            );
        }
    }
    for (i, word) in page.suggestions.iter().take(4).enumerate() {
        add(
            &format!("spelling-{i}"),
            word,
            Action::Native(Command::ReplaceMisspelling { word: word.clone() }),
        );
    }
    if page.can_cut {
        add("cut", "Cut", Action::Native(Command::CutToHost));
    }
    if page.can_copy {
        add("copy", "Copy", Action::Native(Command::CopyToHost));
    }
    if page.can_paste {
        add("paste", "Paste", Action::Paste);
    }
    if !page.is_editable && page.selection_text.is_empty() && page.link_url.is_none() && !page.is_image {
        if tab.back {
            add("back", "Back", Action::Native(Command::Back));
        }
        if tab.forward {
            add("forward", "Forward", Action::Native(Command::Forward));
        }
        add("reload", "Reload", Action::Native(Command::Reload));
    }
    if page.can_select_all {
        add("select-all", "Select all", Action::Native(Command::SelectAll));
    }
    if tab.shareable() {
        for group in &page.extensions {
            extension_items(&mut rows, &group.ext_id, &group.title, &group.items);
        }
    }
    rows
}

pub(super) fn menu<S: 'static>(b: &Browser, get: fn(&mut S) -> &mut Browser, c: &ThemeColors) -> Option<El> {
    let Menu { target, items } = b.context_menu.as_ref()?;
    let target = *target;
    let tab = b.tab().filter(|t| t.id == target.tab && !t.bot_controlled())?;
    let [left, top, w, h] = b.panel_rect?;
    let [px, py, pw, ph] = b.drawn.get();
    let (vw, vh) = tab.viewport.dimensions().unwrap_or((pw, ph));
    let rows = entries(items, tab);
    let width = 228f32.min((w - 8.).max(0.));
    let full_height = (rows.len().max(1) * 30 + 10) as f32;
    let height = full_height.min((h - 8.).max(0.));
    let x = (px - left + items.x as f32 * pw / vw.max(1.)).clamp(4., (w - width - 4.).max(4.));
    let y = (py - top + items.y as f32 * ph / vh.max(1.)).clamp(4., (h - height - 4.).max(4.));
    let empty = rows.is_empty();
    let mut list = col().w_full().children(rows.into_iter().map(|(key, label, action)| {
        row()
            .key(format!("browser-context-{key}"))
            .w_full()
            .h(30.)
            .items_center()
            .radius(6.)
            .px(9.)
            .label(&label)
            .role("menuitem")
            .focusable(true)
            .focus_fill(c.hover)
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .child(text(label).font(FIELD).color(c.text).truncate().grow(1.).min_w(0.))
            .on_press_tx(move |s: &mut S, tx| get(s).choose(target, action.clone(), get, tx))
    }));
    if empty {
        list = list.child(text("No actions available").font(FIELD).color(c.muted).padding(6.));
    }
    if full_height > height {
        list = list.grow(1.).min_h(0.).scroll(ScrollSpec::default());
    }
    let panel = col()
        .key("browser-context-menu")
        .w(width)
        .h(height)
        .padding(5.)
        .instant_changes()
        .child(list);
    Some(
        crate::desktop_surfaces::ui::card_box(panel, c, 10.)
            .fill(c.card.alpha(1.))
            .pin(Some(x), Some(y), None, None)
            .raise()
            .role("menu")
            .label("Page actions")
            .focus_return("browser-viewport")
            .modal_tx(true, move |s: &mut S, tx| {
                get(s).cancel_context();
                tx.instant();
            }),
    )
}
