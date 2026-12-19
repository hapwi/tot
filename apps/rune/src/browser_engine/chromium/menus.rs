//! Chromium holds a context menu callback until the local UI answers or cancels it.
use super::*;
use browser_pane::{ContextMenuCommand, PageContextMenu};

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Target {
    pub tab: TabId,
    native: u64,
    document: u64,
    menu: u64,
}

pub(crate) struct Menu {
    pub target: Target,
    pub items: PageContextMenu,
}

impl Engine {
    pub(crate) fn take_menu(&self) -> Option<Menu> {
        let mut s = self.state.borrow_mut();
        if !s.host.has_context_menus() {
            return None;
        }
        let mut pending = s.host.drain_context_menus().collect::<Vec<_>>();
        let (native, items) = pending.pop()?;
        for (tab, old) in pending {
            s.host.run_context_menu_action(tab, old.id, None);
        }
        if let Some(tab) = self.shown.get()
            && !super::super::bot_input(tab)
            && s.tabs.get(&tab).is_some_and(|t| t.native == native)
            && let Some(page) = s.host.tab(native)
            && !page.prompts.agent_driven
            && !page.prompts.has_blocking_modal()
            && s.host.extension_popup().is_none()
        {
            let target = Target {
                tab,
                native,
                document: page.prompts.document,
                menu: items.id,
            };
            return Some(Menu { target, items });
        }
        s.host.run_context_menu_action(native, items.id, None);
        None
    }

    pub(crate) fn menu_target_live(&self, target: Target) -> bool {
        let s = self.state.borrow();
        self.shown.get() == Some(target.tab)
            && !super::super::bot_input(target.tab)
            && s.tabs.get(&target.tab).is_some_and(|t| t.native == target.native)
            && s.host.extension_popup().is_none()
            && s.host.tab(target.native).is_some_and(|p| {
                p.prompts.document == target.document && !p.prompts.agent_driven && !p.prompts.has_blocking_modal()
            })
    }

    pub(crate) fn finish_menu(&self, target: Target, action: Option<ContextMenuCommand>) {
        let action = action.filter(|_| self.menu_target_live(target));
        self.state
            .borrow_mut()
            .host
            .run_context_menu_action(target.native, target.menu, action);
    }
}
