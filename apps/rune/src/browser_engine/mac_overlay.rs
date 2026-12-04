//! WKWebView stays full-size beneath Rune overlays. A layer mask clips the covered
//! pixels and a pair of transparent AppKit siblings sends hit tests back to Rune.
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::{Retained, Weak}};
use objc2_app_kit::{NSView, NSWindowOrderingMode};
use objc2_core_graphics::CGMutablePath;
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_quartz_core::{CAShapeLayer, CATransaction, kCAFillRuleEvenOdd};
use std::ptr;
use wry::WebViewExtMacOS;
use super::{CUT_RADII, ViewportCuts};

struct Cut { owner: Weak<NSView>, radius: f64 }

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Cut]
    struct RuneBrowserCut;

    impl RuneBrowserCut {
        #[unsafe(method_id(hitTest:))]
        fn owner_hit(&self, point: NSPoint) -> Option<Retained<NSView>> {
            self.hit_owner(point)
        }
    }
);
impl RuneBrowserCut {
    fn hit_owner(&self, point: NSPoint) -> Option<Retained<NSView>> {
        let owner = self.ivars().owner.load()?;
        let rect = self.bounds();
        let local = self.convertPoint_fromView(point, Some(&owner));
        let (x, y) = (local.x - rect.origin.x, local.y - rect.origin.y);
        let (w, h) = (rect.size.width, rect.size.height);
        if x < 0. || x >= w || y < 0. || y >= h { return None; }
        let r = self.ivars().radius.min(w / 2.).min(h / 2.);
        let dx = (r - x).max(x - (w - r)).max(0.);
        let dy = (r - y).max(y - (h - r)).max(0.);
        (dx * dx + dy * dy <= r * r).then_some(owner)
    }
}

#[derive(Default)]
pub(super) struct Overlay { input: Vec<Retained<RuneBrowserCut>> }
impl Drop for Overlay { fn drop(&mut self) { self.clear(); } }
impl Overlay {
    pub fn clear(&mut self) {
        for cut in self.input.drain(..) { cut.removeFromSuperview(); }
    }

    pub fn update(&mut self, view: &wry::WebView, pixels: [i32; 4], cuts: ViewportCuts) {
        self.clear();
        let web = view.webview();
        let Some(layer) = web.layer() else { return };
        if cuts.iter().all(Option::is_none) || pixels[2] <= 0 || pixels[3] <= 0 {
            unsafe { layer.setMask(None); }
            return;
        }
        let Some(owner) = (unsafe { web.superview() }) else { return };
        let Some(mtm) = MainThreadMarker::new() else { return };
        let frame = web.bounds();
        let sx = frame.size.width / f64::from(pixels[2]);
        let sy = frame.size.height / f64::from(pixels[3]);
        // WK mask content follows the view’s local orientation. The backing layer’s
        // geometryFlipped describes its orientation relative to its parent and changes
        // when a flipped Rune view hosts WKWebView.
        let flipped = web.isFlipped();
        let scaled = |[x, y, w, h]: [i32; 4]| {
            let y = if flipped { y } else { pixels[3] - y - h };
            NSRect::new(NSPoint::new(frame.origin.x + f64::from(x) * sx, frame.origin.y + f64::from(y) * sy), NSSize::new(f64::from(w) * sx, f64::from(h) * sy))
        };
        let path = CGMutablePath::new();
        // Keep the WK layer's ordinary continuous rounding. Subtract the union of the Rune
        // overlays from a full rectangular mask, even when the two rounded holes overlap.
        unsafe { CGMutablePath::add_rect(Some(&path), ptr::null(), layer.bounds()); }
        let radii = CUT_RADII.map(|r| (f64::from(r) / sx).round() as i32);
        for band in union_bands(pixels[3], cuts, radii) {
            let rect = scaled(band);
            unsafe { CGMutablePath::add_rect(Some(&path), ptr::null(), rect); }
        }
        let shape = CAShapeLayer::new();
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        shape.setFrame(layer.bounds());
        shape.setPath(Some(&path));
        shape.setFillRule(unsafe { kCAFillRuleEvenOdd });
        unsafe { layer.setMask(Some(&shape)); }
        CATransaction::commit();
        for (cut, radius) in cuts.into_iter().zip(CUT_RADII.map(f64::from)) {
            let Some(cut) = cut else { continue };
            let rect = owner.convertRect_fromView(scaled(cut), Some(&web));
            let allocated = RuneBrowserCut::alloc(mtm).set_ivars(Cut { owner: Weak::from_retained(&owner), radius });
            // Construct a transparent sibling; only the hit-test override prevents WK content
            // from taking Rune's mouse/scroll input in the part that's not visible.
            let cut: Retained<RuneBrowserCut> = unsafe { msg_send![super(allocated), initWithFrame: rect] };
            owner.addSubview_positioned_relativeTo(&cut, NSWindowOrderingMode::Above, Some(&web));
            self.input.push(cut);
        }
    }
}

/// Make non-overlapping horizontal rectangles; overlapping holes must never expose WK pixels.
fn union_bands(height: i32, cuts: ViewportCuts, radii: [i32; CUT_RADII.len()]) -> Vec<[i32; 4]> {
    let row = |y: i32| {
        let mut spans: Vec<(i32, i32)> = cuts.into_iter().zip(radii).filter_map(|(cut, radius)| {
            let [x, top, w, h] = cut?;
            if y < top || y >= top + h { return None; }
            let r = f64::from(radius.min(w / 2).min(h / 2));
            let distance = f64::from((y - top).min(top + h - 1 - y)) + 0.5;
            let inset = if distance < r { (r - (r * r - (r - distance).powi(2)).sqrt()).round() as i32 } else { 0 };
            Some((x + inset, x + w - inset))
        }).collect();
        spans.sort_unstable();
        let mut merged: Vec<(i32, i32)> = Vec::with_capacity(spans.len());
        for (left, right) in spans {
            if let Some(last) = merged.last_mut() && left <= last.1 {
                last.1 = last.1.max(right);
            } else {
                merged.push((left, right));
            }
        }
        merged
    };
    let mut out = Vec::new();
    let mut last = Vec::new();
    let mut from = 0;
    for y in 0..=height {
        let now = if y == height { vec![] } else { row(y) };
        if now != last {
            out.extend(last.into_iter().map(|(left, right)| [left, from, right - left, y - from]));
            last = now;
            from = y;
        }
    }
    out
}
