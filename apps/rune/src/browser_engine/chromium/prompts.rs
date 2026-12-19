//! Native requests stay on the local side of the managed browser boundary.
use super::*;
use browser_pane::{PageDialog, PermissionDecision, PermissionPrompt};

#[derive(Clone, PartialEq)]
pub(crate) enum Request {
    Dialog(PageDialog),
    Permission(PermissionPrompt),
}

#[derive(Clone, PartialEq)]
pub(crate) struct Prompt {
    pub tab: TabId,
    pub request: Request,
    pub armed: bool,
}

impl Engine {
    pub(crate) fn prompt(&self, tab: TabId) -> Option<Prompt> {
        let state = self.state.borrow();
        let prompts = &state.host.tab(state.tabs.get(&tab)?.native)?.prompts;
        let (request, armed) = if let Some(dialog) = prompts.dialog.open() {
            (Request::Dialog(dialog.clone()), prompts.dialog.armed())
        } else {
            (Request::Permission(prompts.permission.active()?.request.clone()), prompts.permission.armed())
        };
        Some(Prompt { tab, request, armed })
    }

    pub(crate) fn answer_prompt(&self, prompt: &Prompt, accept: bool, text: String) -> bool {
        let tab = prompt.tab;
        if !prompt.armed || self.shown.get() != Some(tab) || super::super::bot_input(tab)
            || self.prompt(tab).as_ref() != Some(prompt)
        {
            return false;
        }
        let mut state = self.state.borrow_mut();
        let native = state.tabs[&tab].native;
        match &prompt.request {
            Request::Dialog(d) => state.host.answer_dialog(native, d.id, accept, text, false),
            Request::Permission(p) => {
                let decision = if accept { PermissionDecision::AllowOnce } else { PermissionDecision::BlockOnce };
                state.host.answer_permission(native, p.id, decision)
            }
        }
    }
}
