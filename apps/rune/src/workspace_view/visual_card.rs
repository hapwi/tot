use super::{Colors, chat_media::{self, Thumbnail}};
use crate::{State, transcript::{Attachment, HtmlVisual}};
use rune::{Cursor, El, TextStyle, col, el, row, text};

pub(super) fn visual_card(s: &State, key: &str, file: &Attachment, visual: &HtmlVisual, width: f32, c: &Colors) -> El {
    let width = width.min(728.);
    let size = file.image_dimensions.filter(|d| d.width > 0 && d.height > 0);
    let preview = size.map_or(visual.height_at(width), |d| width * d.height as f32 / d.width as f32);
    let frame = s.browser.visual_frame(&file.id, format!("{key}/live"), (width, visual.height_at(width)), c.dark);
    let active = frame.is_some();
    let content = frame.unwrap_or_else(|| {
        let (id, title) = (file.id.clone(), visual.title.clone());
        let view = el().key(format!("{key}/preview")).size(width, preview.clamp(68., 1000.))
            .clip_rounded(9.).center().fill(c.pill).cursor(Cursor::Pointer)
            .role("button").label(format!("Open interactive visual, {title}"))
            .focusable(true).focus_border(c.accent).press_on_return()
            .on_press(move |s: &mut State| chat_media::activate_visual(s, id.clone(), title.clone(), true));
        match s.media.thumbnail(file) {
            Thumbnail::Ready(image) => view.pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
            Thumbnail::Failed(_) => view.child(text("Open visual").color(c.accent)),
            _ => view.child(text("Loading visual…").color(c.secondary).role("status")),
        }
    });
    let action = |id: &str, label: &str| {
        el().key(format!("{key}/{id}")).role("button").label(label).cursor(Cursor::Pointer)
            .focusable(true).press_on_return().focus_border(c.accent).hover_fill(c.well_hover)
            .h(30.).px(9.).center().radius(7.).child(text(label).font(TextStyle::new(12., 500.)).color(c.accent))
    };
    let (id, title) = (file.id.clone(), visual.title.clone());
    let mut controls = row().gap(4.).items_center();
    if active {
        controls = controls.child(action("stop", "Show preview").on_press(|s: &mut State| s.browser.close_visual()));
    } else if crate::browser_engine::chromium_requested() && !s.embedded {
        controls = controls.child(action("play", "Interact").on_press(move |s: &mut State| {
            chat_media::activate_visual(s, id.clone(), title.clone(), true);
        }));
    }
    let (id, title) = (file.id.clone(), visual.title.clone());
    controls = controls.child(action("expand", "Expand").on_press(move |s: &mut State| {
        chat_media::activate_visual(s, id.clone(), title.clone(), false);
    }));
    col().w(width).gap(4.).key(key.to_owned()).role("group").label(visual.title.clone())
        .child(content).child(controls)
}

#[cfg(test)]
mod tests {
    use crate::transcript::Attachment;
    #[test]
    fn inline_visual_fits_the_transcript_and_binds_its_preview() {
        let mut file: Attachment = serde_json::from_str(r#"{"id":"p","mimeType":"image/png","type":"image",
            "htmlRender":{"attachmentId":"p","title":"Chart","height":380,"heights":[[728,344],[390,650],[520,460]]}}"#).unwrap();
        let visual = file.visual().unwrap();
        assert_eq!(visual.height_at(375.), 650.);
        assert_eq!(visual.height_at(650.), 344.);
        file.id = "unrelated".into();
        assert!(file.visual().is_none());
    }
}
