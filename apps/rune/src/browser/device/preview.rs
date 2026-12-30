//! Tab-local preview commands. A wait keeps one outstanding probe and checks
//! the original ownership revision again after every renderer response.
use super::*;

pub(super) fn viewport(input: &Value) -> Option<Viewport> {
    let args = input.as_object()?;
    match input["mode"].as_str()? {
        "fill" if args.len() == 1 => Some(Viewport::Fit),
        "freeform" if args.len() == 3 => dimensions(input),
        "preset" if args.len() == 2 + usize::from(args.contains_key("orientation")) => {
            let (w, h) = match input["preset"].as_str()? {
                "phone" | "iphone-12-pro" => (390, 844),
                "tablet" | "ipad-mini" => (768, 1024),
                "desktop" | "nest-hub-max" => (1280, 800),
                "iphone-se" => (375, 667),
                "iphone-xr" => (414, 896),
                "iphone-14-pro-max" => (430, 932),
                "pixel-7" | "samsung-galaxy-s20-ultra" => (412, 915),
                "samsung-galaxy-s8-plus" => (360, 740),
                "ipad-air" => (820, 1180),
                "ipad-pro" => (1024, 1366),
                "surface-pro-7" => (912, 1368),
                "surface-duo" => (540, 720),
                "galaxy-z-fold-5" => (344, 882),
                "asus-zenbook-fold" => (853, 1280),
                "samsung-galaxy-a51-71" => (412, 914),
                "nest-hub" => (1024, 600),
                _ => return None,
            };
            let landscape = match args.get("orientation") {
                None => w > h,
                Some(v) if v == "portrait" => false,
                Some(v) if v == "landscape" => true,
                _ => return None,
            };
            Some(if landscape == (w > h) { Viewport::Custom(w, h) } else { Viewport::Custom(h, w) })
        }
        _ => None,
    }
}

pub(super) fn dimensions(input: &Value) -> Option<Viewport> {
    let (w, h) = (input["width"].as_u64()?, input["height"].as_u64()?);
    ((240..=3840).contains(&w) && (240..=3840).contains(&h) && w * h <= 8_294_400)
        .then_some(Viewport::Custom(w as u16, h as u16))
}

pub(super) struct Wait {
    pub action: PageAction,
    pub next: Option<Instant>,
    pub url: String,
}

impl Browser {
    pub(super) fn resize_tab(&mut self, index: usize, viewport: Viewport) -> Value {
        let (width, height) = self.device_viewport(index, viewport);
        let tab = &mut self.tabs[index];
        tab.viewport = viewport;
        if let Some(binding) = tab.binding.as_mut() {
            binding.invalidate_observation();
        }
        let id = tab.id;
        self.send(Cmd::ParkSize { id, size: self.parked_viewport_size(width, height) });
        json!({"width":width, "height":height})
    }

    pub(super) fn dialog_info(&self, index: usize, data: &mut Value) {
        #[cfg(all(feature = "chromium", any(target_os = "linux", target_os = "macos")))]
        if let Some(tab) = self.tabs.get(index).filter(|t| t.bot_controlled() && t.shareable())
            && let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref())
            && let Some((key, value)) = engine.managed_prompt(tab.id)
        {
            data[key] = value;
        }
        #[cfg(not(all(feature = "chromium", any(target_os = "linux", target_os = "macos"))))]
        let _ = (index, data);
    }

    pub(super) fn respond_to_dialog(&mut self, index: usize, args: &Value) -> Value {
        #[cfg(all(feature = "chromium", any(target_os = "linux", target_os = "macos")))]
        if let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref())
            && engine.answer_managed_prompt(self.tabs[index].id, args)
        {
            self.tabs[index].binding.as_mut().unwrap().invalidate_observation();
            let mut data = self.device_status(index);
            data["answered"] = json!(true);
            return json!({"status":"acted", "data":data});
        }
        let _ = (index, args);
        fail("changed")
    }

    pub(super) fn poll_waits(&mut self, now: Instant) {
        for i in (0..self.device.pending.len()).rev() {
            let pending = &self.device.pending[i];
            let Some(wait) = &pending.wait else { continue };
            let Some(index) = self.tabs.iter().position(|t| {
                t.id == pending.id
                    && t.shareable()
                    && !t.floating
                    && t.binding.as_ref().is_some_and(|b| {
                        b.control == Control::Tot
                            && b.key == pending.key
                            && b.revision == pending.revision
                    })
            }) else {
                let pending = self.device.pending.swap_remove(i);
                reply(&pending.session, &pending.request_id, fail("changed"));
                continue;
            };
            if !pending.session.live() {
                self.device.pending.swap_remove(i);
                continue;
            }
            if now >= pending.deadline {
                let pending = self.device.pending.swap_remove(i);
                self.wait_result(index, &pending, false);
                continue;
            }
            if wait.next.is_none_or(|next| next > now) {
                continue;
            }
            let tab = &self.tabs[index];
            if tab.blank() || !self.opened.contains(&tab.id) || tab.error.is_some() {
                self.device.pending[i].wait.as_mut().unwrap().next =
                    Some(now + Duration::from_millis(100));
                continue;
            }
            let binding = tab.binding.as_ref().unwrap();
            let action = wait.action.clone().in_scope(binding.observation_scope);
            let guard = binding.command_guard(&pending.session);
            let wait = self.device.pending[i].wait.as_mut().unwrap();
            wait.next = None;
            let url = page_url(tab);
            wait.url.clone_from(&url);
            self.send(Cmd::DeviceAction {
                id: tab.id,
                request: self.device.pending[i].request,
                action,
                url,
                guard,
            });
        }
    }

    pub(super) fn wait_result(&self, index: usize, pending: &Pending, matched: bool) {
        let mut data = self.device_status(index);
        data["matched"] = json!(matched);
        data["timedOut"] = json!(!matched);
        reply(&pending.session, &pending.request_id, json!({"status":"acted","data":data}));
    }
}

#[test]
fn preview_viewports_validate_orientation_and_area() {
    let size = |args| viewport(&args).and_then(Viewport::dimensions);
    assert_eq!(
        size(json!({"mode":"preset","preset":"phone","orientation":"landscape"})),
        Some((844., 390.))
    );
    assert_eq!(
        size(json!({"mode":"preset","preset":"desktop","orientation":"portrait"})),
        Some((800., 1280.))
    );
    assert_eq!(size(json!({"mode":"freeform","width":3840,"height":2160})), Some((3840., 2160.)));
    assert!(viewport(&json!({"mode":"freeform","width":3840,"height":2161})).is_none());
    assert!(viewport(&json!({"mode":"preset","preset":"desktop","width":480})).is_none());
    assert!(viewport(&json!({"mode":"fill","width":1200})).is_none());
}
