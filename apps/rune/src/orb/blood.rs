//! Desktop orb renderers. Blood paints the liquid, Rune owns the
//! textures, layout, input and animation clock. No per-frame IPC or files.
use super::{MarbleMotion, OrbController};
use rune::{Cx, El, Pixels, SurfaceFit, el};
use std::cell::Cell;

// Matches paint.Frame in paint/film.blood.
#[derive(Clone, Copy, Default)]
#[repr(C)]
struct Frame {
    layer: u32,
    width: u32,
    height: u32,
    scale: f32,
    time: f32,
    spin: f32,
    swirl: f32,
    rise: f32,
    floor: f32,
    icon: f32,
    personas: f32,
    projects: f32,
}

unsafe extern "C" {
    fn tot_marble(frame: &Frame, palette: *const f32, palette_len: usize, rgba: *mut u8, rgba_len: usize) -> u32;
    fn tot_paint(
        frame: &Frame,
        depth: *mut f32,
        depth_len: usize,
        rgba: *mut u8,
        rgba_len: usize,
    ) -> u32;
}

pub(super) fn marble(motion: &MarbleMotion, size: u32, pixels: &mut [u8]) -> bool {
    let frame = Frame {
        width: size, height: size, spin: motion.spin as f32,
        swirl: motion.swirl as f32, rise: motion.rise as f32,
        ..Frame::default()
    };
    let palette = |mood: super::OrbMood| {
        let look = mood.look();
        [look.glass, look.mist, look.accent]
    };
    let mut colors = palette(motion.mood);
    for front in &motion.fronts {
        let p = front.progress as f32;
        let blend = p * p * (3. - 2. * p);
        for (current, next) in colors.as_flattened_mut().iter_mut().zip(palette(front.mood).as_flattened()) {
            *current += (*next - *current) * blend;
        }
    }
    let colors = colors.as_flattened();
    // SAFETY: Frame is repr(C), both slices live through the call and only pixels is writable.
    unsafe { tot_marble(&frame, colors.as_ptr(), colors.len(), pixels.as_mut_ptr(), pixels.len()) == 1 }
}

impl Frame {
    fn render(&self, depth: &mut Vec<f32>, rgba: &mut [u8]) -> u32 {
        let len = ((self.width + 2) * (self.height + 2)) as usize;
        if depth.len() < len {
            depth.resize(len, 0.);
        }
        // SAFETY: the frame has C layout. The two nonoverlapping buffers
        // are exclusively borrowed for this call and Blood retains neither.
        unsafe { tot_paint(self, depth.as_mut_ptr(), len, rgba.as_mut_ptr(), rgba.len()) }
    }
}

// The full-width seam and two narrow flight paths leave the large,
// untouched area below the labels out of the texture upload.
#[derive(Default)]
struct Strip {
    pixels: Pixels,
    scratch: Vec<u8>,
}

impl Strip {
    fn paint(&mut self, frame: Frame, depth: &mut Vec<f32>) -> bool {
        let (w, h) = (frame.width, frame.height);
        self.scratch.resize((w * h * 4) as usize, 0);
        match frame.render(depth, &mut self.scratch) {
            1 => self.scratch = self.pixels.replace(w, h, std::mem::take(&mut self.scratch)),
            2 => (), // This strip has not received the drop yet.
            _ => {
                self.clear();
                return false;
            }
        }
        true
    }

    fn clear(&self) {
        self.pixels.set(1, 1, vec![0; 4]);
    }

    fn view(&self, key: &'static str, x: f32, y: f32, frame: Frame) -> El {
        el().key(key)
            .absolute(x, y)
            .size(
                frame.width as f32 / frame.scale,
                frame.height as f32 / frame.scale,
            )
            .pixels_fit(&self.pixels, SurfaceFit::Fit)
            .inert()
            .a11y_hidden()
    }
}

#[derive(Default)]
pub(super) struct BloodOrb {
    depth: Vec<f32>,
    seam: Strip,
    overhang: Strip,
    fall: Strip,
    corner: Strip,
    since: Cell<Option<f64>>,
    layout: Cell<Option<Frame>>,
    settled: Cell<bool>,
}

impl BloodOrb {
    pub(super) fn falling(&self, clock: f64) -> bool {
        // Run at 60 Hz through the staggered releases and final splash.
        self.since.get().zip(self.layout.get()).is_some_and(|(t, frame)| {
            let flight = (2. * f64::from(frame.floor) / 1390.).sqrt();
            (3.0..8.7 + flight).contains(&(clock - t))
        })
    }

    pub(super) fn paint(&mut self, motion: &MarbleMotion, size: u32, mark: &mut [u8]) -> bool {
        let orb = Frame {
            width: size,
            height: size,
            scale: size as f32 / 22.,
            time: motion.clock as f32,
            spin: motion.spin as f32,
            swirl: motion.swirl as f32,
            rise: motion.rise as f32,
            ..Frame::default()
        };
        if let (Some(since), Some(mut frame)) = (self.since.get(), self.layout.get()) {
            frame.time = (motion.clock - since) as f32;
            if !self.settled.get() {
                let falling = self.fall.paint(frame.fall(), &mut self.depth);
                let corner = self.corner.paint(frame.corner(), &mut self.depth);
                self.settled.set(!falling && !corner);
            }
            if let Some(strip) = frame.overhang() {
                self.overhang.paint(strip, &mut self.depth);
            }
            self.seam.paint(frame.seam(self.settled.get()), &mut self.depth);
        }
        orb.render(&mut self.depth, mark) == 1
    }

    fn deactivate(&self) {
        if self.since.take().is_some() {
            self.layout.set(None);
            self.settled.set(false);
            self.seam.clear();
            self.overhang.clear();
            self.fall.clear();
            self.corner.clear();
        }
    }
}

impl Frame {
    // After the splashes dry, upload only the narrow wet edge.
    fn seam(mut self, settled: bool) -> Self {
        if settled {
            self.height = (22. * self.scale).ceil() as u32;
        }
        self
    }

    fn overhang(self) -> Option<Self> {
        // Leave the orb, label and trailing controls clear on narrow rails.
        (self.width as f32 >= 208. * self.scale).then(|| Self {
            layer: 4,
            width: (80. * self.scale).round() as u32,
            height: (16. * self.scale).ceil() as u32,
            ..self
        })
    }

    fn fall(self) -> Self {
        Self {
            layer: 2,
            width: (96. * self.scale) as u32,
            height: ((self.floor + 1.) * self.scale).ceil() as u32,
            ..self
        }
    }

    fn corner(self) -> Self {
        Self {
            layer: 3,
            width: (48. * self.scale).round() as u32,
            ..self.fall()
        }
    }
}

impl OrbController {
    pub(crate) fn blood_mode(&self) -> bool {
        self.blood.is_some()
    }

    pub(crate) fn sidebar_settled(&self) -> bool {
        self.blood.as_ref().is_some_and(|blood| blood.settled.get())
    }

    pub(crate) fn toggle_blood_mode(&mut self) {
        self.blood = self.blood.is_none().then(BloodOrb::default);
        self.paint(self.effective_mood);
    }

    pub(crate) fn sidebar_paint(
        &self,
        cx: &Cx<crate::State>,
        active: bool,
        floor: f32,
        icon_inset: f32,
    ) -> Option<Vec<El>> {
        let blood = self.blood.as_ref()?;
        if !active || self.system_reduced_motion.get() {
            blood.deactivate();
            return None;
        }
        let [x, y, width, height] = cx.window_layout("main")?;
        let (left, top) = (x - 8., y + height - 14.);
        let floor = floor - top;
        if !(100.0..=8150.0).contains(&floor) || !(60.0..=800.0).contains(&width) {
            blood.layout.set(None);
            return None;
        }
        let scale = 2.0_f32.min(8192. / (floor + 1.));
        let icon_y = |key| {
            cx.window_layout(key)
                .map_or(-100., |r| r[1] + r[3] * 0.5 - top)
        };
        let frame = Frame {
            layer: 1,
            width: ((width + 16.) * scale).round() as u32,
            height: (187_f32.min(floor + 1.) * scale).ceil() as u32,
            scale,
            floor,
            icon: x + icon_inset - left,
            personas: icon_y("open-personas"),
            projects: icon_y("open-projects"),
            ..Frame::default()
        };
        blood.layout.set(Some(frame));
        if blood.since.get().is_none() {
            blood.since.set(Some(self.motion.clock));
        }
        let settled = blood.settled.get();
        let mut layers = vec![blood.seam.view("dev-button-seep", left, top, frame.seam(settled))];
        if let Some(strip) = frame.overhang() {
            layers.push(blood.overhang.view("dev-button-overhang", x + width - 80., y - 4., strip));
        }
        if !settled {
            let corner = frame.corner();
            let right = left + (frame.width - corner.width) as f32 / scale;
            layers.push(blood.fall.view("dev-button-fall", left, top, frame.fall()));
            layers.push(blood.corner.view("dev-button-corner", right, top, corner));
        }
        Some(layers)
    }
}
