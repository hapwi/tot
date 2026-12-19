use super::*;
use crate::desktop_surfaces::{MemoryEntry, MemoryViewTab};
use crate::desktop_surfaces::ui::neutral_focus;
use crate::hugeicons::{BOOK_OPEN, CANCEL, FILE, PEN_LINE, PLUS};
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
    editing: bool,
    preview: Option<String>,
    remove: Option<String>,
    error: Option<String>,
    job: Latest<Result<(bool, Snapshot), String>>,
    /// What Tot and the project's bot remember about this project.
    memory: Option<Result<Vec<MemoryEntry>, String>>,
    forget: Option<String>,
    memory_job: Latest<Result<Vec<MemoryEntry>, String>>,
}

impl Panel {
    pub(crate) fn close(&mut self) {
        *self = Self::default();
    }

    pub(crate) fn is_open(&self) -> bool { self.project.is_some() }

    pub(crate) fn poll(&mut self) -> bool {
        let memory = self.memory_job.take().map(|result| {
            self.forget = None;
            self.memory = Some(result);
        }).is_some();
        let Some(result) = self.job.take() else { return memory };
        match result {
            Ok((reset_instructions, data)) => {
                if reset_instructions {
                    self.instructions = TextEdit::new(&data.instructions);
                    self.editing = false;
                }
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

/// Reads the project's memory, after forgetting `forget` when given.
fn request_memory(s: &mut State, forget: Option<MemoryEntry>) {
    let panel = &mut s.project_context;
    let Some(project) = panel.project.clone() else { return };
    let client = s.surfaces.client.clone();
    if let Some(wake) = &s.wake { panel.memory_job.set_waker(wake.clone()); }
    panel.memory_job.request((), move |_| {
        if let Some(entry) = forget { client.mutate_memory(&entry, "forget", None)?; }
        client.fetch_memory(MemoryViewTab::Current, &project, "", 0).map(|page| page.entries)
    });
}

fn open(s: &mut State, project: String) {
    s.project_context.close();
    s.project_context.project = Some(project);
    request(s, None, true);
    request_memory(s, None);
}

/// Opens the panel for `project` and reads it, for gallery captures.
#[cfg(test)]
pub(crate) fn open_for_test(s: &mut State, project: String) {
    open(s, project);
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

fn icon_action(key: &str, name: &str, icon: &'static rune::Icon, size: f32, c: &Colors) -> El {
    el().key(key).size(size, size).center().radius(7.).continuous_corners()
        .hover_fill(c.hover).role("button").label(name).help(name)
        .focusable(true).press_on_return().cursor(Cursor::Pointer)
        .child(glyph(icon, 16., c.secondary).a11y_hidden())
}

fn text_action(
    key: &str, name: &str, tone: Color, hit: f32, disabled: bool, c: &Colors,
    on_press: impl Fn(&mut State) + 'static,
) -> El {
    let text = label(name, META, if disabled { c.muted } else { tone });
    let button = row().key(key).h(hit).px(7.).items_center()
        .radius(5.).role("button").label(name).focusable(true).press_on_return()
        .disabled(disabled).child(text).on_press(on_press);
    if disabled { button } else { neutral_focus(button, c).hover_fill(c.hover).cursor(Cursor::Pointer) }
}

/// Opens the project's knowledge: the instructions and documents its bot and workers read.
pub(super) fn button(s: &State, project: &Channel, c: &Colors) -> Option<El> {
    if !s.surfaces.client.scopes().can_manage_limits { return None; }
    let id = project.project_id.clone()?;
    let selected = s.project_context.project.as_ref() == Some(&id);
    let name = if selected { "Hide project knowledge" } else { "Project knowledge" };
    let compact = s.embedded;
    let button = row().key("project-context-open").h(if compact { 44. } else { 28. })
        .px(if compact { 12. } else { 8. }).gap(6.).items_center().radius(8.).continuous_corners()
        .hover_fill(c.hover).role("button").label(name)
        .help("Project knowledge · instructions and documents this project's bot and workers read")
        .focusable(true).press_on_return().cursor(Cursor::Pointer).no_window_drag()
        .child(glyph(&BOOK_OPEN, 16., c.secondary).a11y_hidden());
    let button = if selected { selected_fill(button, c) } else { button };
    Some(button.on_press_tx(move |s: &mut State, tx: &mut Tx| {
        s.project_context.close();
        if !selected {
            s.show_team = false;
            open(s, id.clone());
            tx.focus_when_shown("project-context-close", tx.by_keys());
        }
        tx.instant();
    }))
}

/// An empty section: what it is for and the one action that fills it.
fn empty_section(text: &str, action: El, c: &Colors) -> El {
    well(col(), c, 10.).w_full().padding(12.).gap(10.)
        .child(label(text, NAV_ITEM, c.secondary).w_full().wrap())
        .child(row().child(action))
}

fn fill_action(key: &str, name: &str, icon: &'static rune::Icon, hit: f32, busy: bool, c: &Colors) -> El {
    let button = row().key(key).h(hit.min(32.)).px(10.).gap(6.).items_center().radius(7.).continuous_corners()
        .fill(c.card).border(1., c.edge_soft).role("button").label(name).focusable(true).press_on_return()
        .disabled(busy)
        .child(glyph(icon, 13., c.secondary).a11y_hidden())
        .child(label(name, SECTION, c.text));
    if busy { button } else { neutral_focus(button, c).hover_fill(c.hover).cursor(Cursor::Pointer) }
}

fn open_file(s: &mut State, tx: &mut Tx, project: String, revision: u64) {
    if s.project_context.job.is_pending() { return; }
    let options = FileDialogOptions { title: "Add a project document".into(), ..Default::default() }
        .filter("Text documents", &["txt", "md", "csv", "json", "log"]);
    tx.open_file(options, move |s: &mut State, result, _| match result {
        Ok(Some(path)) => attach(s, project, revision, path),
        Ok(None) => {},
        Err(error) => s.project_context.error = Some(error.to_string()),
    });
}

fn document_view(doc: &Document, revision: u64, panel: &Panel, hit: f32, c: &Colors) -> El {
    let busy = panel.job.is_pending();
    let confirm = panel.remove.as_ref() == Some(&doc.id);
    let id = doc.id.clone();
    let doc_key = format!("project-doc/{}", id);
    col().w_full().gap(12.)
        .child(row().key("project-doc-back").h(30.).items_center().gap(5.).px(6.)
            .radius(7.).hover_fill(c.hover)
            .role("button").label("Back to documents").focusable(true).press_on_return()
            .cursor(Cursor::Pointer)
            .child(glyph(&icons::CHEVRON_LEFT, 14., c.secondary))
            .child(label("Documents", NAV, c.secondary))
            .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                s.project_context.preview = None;
                s.project_context.remove = None;
                tx.focus_when_shown(&doc_key, tx.by_keys());
            }))
        .child(row().w_full().items_center().gap(8.)
            .child(glyph(&FILE, 16., c.secondary))
            .child(label(&doc.name, TITLE, c.text).min_w(0.).wrap_anywhere()))
        .child(well(col(), c, 8.).w_full().padding(10.)
            .child(label(&doc.text, NAV_ITEM, c.prose).w_full().wrap_anywhere().selectable(true)))
        .child(row().w_full().justify_end().gap(6.)
            .children(confirm.then(|| text_action("project-doc-cancel", "Cancel", c.secondary, hit, busy, c,
                |s| s.project_context.remove = None)))
            .child(text_action("project-doc-remove",
                if confirm { "Remove document" } else { "Remove" },
                if confirm { c.error } else { c.secondary }, hit, busy, c,
                move |s: &mut State| {
                    if confirm {
                        request(s, Some(json!({"revision":revision,"kind":"remove","id":id})), false);
                    } else {
                        s.project_context.remove = Some(id.clone());
                    }
                })))
}

fn category_name(category: Option<&str>) -> &'static str {
    match category {
        Some("decision") => "Decision",
        Some("commitment") => "Commitment",
        Some("preference") => "Preference",
        Some("profile") => "About you",
        _ => "Note",
    }
}

/// What Tot and the project's bot remember about this project, each item forgettable, like a
/// Claude project's memory. Settings › Memory holds the full history and review queue.
fn memory_section(s: &State, project: &str, hit: f32, c: &Colors) -> El {
    let panel = &s.project_context;
    let busy = panel.memory_job.is_pending();
    let entries = match &panel.memory { Some(Ok(entries)) => Some(entries), _ => None };
    let project = project.to_owned();
    let mut section = col().w_full().gap(5.)
        .child(row().w_full().min_h(hit).items_center().gap(7.)
            .child(label("Memory", LABEL, c.text))
            .children(entries.map(|e| label(&e.len().to_string(), META, c.muted)))
            .child(el().grow(1.))
            .child(text_action("project-memory-all", "Open in Settings", c.secondary, hit, false, c, move |s: &mut State| {
                s.project_context.close();
                s.surfaces.select_project_memory(project.clone());
                s.open_surface(crate::desktop_surfaces::DesktopSurface::Settings);
            })));
    match &panel.memory {
        Some(Err(error)) => section = section.child(label(error, META, c.error).wrap_anywhere().role("alert")),
        None => section = section.child(label("Loading memory…", META, c.muted).role("status")),
        Some(Ok(entries)) if entries.is_empty() => section = section.child(well(col(), c, 10.).w_full().padding(12.)
            .child(label("Nothing remembered yet", NAV_ITEM, c.muted))),
        Some(Ok(entries)) => {
            let mut list = well(col(), c, 8.).w_full().padding(3.);
            for entry in entries.iter().take(12) {
                let id = entry.stable_id();
                let confirm = panel.forget.as_ref() == Some(&id);
                let forget = entry.clone();
                let key = id.clone();
                list = list.child(row().key(format!("project-memory/{id}")).w_full().min_h(36.).px(8.).py(6.).gap(8.)
                    .items_start()
                    .child(col().grow(1.).shrink().min_w(0.).gap(2.)
                        .child(label(category_name(entry.category.as_deref()), META, c.muted))
                        .child(label(entry.current_value.as_deref().unwrap_or(&entry.value), NAV_ITEM, c.prose)
                            .w_full().wrap_anywhere().selectable(true)))
                    .child(text_action(&format!("project-memory-forget/{id}"), if confirm { "Forget it" } else { "Forget" },
                        if confirm { c.error } else { c.secondary }, hit, busy, c, move |s: &mut State| {
                            if confirm { request_memory(s, Some(forget.clone())); }
                            else { s.project_context.forget = Some(key.clone()); }
                        })));
            }
            section = section.child(list);
        }
    }
    section
}

pub(super) fn view(s: &State, c: &Colors) -> El {
    let panel = &s.project_context;
    let busy = panel.job.is_pending();
    let hit = if s.embedded || s.narrow.get() { 44. } else { 28. };
    let header = panel_header(c)
        .pl(14.).pr(10.)
        .gap(7.)
        .child(glyph(&BOOK_OPEN, 16., c.secondary))
        .child(label("Project knowledge", TITLE, c.text).grow(1.).min_w(0.).max_lines(1))
        .child(icon_action("project-context-close", "Close project knowledge", &CANCEL, hit, c)
            .on_press_tx(|s: &mut State, tx: &mut Tx| {
                s.project_context.close();
                tx.instant();
                tx.focus_when_shown("project-context-open", tx.by_keys());
            }));
    let mut content = col().w_full().max_w(460.).gap(14.);
    if let Some(error) = &panel.error {
        content = content.child(label(error, META, c.error).wrap_anywhere().role("alert"))
            .child(text_action("project-context-reload", "Reload", c.text, hit, busy, c,
                |s| request(s, None, true)));
    }
    if let Some(data) = &panel.data {
        let revision = data.revision;
        let project = panel.project.clone().unwrap_or_default();
        if let Some(doc) = data.documents.iter().find(|doc| panel.preview.as_ref() == Some(&doc.id)) {
            content = content.child(document_view(doc, revision, panel, hit, c));
        } else {
            let edit = icon_action("project-context-edit", "Edit instructions", &PEN_LINE, hit, c)
                .disabled(busy).on_press_tx(|s: &mut State, tx: &mut Tx| {
                    s.project_context.editing = true;
                    tx.focus_when_shown("project-context-instructions", true);
                });
            let heading = |text: &str| label(text, LABEL, c.text).grow(1.);
            let mut instructions = col().w_full().gap(5.)
                .child(row().w_full().min_h(hit).items_center().child(heading("Instructions"))
                    .children((!panel.editing && !data.instructions.is_empty()).then_some(edit)));
            if panel.editing {
                instructions = instructions
                    .child(well(col(), c, 8.).w_full().padding(9.).child(rune::auto_grow(
                        text_input(&panel.instructions, NAV_ITEM).w_full().wrap_anywhere()
                            .key("project-context-instructions").label("Project instructions").color(c.text)
                            .placeholder("For example: Use pnpm. Keep PRs small. Never deploy without asking me.", c.muted)
                            .max_len(8192).disabled(busy)
                            .on_edit(|s: &mut State| &mut s.project_context.instructions)
                            .on_submit(|s: &mut State, _| { s.project_context.instructions.insert("\n"); }),
                        3, 8,
                    )))
                    .child(row().w_full().justify_end().gap(6.)
                        .child(text_action("project-context-cancel", "Cancel", c.secondary, hit, busy, c,
                            |s| {
                                let panel = &mut s.project_context;
                                if let Some(data) = &panel.data { panel.instructions = TextEdit::new(&data.instructions); }
                                panel.editing = false;
                            }))
                        .child(text_action("project-context-save", "Save", c.accent, hit,
                            busy || panel.instructions.text.trim() == data.instructions, c, move |s| {
                                let text = s.project_context.instructions.text.clone();
                                request(s, Some(json!({"revision":revision,"kind":"instructions","text":text})), true);
                            })));
            } else {
                instructions = if data.instructions.is_empty() {
                    instructions.child(empty_section(
                        "No instructions yet. Add the rules you'd otherwise repeat: tools, conventions, what needs your OK.",
                        fill_action("project-context-add-instructions", "Add instructions", &PEN_LINE, hit, busy, c)
                            .on_press_tx(|s: &mut State, tx: &mut Tx| {
                                s.project_context.editing = true;
                                tx.focus_when_shown("project-context-instructions", true);
                            }),
                        c))
                } else {
                    instructions.child(well(col(), c, 10.).w_full().padding(12.)
                        .child(label(&data.instructions, NAV_ITEM, c.prose).w_full().wrap_anywhere().selectable(true)))
                };
            }
            let mut documents = col().w_full().gap(4.)
                .child(row().w_full().min_h(hit).items_center().gap(7.)
                    .child(label("Documents", LABEL, c.text))
                    .child(label(&data.documents.len().to_string(), META, c.muted))
                    .child(el().grow(1.))
                    .children((!data.documents.is_empty()).then(|| {
                        let project = project.clone();
                        icon_action("project-context-upload", "Add a text document", &PLUS, hit, c)
                            .disabled(busy)
                            .on_press_tx(move |s: &mut State, tx: &mut Tx| open_file(s, tx, project.clone(), revision))
                    })));
            if data.documents.is_empty() {
                let project = panel.project.clone().unwrap_or_default();
                documents = documents.child(empty_section(
                    "No documents yet. Add specs, briefs or notes as text files for every task to draw on.",
                    fill_action("project-context-add-document", "Add document", &PLUS, hit, busy, c)
                        .on_press_tx(move |s: &mut State, tx: &mut Tx| open_file(s, tx, project.clone(), revision)),
                    c));
            } else {
                let mut list = well(col(), c, 8.).w_full().padding(3.);
                for doc in &data.documents {
                    let id = doc.id.clone();
                    list = list.child(row().key(format!("project-doc/{}", doc.id))
                        .w_full().min_h(if hit == 44. { 44. } else { 31. })
                        .px(7.).gap(8.).items_center().radius(5.).hover_fill(c.well_hover)
                        .role("button").label(format!("Read {}", doc.name)).help(&doc.name)
                        .focusable(true).press_on_return().cursor(Cursor::Pointer)
                        .child(glyph(&FILE, 15., c.secondary))
                        .child(label(&doc.name, NAV_ITEM, c.text).grow(1.).min_w(0.).max_lines(1))
                        .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted))
                        .on_press_tx(move |s: &mut State, tx: &mut Tx| {
                            s.project_context.preview = Some(id.clone());
                            tx.focus_when_shown("project-doc-back", tx.by_keys());
                        }));
                }
                documents = documents.child(list);
            }
            content = content
                .child(instructions)
                .child(el().w_full().h(1.).fill(c.edge_soft))
                .child(documents)
                .child(el().w_full().h(1.).fill(c.edge_soft))
                .child(memory_section(s, &project, hit, c));
        }
    } else if busy {
        content = content.child(label("Loading project context…", META, c.muted).role("status"));
    }
    let body = col().key("project-context-scroll").w_full().grow(1.).min_h(0.).px(14.).py(8.).items_center()
        .scroll(ScrollSpec::default()).child(content);
    col().key("project-context").w_full().h_full().min_h(0.)
        .child(header).child(body)
}

#[test]
fn project_context_scrolling_and_new_replies_preserve_the_reader_on_escape() {
    use crate::tests::{find, press, settle, state};
    let mut s = state("http://127.0.0.1:1", false);
    s.page = Page::Project("project".into());
    s.catalog.project_bots[0].project_id = Some("p".into());
    s.transcript_windowed = Some(true);
    let reply = |i| serde_json::from_value(json!({
        "role":"assistant", "id":format!("m{i}"), "text":format!("Reply {i}\n\n{}", "Long reply. ".repeat(80))
    })).unwrap();
    s.messages = (0..40).map(reply).collect();
    let mut rt = rune::Runtime::new(s, crate::view, (850., 760.), rune::Env::new(true, 1.));
    rt.on_key = Some(crate::on_key);
    settle(&mut rt);
    for pinned in [true, false] {
        if !pinned {
            rt.update(|_, tx| tx.scroll_to_instant("transcript", 0., 635.));
            settle(&mut rt);
        }
        let before = rt.state.saved_transcript_position();
        assert_eq!(before.is_none(), pinned);
        press(&mut rt, "project-context-open");
        rt.update(|s, _| {
            s.project_context.data = Some(Snapshot {
                revision: 1, instructions: "Project instructions. ".repeat(300), documents: Vec::new(),
            });
            s.messages.push(reply(s.messages.len()));
        });
        settle(&mut rt);
        let [x,y,w,h] = find(&rt, "project-context-scroll").unwrap();
        rt.wheel(x + w / 2., y + h / 2., -6000.);
        settle(&mut rt);
        assert_eq!(rt.scroll_at_bottom("project-context-scroll"), Some(true));
        rt.key(rune::KeyEvent { key: Key::Escape, mods: Default::default() });
        settle(&mut rt);
        assert_eq!(rt.scroll_at_bottom("transcript"), Some(pinned));
        if let Some(position) = before {
            let (key, y) = position.row.unwrap();
            let (after, top) = rt.state.saved_transcript_position().unwrap().row.unwrap();
            assert_eq!(key, after);
            assert!((top - y).abs() < 2., "{top} vs {y}");
        }
    }
}
