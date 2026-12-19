use super::{Colors, glyph, icons};
use rune::{Cursor, El, col, el, icon, row};

pub(super) fn shell(key: &'static str, mini: bool, c: &Colors) -> El {
    col().key(key).min_h(if mini { 44. } else { 52. })
        .py(if mini { 3. } else { 5. }).gap(3.)
        .radius(24.).continuous_corners().fill(c.composer).border(1., c.edge)
}

pub(super) fn input_row(key: &'static str, attach: Option<El>) -> El {
    row().key(key)
        .transition_motion(rune::Curve::tween(0.12, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
        .w_full().items_center().gap(8.)
        .pl(if attach.is_some() { 6. } else { 16. }).pr(4.)
        .children(attach.map(El::self_end))
}

pub(super) fn editor(key: &'static str, field: El, mini: bool, narrow: bool) -> El {
    el().grow(1.).min_w(0.).child(
        rune::auto_grow(field, 1, if mini { 3 } else if narrow { 4 } else { 7 })
            .key(key).w_full().min_w(0.),
    )
}

pub(super) fn attach(key: &'static str, name: &'static str, c: &Colors) -> El {
    el().size(36., 44.).key(key).center().radius(18.).hover_group()
        .focus_ring(1., 0., c.focus).cursor(Cursor::Pointer)
        .role("button").label(name).help(name).focusable(true)
        .child(icon(&crate::hugeicons::PAPERCLIP, 16.).color(c.secondary).group_color(c.text))
}

pub(super) fn send(key: &'static str, face_key: &'static str, name: &'static str, ready: bool, pending: bool, c: &Colors) -> El {
    let face = el().key(face_key).size(30., 30.).center().radius(15.)
        .fill(if ready { c.action } else { c.pill });
    let face = if ready { face.gradient(c.action_top, c.action) } else { face };
    let icon = if !ready && pending {
        glyph(&icons::SENDING, 14., c.muted)
    } else {
        glyph(&icons::ARROW_UP, 14., if ready { c.on_action } else { c.muted })
    };
    el().size(44., 44.).key(key).center().role("button").label(name)
        .focusable(true).disabled(!ready).press_on_return().child(face.child(icon))
}
