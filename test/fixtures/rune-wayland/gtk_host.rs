use gtk::{gdk, glib, prelude::*};
use rune::raw_window_handle::{
    RawDisplayHandle, RawWindowHandle, WaylandDisplayHandle, WaylandWindowHandle,
};
use rune::render::{Gpu, Offscreen, Renderer};
use rune::wgpu;
use rune::{
    Color, Cx, El, Env, Key, KeyEvent, Mods, Runtime, TextEdit, TextStyle, col, text, text_input,
};
use std::{cell::RefCell, path::PathBuf, rc::Rc, time::Instant};
use std::{ffi::c_void, net::SocketAddrV4, ptr::NonNull};
use webkit2gtk::WebViewExt;
use wry::{WebViewBuilderExtUnix, WebViewExtUnix};

struct State {
    edit: TextEdit,
    submitted: String,
}

fn view(state: &State, _: &mut Cx<State>) -> El {
    let font = TextStyle::new(18., 500.);
    col()
        .w_full()
        .h_full()
        .padding(20.)
        .gap(13.)
        .fill(Color::WHITE)
        .child(text("Real Rune text field").font(font).color(Color::BLACK))
        .child(
            text_input(&state.edit, font)
                .key("rune-field")
                .single_line()
                .label("Rune field")
                .color(Color::BLACK)
                .h(38.)
                .w_full()
                .fill(Color::p3(0.85, 0.9, 1.))
                .on_edit(|s: &mut State| &mut s.edit)
                .on_submit(|s: &mut State, _| {
                    s.submitted = s.edit.text.clone();
                    println!("rune-submit={}", s.submitted);
                }),
        )
        .child(
            text(format!("Submitted: {}", state.submitted))
                .font(font)
                .color(Color::BLACK),
        )
}

unsafe extern "C" {
    fn pane_new(top: *mut c_void) -> *mut c_void;
    fn pane_destroy(pane: *mut c_void);
    fn pane_size(pane: *mut c_void, x: i32, y: i32, scale: i32);
    fn pane_display(pane: *mut c_void) -> *mut c_void;
    fn pane_surface(pane: *mut c_void) -> *mut c_void;
}

struct Native(NonNull<c_void>);
impl Drop for Native {
    fn drop(&mut self) {
        unsafe {
            pane_destroy(self.0.as_ptr());
        }
    }
}
struct GpuPane {
    surface: wgpu::Surface<'static>,
    native: Native,
    gpu: Gpu,
    renderer: Renderer,
    target: Option<Offscreen>,
    config: wgpu::SurfaceConfiguration,
    placement: Option<(i32, i32, i32)>,
}
impl GpuPane {
    fn new(window: &gtk::Window) -> Result<Self, Box<dyn std::error::Error>> {
        let top = window.window().ok_or("GTK toplevel has no GdkWindow")?;
        let native = Native(
            NonNull::new(unsafe { pane_new(top.as_ptr().cast()) }).ok_or("no GTK child surface")?,
        );
        let display =
            NonNull::new(unsafe { pane_display(native.0.as_ptr()) }).ok_or("no wl_display")?;
        let handle =
            NonNull::new(unsafe { pane_surface(native.0.as_ptr()) }).ok_or("no wl_surface")?;
        let instance = Gpu::instance();
        // The GTK window owns the display. GpuPane drops the swapchain before its child surface.
        let surface = unsafe {
            instance.create_surface_unsafe(wgpu::SurfaceTargetUnsafe::RawHandle {
                raw_display_handle: Some(RawDisplayHandle::Wayland(WaylandDisplayHandle::new(
                    display,
                ))),
                raw_window_handle: RawWindowHandle::Wayland(WaylandWindowHandle::new(handle)),
            })?
        };
        let gpu = Gpu::try_new(instance, Some(&surface))?;
        let caps = surface.get_capabilities(&gpu.adapter);
        if !caps.usages.contains(wgpu::TextureUsages::COPY_DST) {
            return Err("the swapchain does not support COPY_DST".into());
        }
        let mut config = surface
            .get_default_config(&gpu.adapter, 1, 1)
            .ok_or("unsupported GPU surface")?;
        config.usage |= wgpu::TextureUsages::COPY_DST;
        let format = config.format;
        let renderer = Renderer::try_new(&gpu.device, format)?;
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
        })
    }

    fn draw(&mut self, rt: &mut Runtime<State>, widget: &gtk::DrawingArea) {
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
            .is_some_and(|t| (t.width, t.height) == (width, height))
        {
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.gpu.device, &self.config);
            self.target = Some(Offscreen::with_format(
                &self.gpu.device,
                width,
                height,
                self.config.format,
            ));
            println!("gpu-size={width}x{height} scale={scale}");
        }
        let frame = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(frame)
            | wgpu::CurrentSurfaceTexture::Suboptimal(frame) => frame,
            result => {
                eprintln!("gpu-frame unavailable: {result:?}");
                return;
            }
        };
        let target = self.target.as_ref().unwrap();
        self.renderer
            .render_runtime_to_offscreen(&self.gpu.device, &self.gpu.queue, target, rt);
        let mut encoder = self.gpu.device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_texture(
            target.view.texture().as_image_copy(),
            frame.texture.as_image_copy(),
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        self.gpu.queue.submit([encoder.finish()]);
        self.gpu.queue.present(frame);
    }
}

struct Pane {
    rt: Runtime<State>,
    native: Option<GpuPane>,
    last_frame: Instant,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::args()
        .nth(1)
        .ok_or("missing loopback fixture URL")?;
    let address = url
        .strip_prefix("http://")
        .and_then(|s| s.split_once('/'))
        .and_then(|(address, _)| address.parse::<SocketAddrV4>().ok())
        .filter(|address| address.ip().is_loopback() && address.port() != 0)
        .ok_or("expected http://127.0.0.1:<port>/<fixture>")?;
    let origin = format!("http://{address}/");
    let profile =
        PathBuf::from(std::env::var_os("TOT_RUNE_BROWSER_DATA").ok_or("missing fixture profile")?);
    std::fs::create_dir(&profile)?;
    gtk::init()?;
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title("Rune GTK GPU subsurface fixture");
    window.set_default_size(900, 600);
    let panes = gtk::Box::new(gtk::Orientation::Horizontal, 0);
    window.add(&panes);
    let rune = gtk::DrawingArea::new();
    rune.set_size_request(310, -1);
    rune.set_can_focus(true);
    rune.add_events(
        gdk::EventMask::BUTTON_PRESS_MASK
            | gdk::EventMask::BUTTON_RELEASE_MASK
            | gdk::EventMask::FOCUS_CHANGE_MASK,
    );
    panes.pack_start(&rune, false, true, 0);
    let browser = gtk::Box::new(gtk::Orientation::Vertical, 0);
    panes.pack_start(&browser, true, true, 0);
    let mut context = wry::WebContext::new(Some(profile));
    let page = wry::WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&url)
        .with_devtools(false)
        .with_navigation_handler(move |url| url.starts_with(&origin))
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .build_gtk(&browser)?;
    page.webview().connect_permission_request(|_, request| {
        use webkit2gtk::PermissionRequestExt;
        request.deny();
        true
    });

    let pane = Rc::new(RefCell::new(Pane {
        rt: Runtime::new(
            State {
                edit: TextEdit::new(""),
                submitted: String::new(),
            },
            view,
            (310., 600.),
            Env::new(false, 1.),
        ),
        native: None,
        last_frame: Instant::now(),
    }));
    {
        let pane = pane.clone();
        rune.connect_draw(move |widget, _| {
            let mut pane = pane.borrow_mut();
            let Pane {
                rt,
                native,
                last_frame,
            } = &mut *pane;
            let a = widget.allocation();
            let scale = widget.scale_factor().max(1);
            rt.set_viewport((a.width() as f32, a.height() as f32), scale as f32);
            let now = Instant::now();
            rt.frame(now.duration_since(*last_frame).as_secs_f64());
            *last_frame = now;
            if let Some(native) = native {
                native.draw(rt, widget);
            }
            glib::Propagation::Stop
        });
    }
    {
        let pane = pane.clone();
        rune.connect_button_press_event(move |widget, event| {
            widget.grab_focus();
            let (x, y) = event.position();
            pane.borrow_mut().rt.pointer_down(x as f32, y as f32);
            widget.queue_draw();
            glib::Propagation::Stop
        });
    }
    {
        let pane = pane.clone();
        rune.connect_button_release_event(move |widget, event| {
            let (x, y) = event.position();
            pane.borrow_mut().rt.pointer_up(x as f32, y as f32);
            widget.queue_draw();
            glib::Propagation::Stop
        });
    }
    {
        let pane = pane.clone();
        rune.connect_has_focus_notify(move |widget| {
            println!("rune-focus={}", widget.has_focus());
            pane.borrow_mut().rt.window_focus(widget.has_focus());
            widget.queue_draw();
        });
    }
    let key_pane = pane.clone();
    rune.connect_key_press_event(move |widget, event| {
        if event.state().intersects(
            gdk::ModifierType::CONTROL_MASK
                | gdk::ModifierType::MOD1_MASK
                | gdk::ModifierType::SUPER_MASK,
        ) {
            return glib::Propagation::Proceed;
        }
        let k = event.keyval();
        let key = if k == gdk::keys::constants::Return {
            Key::Enter
        } else if let Some(c) = k.to_unicode().filter(|c| !c.is_control()) {
            Key::Text(c.to_string())
        } else {
            return glib::Propagation::Proceed;
        };
        key_pane.borrow_mut().rt.key(KeyEvent {
            key,
            mods: Mods::default(),
        });
        widget.queue_draw();
        glib::Propagation::Stop
    });
    {
        let pane = pane.clone();
        window.connect_delete_event(move |_, _| {
            pane.borrow_mut().native = None;
            glib::Propagation::Proceed
        });
    }
    window.connect_destroy(|_| gtk::main_quit());
    window.show_all();
    let native = GpuPane::new(&window)?;
    pane.borrow_mut().native = Some(native);
    rune.queue_draw();
    gtk::main();
    Ok(())
}
