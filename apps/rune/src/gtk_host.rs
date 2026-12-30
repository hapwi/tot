use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use gtk::{
    OverlaySignals, gdk, glib,
    glib::translate::{from_glib_borrow, from_glib_none},
    prelude::*,
};
use rune::raw_window_handle::{
    RawDisplayHandle, RawWindowHandle, WaylandDisplayHandle, WaylandWindowHandle,
};
use rune::render::{Gpu, Renderer};
use rune::wgpu;
use rune::{
    GesturePhase, Ime, Key, KeyEvent, MagnifyEvent, Mods, PointerButton, RotateEvent, TouchPhase,
    WheelEvent,
    external_host::{ExternalHost, HostAccessibility, HostAction},
};
use std::{
    collections::{HashMap, VecDeque},
    ffi::c_void,
    ptr::NonNull,
};

unsafe extern "C" {
    fn rune_canvas_new() -> *mut gtk::ffi::GtkDrawingArea;
    fn rune_canvas_link(canvas: *mut gtk::ffi::GtkDrawingArea, plug: *const std::ffi::c_char);
    fn rune_install_input_router(
        owner: *mut gtk::ffi::GtkWidget,
        scroll: unsafe extern "C" fn(
            *mut c_void,
            f64,
            f64,
            *mut gdk::ffi::GdkEvent,
        ) -> i32,
        touch: unsafe extern "C" fn(*mut c_void, usize, i32, f64, f64) -> i32,
        gesture: unsafe extern "C" fn(*mut c_void, usize, i32, i32, f64, f64, f64, f64) -> i32,
        data: *mut c_void,
    );
    fn rune_restore_gdk_handler();
    fn rune_set_wayland_app_id(window: *mut gdk::ffi::GdkWindow, app_id: *const std::ffi::c_char);
}

enum Input {
    Down(f32, f32, PointerButton),
    Up(f32, f32, PointerButton),
    Move(f32, f32),
    Cancel,
    Key(KeyEvent),
    Ime(Ime),
    Wheel(WheelEvent),
    Pinch(MagnifyEvent, RotateEvent),
    Touch(u64, TouchPhase, f32, f32, f64),
}

unsafe extern "C" {
    fn pane_probe(allow_touch_fixture: bool, reason: *mut i32) -> *mut c_void;
    fn pane_new(top: *mut c_void) -> *mut c_void;
    fn pane_destroy(pane: *mut c_void);
    fn pane_size(pane: *mut c_void, x: i32, y: i32, scale: i32);
    fn pane_display(pane: *mut c_void) -> *mut c_void;
    fn pane_surface(pane: *mut c_void) -> *mut c_void;
    fn pane_track_frame(pane: *mut c_void, generation: u64);
    fn pane_last_presented(pane: *mut c_void) -> u64;
}

struct Native(NonNull<c_void>);
impl Native {
    fn surface(
        &self,
        instance: &wgpu::Instance,
    ) -> Result<wgpu::Surface<'static>, Box<dyn std::error::Error>> {
        let display =
            NonNull::new(unsafe { pane_display(self.0.as_ptr()) }).ok_or("no wl_display")?;
        let handle =
            NonNull::new(unsafe { pane_surface(self.0.as_ptr()) }).ok_or("no wl_surface")?;
        Ok(unsafe {
            instance.create_surface_unsafe(wgpu::SurfaceTargetUnsafe::RawHandle {
                raw_display_handle: Some(RawDisplayHandle::Wayland(WaylandDisplayHandle::new(
                    display,
                ))),
                raw_window_handle: RawWindowHandle::Wayland(WaylandWindowHandle::new(handle)),
            })?
        })
    }
}

impl Drop for Native {
    fn drop(&mut self) {
        unsafe {
            pane_destroy(self.0.as_ptr());
        }
    }
}
type GpuResources = (Gpu, Renderer, wgpu::TextureFormat);

thread_local! {
    static SELECTED: Cell<bool> = const { Cell::new(false) };
}

pub(crate) fn selected() -> bool {
    SELECTED.get()
}

pub(crate) fn probe() -> Result<GpuResources, Box<dyn std::error::Error>> {
    let allow_touch_fixture =
        cfg!(debug_assertions) && std::env::var_os("TOT_RUNE_GTK_FIXTURE_HOST_TOUCH").is_some();
    let mut reason = 0;
    let pane = NonNull::new(unsafe { pane_probe(allow_touch_fixture, &mut reason) });
    let native = Native(pane.ok_or(match reason {
        1 => "the Wayland seat has touch input, which currently requires the companion browser",
        2 => "the compositor did not report Wayland seat capabilities",
        _ => "compositor did not offer the required Wayland protocols",
    })?);
    let instance = Gpu::instance();
    let surface = native.surface(&instance)?;
    let gpu = Gpu::try_new(instance, Some(&surface))?;
    let config = transparent_config(&surface, &gpu)?;
    let format = config.format.remove_srgb_suffix();
    let renderer = Renderer::try_new(&gpu.device, format)?;
    Ok((gpu, renderer, format))
}

pub(crate) fn initialize() -> Result<(), String> {
    gtk::gdk::set_allowed_backends("wayland");
    gtk::init().map_err(|e| e.to_string())
}

fn transparent_config(
    surface: &wgpu::Surface<'_>,
    gpu: &Gpu,
) -> Result<wgpu::SurfaceConfiguration, Box<dyn std::error::Error>> {
    let caps = surface.get_capabilities(&gpu.adapter);
    if !caps.usages.contains(wgpu::TextureUsages::COPY_DST) {
        return Err("the swapchain does not support COPY_DST".into());
    }
    let mut config = surface
        .get_default_config(&gpu.adapter, 1, 1)
        .ok_or("unsupported GPU surface")?;
    config.alpha_mode = [
        wgpu::CompositeAlphaMode::PreMultiplied,
        wgpu::CompositeAlphaMode::PostMultiplied,
    ]
    .into_iter()
    .find(|mode| caps.alpha_modes.contains(mode))
    .ok_or("transparent Wayland swapchain unavailable")?;
    config.usage |= wgpu::TextureUsages::COPY_DST;
    Ok(config)
}

struct GpuPane {
    surface: wgpu::Surface<'static>,
    native: Native,
    gpu: Gpu,
    renderer: Renderer,
    target: Option<wgpu::TextureView>,
    config: wgpu::SurfaceConfiguration,
    placement: Option<(i32, i32, i32)>,
    submitted: VecDeque<(u64, Option<WebClip>)>,
    current_clip: Option<WebClip>,
    generation: u64,
    last_presented: u64,
    retry_draw: bool,
    fault: Option<GraphicsFault>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GraphicsFault {
    Drawable,
    Device,
}
impl GpuPane {
    fn new(
        window: &gtk::Window,
        existing: Option<(Gpu, Renderer, wgpu::TextureFormat)>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let top = window.window().ok_or("GTK toplevel has no GdkWindow")?;
        let native = Native(
            NonNull::new(unsafe { pane_new(top.as_ptr().cast()) }).ok_or("no GTK child surface")?,
        );
        let instance = existing
            .as_ref()
            .map_or_else(Gpu::instance, |(gpu, _, _)| gpu.instance.clone());
        let surface = native.surface(&instance)?;
        let (gpu, renderer) = match existing {
            Some((gpu, renderer, format)) => (gpu, Some((renderer, format))),
            None => (Gpu::try_new(instance, Some(&surface))?, None),
        };
        let config = transparent_config(&surface, &gpu)?;
        let format = config.format.remove_srgb_suffix();
        let renderer = match renderer {
            Some((renderer, original)) if original == format => renderer,
            Some(_) => return Err("the hosted swapchain format changed while hidden".into()),
            None => Renderer::try_new(&gpu.device, format)?,
        };
        #[cfg(debug_assertions)]
        println!(
            "gpu-backend={:?} format={:?}",
            gpu.adapter.get_info().backend,
            format
        );
        Ok(Self {
            surface,
            native,
            gpu,
            renderer,
            target: None,
            config,
            placement: None,
            submitted: VecDeque::new(),
            current_clip: None,
            generation: 0,
            last_presented: 0,
            retry_draw: true,
            fault: None,
        })
    }

    fn suspend(self) -> (Gpu, Renderer, wgpu::TextureFormat) {
        let Self {
            surface,
            native,
            gpu,
            renderer,
            target,
            config,
            ..
        } = self;
        drop(surface);
        drop(native);
        drop(target);
        (gpu, renderer, config.format.remove_srgb_suffix())
    }

    fn update_presented(&mut self, input_clip: &Cell<Option<WebClip>>) -> bool {
        let presented = unsafe { pane_last_presented(self.native.0.as_ptr()) };
        if presented == self.last_presented {
            return false;
        }
        let was_known = self
            .submitted
            .iter()
            .find(|(generation, _)| *generation == presented)
            .copied();
        input_clip.set(was_known.and_then(|(_, clip)| clip));
        self.submitted
            .retain(|(generation, _)| *generation >= presented);
        #[cfg(debug_assertions)]
        eprintln!("host presented clip generation {presented}");
        self.last_presented = presented;
        was_known.is_some()
    }

    fn draw(
        &mut self,
        rt: &mut rune::Runtime<crate::State>,
        widget: &gtk::DrawingArea,
        clip: Option<WebClip>,
    ) {
        if self.gpu.is_lost() || self.fault.is_some() {
            return;
        }
        self.retry_draw = true;
        let a = widget.allocation();
        let scale = widget.scale_factor().max(1);
        let (width, height) = (
            (a.width().max(1) * scale) as u32,
            (a.height().max(1) * scale) as u32,
        );
        if self.placement != Some((a.x(), a.y(), scale)) {
            unsafe {
                pane_size(self.native.0.as_ptr(), a.x(), a.y(), scale);
            }
            self.placement = Some((a.x(), a.y(), scale));
        }
        if !self
            .target
            .as_ref()
            .is_some_and(|t| (t.texture().width(), t.texture().height()) == (width, height))
        {
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.gpu.device, &self.config);
            let texture = self.gpu.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("Wayland Rune composition"),
                size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: self.config.format.remove_srgb_suffix(),
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            self.target = Some(texture.create_view(&Default::default()));
            #[cfg(debug_assertions)]
            println!("gpu-size={width}x{height} scale={scale}");
        }
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(frame)
            | wgpu::CurrentSurfaceTexture::Suboptimal(frame) => frame,
            wgpu::CurrentSurfaceTexture::Outdated => {
                self.target = None;
                return;
            }
            wgpu::CurrentSurfaceTexture::Lost => {
                self.fault = Some(GraphicsFault::Drawable);
                return;
            }
            wgpu::CurrentSurfaceTexture::Validation => {
                self.fault = Some(GraphicsFault::Device);
                return;
            }
            result => {
                eprintln!("gpu-frame unavailable: {result:?}");
                return;
            }
        };
        let target = self.target.as_ref().unwrap();
        self.renderer
            .render_runtime_to_texture(&self.gpu.device, &self.gpu.queue, target, rt);
        let mut encoder = self.gpu.device.create_command_encoder(&Default::default());
        let surface_view = frame.texture.create_view(&Default::default());
        {
            let _clear = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &surface_view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
        }
        let bounds = gtk::cairo::RectangleInt::new(0, 0, width as i32, height as i32);
        let rune_visible = gtk::cairo::Region::create_rectangle(&bounds);
        if let Some(clip) = clip {
            let web = clip.visual(scale);
            web.translate(clip.rect[0] * scale, clip.rect[1] * scale);
            rune_visible.subtract(&web).expect("subtract web viewport");
        }
        for i in 0..rune_visible.num_rectangles() {
            let r = rune_visible.rectangle(i);
            let mut src = target.texture().as_image_copy();
            let mut dst = frame.texture.as_image_copy();
            let origin = wgpu::Origin3d {
                x: r.x() as u32,
                y: r.y() as u32,
                z: 0,
            };
            src.origin = origin;
            dst.origin = origin;
            encoder.copy_texture_to_texture(
                src,
                dst,
                wgpu::Extent3d {
                    width: r.width() as u32,
                    height: r.height() as u32,
                    depth_or_array_layers: 1,
                },
            );
        }
        self.gpu.queue.submit([encoder.finish()]);
        if self.generation == 0 || self.current_clip != clip {
            self.generation += 1;
            self.current_clip = clip;
            self.submitted.push_back((self.generation, clip));
            if self.submitted.len() > 32 {
                self.submitted.pop_front();
            }
        }
        if self.generation != self.last_presented {
            unsafe {
                pane_track_frame(self.native.0.as_ptr(), self.generation);
            }
        }
        self.gpu.queue.present(frame);
        self.retry_draw = false;
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WebClip {
    pub rect: [i32; 4],
    cuts: [Option<[i32; 4]>; 4],
}

impl WebClip {
    pub fn new(rect: [i32; 4], cuts: [Option<[i32; 4]>; 4], scale: i32) -> Self {
        let rect = rect.map(|v| v.div_euclid(scale));
        let cuts = cuts.map(|c| {
            c.map(|[x, y, w, h]| {
                let left = x.div_euclid(scale);
                let top = y.div_euclid(scale);
                let right = (x + w + scale - 1).div_euclid(scale);
                let bottom = (y + h + scale - 1).div_euclid(scale);
                [left, top, right - left, bottom - top]
            })
        });
        Self { rect, cuts }
    }

    fn includes(self, x: f64, y: f64) -> bool {
        let [left, top, w, h] = self.rect;
        let (x, y) = (x.floor() as i32 - left, y.floor() as i32 - top);
        crate::browser_engine::ViewportBottom::new(w, h, 1).contains(x, y)
            && !self.cuts.into_iter().flatten().any(|[left, top, w, h]| {
                (left..left + w).contains(&x) && (top..top + h).contains(&y)
            })
    }

    pub fn intersection(self, presented: Self) -> gtk::cairo::Region {
        let allowed = self.input();
        let drawn = presented.input();
        drawn.translate(
            presented.rect[0] - self.rect[0],
            presented.rect[1] - self.rect[1],
        );
        allowed.intersect(&drawn).expect("intersect browser input");
        allowed
    }

    pub fn input(self) -> gtk::cairo::Region {
        let allowed = self.viewport(1);
        for [x, y, w, h] in self.cuts.into_iter().flatten() {
            allowed
                .subtract_rectangle(&gtk::cairo::RectangleInt::new(x, y, w, h))
                .expect("subtract Rune occluder");
        }
        allowed
    }

    fn viewport(self, scale: i32) -> gtk::cairo::Region {
        use gtk::cairo::{RectangleInt, Region};
        let [_, _, w, h] = self.rect;
        let bands = crate::browser_engine::ViewportBottom::new(w, h, 1)
            .bands()
            .map(|[x, y, w, h]| RectangleInt::new(x * scale, y * scale, w * scale, h * scale))
            .collect::<Vec<_>>();
        Region::create_rectangles(&bands)
    }

    fn visual(self, scale: i32) -> gtk::cairo::Region {
        use gtk::cairo::RectangleInt;
        let visible = self.viewport(scale);
        for (i, cut) in self.cuts.into_iter().enumerate() {
            let Some([x, y, w, h]) = cut.map(|r| r.map(|v| v * scale)) else { continue };
            let radius = if i == 0 {
                (crate::browser_engine::MINI_CHAT_RADIUS * scale).min(w / 2).min(h / 2)
            } else {
                0
            };
            let subtract = |x, y, w, h| {
                visible.subtract_rectangle(&RectangleInt::new(x, y, w, h))
                    .expect("subtract visual Rune occluder");
            };
            subtract(x, y + radius, w, h - 2 * radius);
            for row in 0..radius {
                let dy = f64::from(radius - row) - 0.5;
                let inset = (f64::from(radius) - (f64::from(radius * radius) - dy * dy).sqrt()).round() as i32;
                subtract(x + inset, y + row, w - 2 * inset, 1);
                subtract(x + inset, y + h - row - 1, w - 2 * inset, 1);
            }
        }
        visible
    }
}

struct Pane {
    host: ExternalHost<crate::State>,
    gpu: Option<GpuPane>,
    suspended: Option<(Gpu, Renderer, wgpu::TextureFormat)>,
    rune_focus: bool,
    last_frame: Instant,
    retry_at: Instant,
    retry_count: u8,
}

impl Pane {
    fn acquire(&mut self, window: &gtk::Window, status: &gtk::Button) {
        if self.retry_count >= 3 || Instant::now() < self.retry_at {
            return;
        }
        let existing = self.suspended.take();
        let replacing_device = existing.is_none();
        match GpuPane::new(window, existing) {
            Ok(mut gpu) => {
                if replacing_device {
                    self.host.replace_graphics(&mut gpu.renderer, &gpu.gpu);
                }
                self.gpu = Some(gpu);
            }
            Err(error) => {
                eprintln!("tot-rune: GTK host GPU setup failed: {error}");
                self.retry_count += 1;
                self.retry_at =
                    Instant::now() + Duration::from_millis(300 * u64::from(self.retry_count));
                status.set_label(if self.retry_count >= 3 {
                    "Graphics unavailable. Retry"
                } else {
                    "Recovering graphics…"
                });
                status.set_sensitive(self.retry_count >= 3);
                status.show();
            }
        }
    }
}

pub(crate) fn run(app: rune::App<crate::State>, gpu: GpuResources) -> Result<(), String> {
    SELECTED.set(true);
    #[cfg(debug_assertions)]
    let keep_fixture = std::env::var_os("TOT_RUNE_GTK_FIXTURE_KEEP_RUNNING").is_some();
    #[cfg(debug_assertions)]
    let handle = keep_fixture.then(|| app.handle());
    #[cfg(debug_assertions)]
    let app = if keep_fixture {
        app.keep_running()
    } else {
        app
    };
    #[cfg(debug_assertions)]
    if let Some(handle) = handle {
        let reopen = handle.clone();
        glib::timeout_add_local_once(Duration::from_secs(9), move || reopen.open());
        glib::timeout_add_local_once(Duration::from_secs(16), move || handle.quit());
    }
    gtk::glib::set_application_name("Tot");
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title("Tot");
    // Scrolls in the hosted browser's overlay cutouts can target the toplevel, not the canvas.
    window.add_events(gdk::EventMask::SMOOTH_SCROLL_MASK);
    window.connect_realize(|window| {
        if let Some(surface) = window.window() {
            let app_id = if cfg!(feature = "bundled-desktop") {
                c"tot-desktop"
            } else {
                c"tot-rune"
            };
            unsafe {
                rune_set_wayland_app_id(surface.as_ptr(), app_id.as_ptr());
            }
        }
    });
    window.set_default_size(960, 680);
    let overlay = gtk::Overlay::new();
    let canvas: gtk::DrawingArea = unsafe { from_glib_none(rune_canvas_new()) };
    let stack = gtk::Stack::new();
    let web_slot = gtk::EventBox::new();
    web_slot.add(&stack);
    web_slot.set_no_show_all(true);
    let status = gtk::Button::with_label("Recovering graphics…");
    status.set_no_show_all(true);
    status.set_halign(gtk::Align::Center);
    status.set_valign(gtk::Align::Center);
    status.set_sensitive(false);
    overlay.add(&canvas);
    overlay.add_overlay(&status);
    let rect: Rc<Cell<Option<WebClip>>> = Rc::new(Cell::new(None));
    let drawn = Rc::new(Cell::new(None));
    let position = rect.clone();
    let hosted_slot = web_slot.downgrade();
    overlay.connect_get_child_position(move |_, child| {
        if !hosted_slot
            .upgrade()
            .is_some_and(|slot| child == slot.upcast_ref::<gtk::Widget>())
        {
            return None;
        }
        let [x, y, w, h] = position.get()?.rect;
        Some(gdk::Rectangle::new(x, y, w, h))
    });
    window.add(&overlay);

    canvas.set_can_focus(true);
    canvas.add_events(
        gdk::EventMask::BUTTON_PRESS_MASK
            | gdk::EventMask::BUTTON_RELEASE_MASK
            | gdk::EventMask::POINTER_MOTION_MASK
            | gdk::EventMask::SMOOTH_SCROLL_MASK
            | gdk::EventMask::FOCUS_CHANGE_MASK,
    );
    crate::browser_engine::gtk_begin(
        overlay.clone(),
        rect.clone(),
        drawn.clone(),
        web_slot,
        stack,
        canvas.clone(),
    );
    let dirty = Arc::new(AtomicBool::new(false));
    let wake = {
        let dirty = dirty.clone();
        let canvas = glib::SendWeakRef::from(canvas.downgrade());
        Arc::new(move || {
            if !dirty.swap(true, Ordering::AcqRel) {
                let canvas = canvas.clone();
                let dirty = dirty.clone();
                glib::idle_add_once(move || {
                    if dirty.load(Ordering::Acquire)
                        && let Some(canvas) = canvas.upgrade().filter(|canvas| canvas.is_mapped())
                    {
                        canvas.queue_draw();
                    }
                });
            }
        })
    };
    let accessibility = HostAccessibility::default();
    let host = ExternalHost::new(app, (960., 680.), 1., wake, accessibility.clone());
    let input = Rc::new(RefCell::new(Vec::new()));
    let scroll_route = ScrollRoute {
        canvas: canvas.downgrade(),
        desired: rect.clone(),
        drawn: drawn.clone(),
        input: input.clone(),
        touches: RefCell::new(HashMap::new()),
        gestures: RefCell::new(HashMap::new()),
        touch_clock: Instant::now(),
    };
    let im = gtk::IMMulticontext::new();
    let ime_active = Rc::new(Cell::new(false));
    {
        let im = im.clone();
        canvas.connect_realize(move |widget| im.set_client_window(widget.window().as_ref()));
    }
    {
        let input = input.clone();
        let canvas = canvas.downgrade();
        im.connect_commit(move |_, text| {
            if std::env::var_os("TOT_RUNE_GTK_FIXTURE_IME_LOG").is_some() {
                eprintln!("IME commit {} chars", text.chars().count());
            }
            input
                .borrow_mut()
                .push(Input::Ime(Ime::Commit(text.into())));
            if let Some(canvas) = canvas.upgrade() {
                canvas.queue_draw();
            }
        });
    }
    {
        let input = input.clone();
        let canvas = canvas.downgrade();
        im.connect_preedit_changed(move |im| {
            let (text, _, caret) = im.preedit_string();
            if std::env::var_os("TOT_RUNE_GTK_FIXTURE_IME_LOG").is_some() {
                eprintln!("IME preedit {} chars", text.chars().count());
            }
            let caret = text
                .char_indices()
                .nth(caret.max(0) as usize)
                .map_or(text.len(), |(i, _)| i);
            input.borrow_mut().push(Input::Ime(Ime::Preedit(
                text.into(),
                Some((caret, caret)),
                Vec::new(),
            )));
            if let Some(canvas) = canvas.upgrade() {
                canvas.queue_draw();
            }
        });
    }
    let pane = Rc::new(RefCell::new(Pane {
        host,
        gpu: None,
        suspended: Some(gpu),
        rune_focus: false,
        last_frame: Instant::now(),
        retry_at: Instant::now(),
        retry_count: 0,
    }));
    connect_file_drop(&canvas, &pane);

    {
        let pane = pane.clone();
        let weak = window.downgrade();
        let input = input.clone();
        let clip = rect.clone();
        let drawn = drawn.clone();
        let status = status.clone();
        let im = im.clone();
        let ime_active = ime_active.clone();
        let live = Rc::downgrade(&pane);
        let dirty = dirty.clone();
        let cursor = Cell::new(None);
        canvas.connect_draw(move |widget, _| {
            dirty.swap(false, Ordering::AcqRel);
            let mut pane = pane.borrow_mut();
            let Pane {
                host,
                gpu,
                last_frame,
                rune_focus,
                retry_count,
                ..
            } = &mut *pane;
            let focused = widget.is_focus()
                && weak
                    .upgrade()
                    .is_some_and(|window| window.has_toplevel_focus());
            if focused != *rune_focus {
                *rune_focus = focused;
                host.focus(focused);
            }
            for event in std::mem::take(&mut *input.borrow_mut()) {
                match event {
                    Input::Down(x, y, button) => host.runtime().button_down(x, y, button),
                    Input::Up(x, y, button) => host.runtime().button_up(x, y, button),
                    Input::Move(x, y) => host.runtime().pointer_move(x, y),
                    Input::Cancel => host.runtime().cancel_pointer(),
                    Input::Key(key) => host.runtime().key(key),
                    Input::Ime(event) => host.runtime().ime(event),
                    Input::Wheel(event) => host.runtime().wheel_event(event),
                    Input::Pinch(pinch, rotate) => {
                        host.runtime().magnify_event(pinch);
                        host.runtime().rotate_event(rotate);
                    }
                    Input::Touch(id, phase, x, y, time) => {
                        host.runtime().touch(id, phase, x, y, time)
                    }
                }
            }
            let a = widget.allocation();
            let scale = widget.scale_factor().max(1);
            host.resize((a.width() as f32, a.height() as f32), scale as f32);
            let now = Instant::now();
            let (actions, animating) = host.frame(now.duration_since(*last_frame).as_secs_f64());
            *last_frame = now;
            let desired_cursor = host.cursor_name();
            if let Some(window) = widget.window()
                && cursor.replace(Some(desired_cursor)) != Some(desired_cursor)
            {
                window
                    .set_cursor(gdk::Cursor::from_name(&window.display(), desired_cursor).as_ref());
            }
            let active = focused && host.accepts_ime();
            if ime_active.replace(active) != active {
                if std::env::var_os("TOT_RUNE_GTK_FIXTURE_IME_LOG").is_some() {
                    eprintln!("IME active {active}");
                }
                if active {
                    im.focus_in();
                } else {
                    im.focus_out();
                    im.reset();
                }
            }
            let clip = clip.get();
            if let Some(gpu) = gpu {
                if gpu.fault.is_none() && !gpu.gpu.is_lost() {
                    let first = gpu.last_presented == 0;
                    if gpu.update_presented(&drawn) {
                        crate::browser_engine::gtk_input_shape();
                        host.presented();
                        *retry_count = 0;
                        if first {
                            let status = status.clone();
                            let live = live.clone();
                            let weak = weak.clone();
                            glib::idle_add_local_once(move || {
                                if weak.upgrade().is_some_and(|window| window.is_mapped())
                                    && live.upgrade().is_some_and(|pane| {
                                        pane.borrow().gpu.as_ref().is_some_and(|gpu| {
                                            gpu.last_presented != 0
                                                && gpu.fault.is_none()
                                                && !gpu.gpu.is_lost()
                                        })
                                    })
                                {
                                    status.hide();
                                    crate::browser_engine::gtk_drawable(true);
                                }
                            });
                        }
                    }
                    gpu.draw(host.runtime(), widget, clip);
                }
                if gpu.fault.is_some() || gpu.gpu.is_lost() {
                    drawn.set(None);
                    crate::browser_engine::gtk_input_shape();
                }
            }

            apply_actions(&weak, actions);
            if animating {
                widget.queue_draw();
            }
            glib::Propagation::Stop
        });
    }
    {
        let input = input.clone();
        canvas.connect_button_press_event(move |widget, event| {
            widget.grab_focus();
            let (x, y) = event.position();
            input.borrow_mut().push(Input::Down(
                x as f32,
                y as f32,
                native_button(event.button()),
            ));
            widget.queue_draw();
            glib::Propagation::Stop
        });
    }
    {
        let input = input.clone();
        canvas.connect_button_release_event(move |widget, event| {
            let (x, y) = event.position();
            input
                .borrow_mut()
                .push(Input::Up(x as f32, y as f32, native_button(event.button())));
            widget.queue_draw();
            glib::Propagation::Stop
        });
    }
    {
        let input = input.clone();
        canvas.connect_motion_notify_event(move |widget, event| {
            let (x, y) = event.position();
            input.borrow_mut().push(Input::Move(x as f32, y as f32));
            widget.queue_draw();
            glib::Propagation::Proceed
        });
    }
    canvas.connect_has_focus_notify(|widget| widget.queue_draw());
    {
        let canvas = canvas.downgrade();
        window.connect_is_active_notify(move |_| {
            if let Some(canvas) = canvas.upgrade() {
                canvas.queue_draw();
            }
        });
    }
    {
        let input = input.clone();
        let im = im.clone();
        let ime_active = ime_active.clone();
        canvas.connect_key_press_event(move |widget, event| {
            let k = event.keyval();
            let state = event.state();
            let ctrl = state.contains(gdk::ModifierType::CONTROL_MASK);
            let mods = Mods {
                cmd: ctrl,
                ctrl,
                shift: state.contains(gdk::ModifierType::SHIFT_MASK),
                alt: state.contains(gdk::ModifierType::MOD1_MASK),
                logo: state.contains(gdk::ModifierType::SUPER_MASK),
            };
            let consumed = ime_active.get() && im.filter_keypress(event);
            if std::env::var_os("TOT_RUNE_GTK_FIXTURE_IME_LOG").is_some() {
                eprintln!("IME press active={} consumed={consumed}", ime_active.get());
            }
            if consumed {
                return glib::Propagation::Stop;
            }
            use gdk::keys::constants as k;
            let key = match k {
                k::Return | k::KP_Enter => Key::Enter,
                k::Tab | k::ISO_Left_Tab => Key::Tab,
                k::Left | k::KP_Left => Key::Left,
                k::Right | k::KP_Right => Key::Right,
                k::Up | k::KP_Up => Key::Up,
                k::Down | k::KP_Down => Key::Down,
                k::Home | k::KP_Home => Key::Home,
                k::End | k::KP_End => Key::End,
                k::Page_Up | k::KP_Page_Up => Key::PageUp,
                k::Page_Down | k::KP_Page_Down => Key::PageDown,
                k::F5 => Key::Function(5),
                k::F6 => Key::Function(6),
                k::Back => Key::BrowserBack,
                k::Forward => Key::BrowserForward,
                k::Delete | k::KP_Delete => Key::Delete,
                k::Insert | k::KP_Insert => Key::Insert,
                k::Menu => Key::ContextMenu,
                gdk::keys::constants::BackSpace => Key::Backspace,
                gdk::keys::constants::Escape => Key::Escape,
                _ => {
                    let Some(c) = k.to_unicode().filter(|c| !c.is_control()) else {
                        return glib::Propagation::Proceed;
                    };
                    if ctrl && !mods.alt {
                        Key::Command(c.to_ascii_lowercase())
                    } else {
                        Key::Text(c.to_string())
                    }
                }
            };
            input.borrow_mut().push(Input::Key(KeyEvent { key, mods }));
            widget.queue_draw();
            glib::Propagation::Stop
        });
    }
    {
        let im = im.clone();
        let ime_active = ime_active.clone();
        canvas.connect_key_release_event(move |_, event| {
            if ime_active.get() && im.filter_keypress(event) {
                glib::Propagation::Stop
            } else {
                glib::Propagation::Proceed
            }
        });
    }
    let capture = gtk::GestureMultiPress::new(&window);
    capture.set_button(0);
    capture.set_propagation_phase(gtk::PropagationPhase::Capture);
    let claimed = Rc::new(Cell::new(0));
    {
        let claimed = claimed.clone();
        let clip = rect.clone();
        let drawn = drawn.clone();
        let input = input.clone();
        let canvas = canvas.clone();
        capture.connect_pressed(move |gesture, _, x, y| {
            let Some(clip) = clip.get() else {
                return;
            };
            let [cx, cy, cw, ch] = clip.rect;
            let (i, j) = (x.floor() as i32 - cx, y.floor() as i32 - cy);
            if i < 0 || j < 0 || i >= cw || j >= ch {
                return;
            }
            if clip.includes(x, y) && drawn.get().is_some_and(|clip| clip.includes(x, y)) {
                return;
            }
            if !gesture.set_state(gtk::EventSequenceState::Claimed) {
                return;
            }
            let button = gesture.current_button();
            claimed.set(button);
            canvas.grab_focus();
            let mut input = input.borrow_mut();
            input.push(Input::Move(x as f32, y as f32));
            input.push(Input::Down(x as f32, y as f32, native_button(button)));
            canvas.queue_draw();
        });
    }
    {
        let claimed = claimed.clone();
        let input = input.clone();
        let canvas = canvas.clone();
        capture.connect_released(move |_, _, x, y| {
            let button = claimed.replace(0);
            if button != 0 {
                input
                    .borrow_mut()
                    .push(Input::Up(x as f32, y as f32, native_button(button)));
                canvas.queue_draw();
            }
        });
    }
    {
        let input = input.clone();
        capture.connect_cancel(move |_, _| {
            if claimed.replace(0) == 1 {
                input.borrow_mut().push(Input::Cancel);
            }
        });
    }
    {
        let pane = pane.clone();
        window.connect_delete_event(move |window, _| {
            let action = pane.borrow_mut().host.user_close();
            apply_actions(&window.downgrade(), action.into_iter().collect());
            glib::Propagation::Stop
        });
    }
    {
        let pane = pane.clone();
        window.connect_destroy(move |_| {
            pane.borrow_mut().host.release();
            pane.borrow_mut().gpu = None;
            gtk::main_quit();
        });
    }
    {
        let pane = pane.clone();
        let canvas = canvas.clone();
        let status = status.clone();
        window.connect_map(move |window| {
            if window.focused_widget().is_none() {
                canvas.grab_focus();
            }
            let mut pane = pane.borrow_mut();
            pane.host.visible(true);
            pane.acquire(window, &status);
            canvas.queue_draw();
        });
    }
    {
        let pane = pane.clone();
        let drawn = drawn.clone();
        window.connect_unmap(move |_| {
            drawn.set(None);
            crate::browser_engine::gtk_drawable(false);
            let mut pane = pane.borrow_mut();
            pane.host.visible(false);
            pane.rune_focus = false;
            pane.suspended = pane
                .gpu
                .take()
                .filter(|gpu| !gpu.gpu.is_lost())
                .map(GpuPane::suspend);
        });
    }
    {
        let pane = pane.clone();
        status.connect_clicked(move |button| {
            pane.borrow_mut().retry_count = 0;
            button.set_label("Recovering graphics…");
            button.set_sensitive(false);
        });
    }
    window.show_all();
    #[cfg(debug_assertions)]
    if let Some(delay) = std::env::var("TOT_RUNE_GTK_FIXTURE_LOSE_GPU")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
    {
        let pane = pane.clone();
        glib::timeout_add_local_once(Duration::from_millis(delay), move || {
            if let Some(gpu) = &pane.borrow().gpu {
                gpu.gpu.device.destroy();
            }
        });
    }
    let weak = canvas.downgrade();
    let mut socket_id = None;
    let hidden_pane = pane.clone();
    let drawn_health = drawn.clone();
    let wake_window = window.downgrade();
    let wake_tick = glib::timeout_add_local(Duration::from_millis(70), move || {
        let Some(canvas) = weak.upgrade() else {
            return glib::ControlFlow::Break;
        };
        let plug_id = accessibility.plug_id();
        if plug_id != socket_id {
            let plug = plug_id
                .as_deref()
                .and_then(|id| std::ffi::CString::new(id).ok());
            unsafe {
                rune_canvas_link(
                    canvas.as_ptr(),
                    plug.as_ref().map_or(std::ptr::null(), |id| id.as_ptr()),
                );
            }
            socket_id = plug_id;
        }
        if let Some(window) = wake_window.upgrade() {
            if window.is_mapped() {
                let mut pane = hidden_pane.borrow_mut();
                let stale = pane.host.refresh_appearance();
                let fault = pane.gpu.as_ref().and_then(|gpu| {
                    let _ = gpu.gpu.device.poll(wgpu::PollType::Poll);
                    if gpu.gpu.is_lost() {
                        Some(GraphicsFault::Device)
                    } else {
                        gpu.fault
                    }
                });
                if let Some(fault) = fault {
                    drawn_health.set(None);
                    crate::browser_engine::gtk_drawable(false);
                    let lost = pane.gpu.take().unwrap();
                    if fault == GraphicsFault::Drawable {
                        pane.suspended = Some(lost.suspend());
                    } else {
                        drop(lost);
                    }
                    eprintln!("tot-rune: Rebuilding hosted Wayland drawable after graphics loss");
                    pane.retry_count += 1;
                    status.set_label(if pane.retry_count >= 3 {
                        "Graphics unavailable. Retry"
                    } else {
                        "Recovering graphics…"
                    });
                    status.set_sensitive(pane.retry_count >= 3);
                    status.show();
                    pane.retry_at =
                        Instant::now() + Duration::from_millis(150 * u64::from(pane.retry_count));
                }
                if pane.gpu.is_none() {
                    pane.acquire(&window, &status);
                }
                // A watchdog still retries discarded frames and lost drawables. Idle checks
                // must not submit a full frame when the UI and browser clip are unchanged.
                if stale
                    || dirty.load(Ordering::Acquire)
                    || !input.borrow().is_empty()
                    || pane.gpu.as_ref().is_some_and(|gpu| {
                        gpu.retry_draw || gpu.generation != gpu.last_presented
                    })
                    || pane.host.timer_needs_frame()
                {
                    canvas.queue_draw();
                }
            } else {
                let mut pane = hidden_pane.borrow_mut();
                let now = Instant::now();
                let dt = now.duration_since(pane.last_frame).as_secs_f64();
                pane.last_frame = now;
                if !dirty.swap(false, Ordering::AcqRel) && !pane.host.wake_due() {
                    return glib::ControlFlow::Continue;
                }
                let (actions, _) = pane.host.frame(dt);
                apply_actions(&wake_window, actions);
            }
        }
        glib::ControlFlow::Continue
    });
    let _router = InstalledScrollRoute::new(&window, scroll_route);
    gtk::main();
    crate::browser_engine::gtk_end();
    SELECTED.set(false);
    wake_tick.remove();
    rune::external_host::finish_desktop_exit();
    Ok(())
}

fn connect_file_drop(canvas: &gtk::DrawingArea, pane: &Rc<RefCell<Pane>>) {
    let targets = [gtk::TargetEntry::new(
        "text/uri-list",
        gtk::TargetFlags::empty(),
        0,
    )];
    canvas.drag_dest_set(gtk::DestDefaults::MOTION, &targets, gdk::DragAction::COPY);
    let drop_point = Rc::new(RefCell::new(None));
    let pending = drop_point.clone();
    canvas.connect_drag_drop(move |canvas, drag, x, y, time| {
        let Some(target) = canvas.drag_dest_find_target(drag, None) else {
            return false;
        };
        *pending.borrow_mut() = Some((drag.clone(), (x as f32, y as f32)));
        canvas.drag_get_data(drag, &target, time);
        true
    });
    let weak = Rc::downgrade(pane);
    canvas.connect_drag_data_received(move |canvas, drag, _, _, data, _, time| {
        let paths: Vec<_> = data
            .uris()
            .into_iter()
            .filter_map(|uri| reqwest::Url::parse(&uri).ok()?.to_file_path().ok())
            .collect();
        let accepted = if let Some((source, at)) = drop_point.borrow_mut().take()
            && source == *drag
            && let Some(pane) = weak.upgrade()
            && let Ok(mut pane) = pane.try_borrow_mut()
            && !paths.is_empty()
        {
            let accepted = pane.host.drop_local_files(paths, at);
            canvas.queue_draw();
            accepted
        } else {
            false
        };
        drag.drag_finish(accepted, false, time);
    });
}

fn apply_actions(window: &glib::WeakRef<gtk::Window>, actions: Vec<HostAction>) {
    if actions.is_empty() {
        return;
    }
    let weak = window.clone();
    glib::idle_add_local_once(move || {
        let Some(window) = weak.upgrade() else {
            return;
        };
        for action in actions {
            match action {
                HostAction::Present(token) => {
                    if let Some(token) = token {
                        window.set_startup_id(&token);
                    }
                    window.present();
                }
                HostAction::Show => window.show(),
                HostAction::Hide => window.hide(),
                HostAction::Minimize => window.iconify(),
                HostAction::Quit => {
                    crate::browser_engine::gtk_drawable(false);
                    gtk::prelude::GtkWindowExt::set_focus(&window, None::<&gtk::Widget>);
                    unsafe {
                        window.destroy();
                    }
                    break;
                }
            }
        }
    });
}

struct ScrollRoute {
    canvas: glib::WeakRef<gtk::DrawingArea>,
    desired: Rc<Cell<Option<WebClip>>>,
    drawn: Rc<Cell<Option<WebClip>>>,
    input: Rc<RefCell<Vec<Input>>>,
    touches: RefCell<HashMap<usize, TouchOwner>>,
    gestures: RefCell<HashMap<(usize, i32), (TouchOwner, f64)>>,
    touch_clock: Instant,
}

impl ScrollRoute {
    fn exposed(&self, x: f64, y: f64) -> bool {
        guest_exposed(self.desired.get(), self.drawn.get(), x, y)
    }
}

fn guest_exposed(desired: Option<WebClip>, drawn: Option<WebClip>, x: f64, y: f64) -> bool {
    desired.is_some_and(|clip| clip.includes(x, y)) && drawn.is_some_and(|clip| clip.includes(x, y))
}

fn native_button(button: u32) -> PointerButton {
    match button {
        1 => PointerButton::Primary,
        2 => PointerButton::Middle,
        3 => PointerButton::Secondary,
        8 => PointerButton::Back,
        9 => PointerButton::Forward,
        n => PointerButton::Other(n as u16),
    }
}

#[derive(Clone, Copy)]
enum TouchOwner {
    Web,
    Rune,
    Cancelled,
}

struct InstalledScrollRoute {
    _route: Box<ScrollRoute>,
}

impl InstalledScrollRoute {
    fn new(window: &gtk::Window, route: ScrollRoute) -> Self {
        let mut route = Box::new(route);
        unsafe {
            rune_install_input_router(
                window.as_ptr().cast(),
                route_scroll,
                route_touch,
                route_gesture,
                std::ptr::from_mut(&mut *route).cast(),
            );
        }
        Self { _route: route }
    }
}

impl Drop for InstalledScrollRoute {
    fn drop(&mut self) {
        unsafe {
            rune_restore_gdk_handler();
        }
    }
}

unsafe extern "C" fn route_scroll(
    data: *mut c_void,
    x: f64,
    y: f64,
    event: *mut gdk::ffi::GdkEvent,
) -> i32 {
    let route = unsafe { &*data.cast::<ScrollRoute>() };
    if route.exposed(x, y) {
        return 0;
    }
    let event = unsafe { from_glib_borrow::<_, gdk::Event>(event) };
    // Wayland GDK emits an emulated discrete event alongside the smooth wheel delta.
    if let Some((dx, dy)) = event.scroll_deltas()
        && (dx != 0. || dy != 0.)
        && let Some(canvas) = route.canvas.upgrade()
        && let Ok(mut input) = route.input.try_borrow_mut()
    {
        let modifiers = event.state().unwrap_or_else(gdk::ModifierType::empty);
        let ctrl = modifiers.contains(gdk::ModifierType::CONTROL_MASK);
        let mods = Mods {
            cmd: ctrl,
            ctrl,
            shift: modifiers.contains(gdk::ModifierType::SHIFT_MASK),
            alt: modifiers.contains(gdk::ModifierType::MOD1_MASK),
            logo: modifiers.contains(gdk::ModifierType::SUPER_MASK),
        };
        let notch = event
            .source_device()
            .is_some_and(|device| device.source() == gdk::InputSource::Mouse);
        let points = if notch { 120. } else { 40. };
        input.push(Input::Wheel(
            WheelEvent::new(-dx as f32 * points, -dy as f32 * points)
                .at(x as f32, y as f32)
                .mods(mods)
                .precise(!notch)
                .notch(notch),
        ));
        canvas.queue_draw();
    }
    1
}

unsafe extern "C" fn route_touch(
    data: *mut c_void,
    sequence: usize,
    phase: i32,
    x: f64,
    y: f64,
) -> i32 {
    let route = unsafe { &*data.cast::<ScrollRoute>() };
    let exposed = route.exposed(x, y);
    let Ok(mut touches) = route.touches.try_borrow_mut() else {
        return 1;
    };
    let phase = match phase {
        0 => TouchPhase::Started,
        1 => TouchPhase::Moved,
        2 => TouchPhase::Ended,
        _ => TouchPhase::Cancelled,
    };
    if phase == TouchPhase::Started {
        touches.insert(
            sequence,
            if exposed {
                TouchOwner::Web
            } else {
                TouchOwner::Rune
            },
        );
    }
    let owner = if matches!(phase, TouchPhase::Ended | TouchPhase::Cancelled) {
        touches.remove(&sequence)
    } else {
        touches.get(&sequence).copied()
    };
    match owner {
        Some(TouchOwner::Web) if exposed || phase == TouchPhase::Cancelled => 0,
        Some(TouchOwner::Web) => {
            if phase == TouchPhase::Moved {
                touches.insert(sequence, TouchOwner::Cancelled);
            }
            2
        }
        Some(TouchOwner::Rune) => {
            if let Some(canvas) = route.canvas.upgrade()
                && let Ok(mut input) = route.input.try_borrow_mut()
            {
                if phase == TouchPhase::Started {
                    canvas.grab_focus();
                }
                input.push(Input::Touch(
                    sequence as u64,
                    phase,
                    x as f32,
                    y as f32,
                    route.touch_clock.elapsed().as_secs_f64(),
                ));
                canvas.queue_draw();
            }
            1
        }
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::{WebClip, guest_exposed};

    #[test]
    fn hosted_viewport_rounds_only_the_bottom_and_blocks_input_there() {
        for scale in [1, 2] {
            let rect = [10, 20, 200, 100].map(|v| v * scale);
            let clip = WebClip::new(rect, [None; 4], scale);
            let visual = clip.visual(scale);
            for (x, y, exposed) in [
                (0, 0, true),
                (199, 0, true),
                (0, 99, false),
                (199, 99, false),
                (8, 99, true),
                (191, 99, true),
                (0, 88, true),
            ] {
                assert_eq!(visual.contains_point(x * scale, y * scale), exposed, "{x},{y} at {scale}x");
                assert_eq!(guest_exposed(Some(clip), Some(clip), f64::from(x + 10), f64::from(y + 20)), exposed);
            }
        }
    }

    #[test]
    fn hosted_mini_chat_corners_show_the_page_without_releasing_input() {
        for scale in [1, 2] {
            let rect = [0, 0, 200, 100].map(|v| v * scale);
            let mini = [20, 20, 50, 50].map(|v| v * scale);
            let menu = [100, 20, 50, 50].map(|v| v * scale);
            let clip = WebClip::new(rect, [Some(mini), Some(menu), None, None], scale);
            let visual = clip.visual(scale);
            assert!(visual.contains_point(20 * scale, 20 * scale));
            assert!(!visual.contains_point(40 * scale, 21 * scale));
            assert!(!visual.contains_point(100 * scale, 20 * scale));
            assert!(!clip.input().contains_point(20, 20));
        }
    }

    #[test]
    fn hosted_guest_requires_both_current_and_presented_exposure() {
        let rect = [20, 40, 200, 100];
        let open = WebClip::new(rect, [None; 4], 2);
        let cover = WebClip::new(rect, [Some([19, 9, 22, 20]), None, None, None], 2);
        assert!(guest_exposed(Some(open), Some(open), 19.0, 25.0));
        assert!(!guest_exposed(Some(cover), Some(open), 19.0, 25.0));
        assert!(!guest_exposed(Some(open), Some(cover), 19.0, 25.0));
        assert!(!guest_exposed(Some(open), None, 19.0, 25.0));
        assert!(guest_exposed(Some(cover), Some(cover), 31.0, 25.0));
        assert!(!guest_exposed(Some(open), Some(open), 110.0, 25.0));
    }
}

unsafe extern "C" fn route_gesture(
    data: *mut c_void,
    device: usize,
    pinch: i32,
    phase: i32,
    x: f64,
    y: f64,
    scale: f64,
    angle: f64,
) -> i32 {
    let route = unsafe { &*data.cast::<ScrollRoute>() };
    let exposed = route.exposed(x, y);
    let Ok(mut gestures) = route.gestures.try_borrow_mut() else {
        return 1;
    };
    let key = (device, pinch);
    if phase == 0 {
        gestures.insert(
            key,
            (
                if exposed {
                    TouchOwner::Web
                } else {
                    TouchOwner::Rune
                },
                1.0,
            ),
        );
    }
    let Some((owner, previous)) = gestures.get(&key).copied() else {
        return 1;
    };
    if phase >= 2 {
        gestures.remove(&key);
    }
    match owner {
        TouchOwner::Web if exposed || phase == 3 => 0,
        TouchOwner::Web => {
            if phase == 1 {
                gestures.insert(key, (TouchOwner::Cancelled, 1.0));
            }
            2
        }
        TouchOwner::Rune if pinch != 0 => {
            let (x, y) = (x as f32, y as f32);
            let gesture_phase = match phase {
                0 => GesturePhase::Began,
                1 => GesturePhase::Moved,
                _ => GesturePhase::Ended,
            };
            let delta = if phase == 1 && scale.is_finite() && scale > 0.0 {
                gestures.insert(key, (owner, scale));
                (scale / previous - 1.0) as f32
            } else {
                0.0
            };
            if let Some(canvas) = route.canvas.upgrade()
                && let Ok(mut input) = route.input.try_borrow_mut()
            {
                input.push(Input::Pinch(
                    MagnifyEvent::new(delta).at(x, y).phase(gesture_phase),
                    RotateEvent::new(if phase == 1 {
                        angle.to_degrees() as f32
                    } else {
                        0.0
                    })
                    .at(x, y)
                    .phase(gesture_phase),
                ));
                canvas.queue_draw();
            }
            1
        }
        _ => 1,
    }
}
