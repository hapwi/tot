use super::*;
use crate::desktop_surfaces::ui::{primary_button, secondary_button};
use rune::{FileDialogOptions, Latest, TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{io::Read, path::PathBuf};

#[derive(Deserialize)]
pub(crate) struct Snapshot {
    revision: u64,
    instructions: String,
    documents: Vec<Document>,
}

#[derive(Deserialize)]
struct Document {
    id: String,
    name: String,
    text: String,
}

#[derive(Default)]
pub(crate) struct Panel {
    pub(super) project: Option<String>,
    data: Option<Snapshot>,
    instructions: TextEdit,
    preview: Option<String>,
    remove: Option<String>,
    error: Option<String>,
    job: Latest<Result<(bool, Snapshot), String>>,
}

impl Panel {
    pub(crate) fn close(&mut self) {
        *self = Self::default();
    }

    pub(crate) fn is_open(&self) -> bool { self.project.is_some() }

    pub(crate) fn poll(&mut self) -> bool {
        let Some(result) = self.job.take() else { return false };
        match result {
            Ok((reset_instructions, data)) => {
                if reset_instructions { self.instructions = TextEdit::new(&data.instructions); }
                self.remove = None;
                self.data = Some(data);
                self.error = None;
            }
            Err(error) => self.error = Some(error),
        }
        true
    }
}

fn request(s: &mut State, change: Option<Value>, reset_instructions: bool) {
    let panel = &mut s.project_context;
    let Some(project) = panel.project.clone() else { return };
    if panel.job.is_pending() { return; }
    let client = s.surfaces.client.clone();
    if let Some(wake) = &s.wake { panel.job.set_waker(wake.clone()); }
    panel.error = None;
    panel.job.request((), move |_| client.project_context(&project, change)
        .map(|data| (reset_instructions, data)));
}

fn attach(s: &mut State, project: String, revision: u64, path: PathBuf) {
    let panel = &mut s.project_context;
    if panel.project.as_ref() != Some(&project) || panel.job.is_pending() ||
        panel.data.as_ref().is_none_or(|data| data.revision != revision) { return; }
    let client = s.surfaces.client.clone();
    panel.error = None;
    panel.job.request((), move |_| {
        let name = path.file_name().and_then(|part| part.to_str()).ok_or("The file has no readable name.")?;
        let mut data = Vec::new();
        std::fs::File::open(&path).and_then(|file| file.take(24_577).read_to_end(&mut data))
            .map_err(|_| "The selected document could not be read.")?;
        if data.len() > 24_576 { return Err("Choose a text document under 24 KiB.".into()); }
        let text = String::from_utf8(data).map_err(|_| "Choose a UTF-8 text document.")?;
        client.project_context(&project, Some(json!({"revision": revision, "kind": "add", "name": name, "text": text})))
            .map(|data| (false, data))
    });
}

pub(super) fn button(s: &State, project: &Channel, c: &Colors) -> Option<El> {
    if !s.surfaces.client.scopes().can_manage_limits { return None; }
    let id = project.project_id.clone()?;
    let selected = s.project_context.project.as_ref() == Some(&id);
    Some(row().key("project-context-open").h(if s.embedded { 44. } else { 28. }).px(8.)
        .items_center().radius(8.).fill(if selected { c.active } else { c.well })
        .hover_fill(c.well_hover).role("button").label("Project context")
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .child(label("Context", NAV, c.text).max_lines(1))
        .on_press_tx(move |s: &mut State, tx: &mut Tx| {
            s.project_context.close();
            if !selected {
                s.show_team = false;
                s.project_context.project = Some(id.clone());
                request(s, None, true);
                tx.focus_when_shown("project-context-close", tx.by_keys());
            }
            tx.instant();
        }))
}

pub(super) fn view(s: &State, c: &Colors, docked: bool) -> El {
    let panel = &s.project_context;
    let busy = panel.job.is_pending();
    let header = panel_header(c)
        .pl(if docked { SIDEBAR_DOCK_CLEARANCE } else { 16. })
        .child(label("Project context", TITLE, c.text).grow(1.).min_w(0.).max_lines(1))
        .child(secondary_button("project-context-close".into(), "Done", false, false, c, |_: &mut State| {})
            .press_on_return().on_press_tx(|s: &mut State, tx: &mut Tx| {
            s.project_context.close();
            tx.instant();
            tx.focus_when_shown("project-context-open", tx.by_keys());
        }));
    let mut body = col().w_full().grow(1.).min_h(0.).padding(14.).gap(10.)
        .scroll(ScrollSpec::default())
        .child(label("Shared with Tot and workers in this project.", META, c.secondary).wrap());
    if let Some(error) = &panel.error {
        body = body.child(label(error, META, c.error).wrap().role("alert"))
            .child(secondary_button("project-context-reload".into(), "Reload", false, busy, c,
                |s: &mut State| request(s, None, true)));
    }
    if let Some(data) = &panel.data {
        let revision = data.revision;
        let id = panel.project.clone().unwrap_or_default();
        body = body
            .child(label("Instructions", SECTION, c.text))
            .child(well(col(), c, 8.).w_full().padding(8.).child(rune::auto_grow(
                text_input(&panel.instructions, BODY).w_full().wrap_anywhere()
                    .key("project-context-instructions").label("Project instructions").color(c.text)
                    .placeholder("What should Tot know about this project?", c.muted)
                    .max_len(8192).disabled(busy)
                    .on_edit(|s: &mut State| &mut s.project_context.instructions)
                    .on_submit(|s: &mut State, _| { s.project_context.instructions.insert("\n"); }),
                3, 8,
            )))
            .child(row().w_full().justify_end().child(primary_button(
                "project-context-save", "Save instructions",
                busy || panel.instructions.text.trim() == data.instructions, c, move |s: &mut State| {
                    let text = s.project_context.instructions.text.clone();
                    request(s, Some(json!({"revision":revision,"kind":"instructions","text":text})), true);
                })))
            .child(row().w_full().items_center().gap(6.)
                .child(label("Documents", SECTION, c.text).grow(1.))
                .child(secondary_button("project-context-upload".into(), "Upload", false, busy, c, |_: &mut State| {})
                    .on_press_tx(move |s: &mut State, tx| {
                        if s.project_context.job.is_pending() { return; }
                        let project = id.clone();
                        let options = FileDialogOptions { title: "Add a project document".into(), ..Default::default() }
                            .filter("Text documents", &["txt", "md", "csv", "json", "log"]);
                        tx.open_file(options, move |s: &mut State, result, _| match result {
                            Ok(Some(path)) => attach(s, project, revision, path),
                            Ok(None) => {},
                            Err(error) => s.project_context.error = Some(error.to_string()),
                        });
                    })));
        if data.documents.is_empty() {
            body = body.child(label("Add a brief, notes, or a reference file. Text documents only.", META, c.muted).wrap());
        }
        for doc in &data.documents {
            let open = panel.preview.as_ref() == Some(&doc.id);
            let preview_id = doc.id.clone();
            let remove_id = doc.id.clone();
            let confirm = panel.remove.as_ref() == Some(&doc.id);
            let mut card = well(col(), c, 8.).w_full().padding(6.).gap(5.)
                .child(row().w_full().items_center().gap(5.)
                    .child(row().key(format!("project-doc/{}", doc.id)).grow(1.).min_w(0.).min_h(29.).items_center()
                        .role("button").label(format!("{} {}", if open { "Hide" } else { "Read" }, doc.name))
                        .focusable(true).press_on_return().cursor(Cursor::Pointer)
                        .on_press(move |s: &mut State| { s.project_context.preview = if open { None } else { Some(preview_id.clone()) }; })
                        .child(label(&doc.name, NAV, c.text).max_lines(2).wrap()))
                    .child(secondary_button(format!("project-doc-remove/{}", doc.id),
                        if confirm { "Confirm" } else { "Remove" }, false, busy, c, move |s: &mut State| {
                            if confirm {
                                request(s, Some(json!({"revision":revision,"kind":"remove","id":remove_id})), false);
                            } else { s.project_context.remove = Some(remove_id.clone()); }
                        })));
            if open { card = card.child(label(&doc.text, META, c.secondary).w_full().wrap().padding(5.)); }
            body = body.child(card);
        }
    } else if busy {
        body = body.child(label("Loading project context…", META, c.muted).role("status"));
    }
    col().key("project-context").w_full().h_full().min_h(0.).clip_rounded(PANEL_RADIUS)
        .child(header).child(body)
}
