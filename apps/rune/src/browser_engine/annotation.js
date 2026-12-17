// Used only after a user chooses a browser annotation tool. No DOM contents, field values,
// selector data, storage, or messages are sent back from the page. Marks are visible pixels.
(() => {
  const key = "__tot_browser_annotation__";
  const mode = MODE;
  let state = window[key];
  if (mode === "off") {
    state?.dispose?.();
    delete window[key];
    return;
  }
  if (state?.host?.isConnected) {
    if (mode === "clear") {
      state.marks.length = 0;
      state.reset();
    } else {
      state.setMode(mode);
    }
    return;
  }
  if (mode === "clear" || !document.documentElement) return;
  state?.dispose?.();
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block;pointer-events:none";
  host.attachShadow({mode:"closed"}).append(canvas);
  document.documentElement.append(host);
  const ctx = canvas.getContext("2d");
  // Marks are kept in document coordinates so they stay on their content while the page scrolls.
  const marks = [];
  let draft = null;
  let hover = null;
  let pointer = null;
  const point = e => [e.clientX + window.scrollX, e.clientY + window.scrollY];
  // Keep every stroke point, but redraw at most once per frame during a drag.
  // Clicks, completed marks and clear still paint synchronously for capture.
  let frame = null;
  const schedulePaint = () => { frame ??= requestAnimationFrame(paint); };
  const paint = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    const scale = Math.min(3, window.devicePixelRatio || 1);
    const width = Math.ceil(window.innerWidth * scale);
    const height = Math.ceil(window.innerHeight * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(scale, 0, 0, scale, -window.scrollX * scale, -window.scrollY * scale);
    ctx.clearRect(window.scrollX, window.scrollY, width / scale, height / scale);
    const all = marks.concat(draft ? [draft] : [], hover ? [hover] : []);
    for (const mark of all) {
      ctx.beginPath();
      ctx.lineWidth = mark === hover ? 2 : 3;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.setLineDash(mark === hover ? [6, 4] : []);
      ctx.strokeStyle = "#ef6b00";
      ctx.fillStyle = mark === hover ? "rgba(250,130,24,.08)" : "rgba(250,130,24,.17)";
      if (mark.rect) {
        const [x, y, w, h] = mark.rect;
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else {
        const [start, ...rest] = mark.points;
        ctx.moveTo(...start);
        for (const p of rest) ctx.lineTo(...p);
        ctx.stroke();
      }
    }
  };
  const cursor = () => { host.style.cursor = state.mode === "element" ? "pointer" : "crosshair"; };
  const elementAt = e => {
    // Hit test through the overlay without changing page styles on each move.
    const target = document.elementsFromPoint(e.clientX, e.clientY).find(node => node !== host);
    // The page root and body outline the whole viewport; they are never a useful mark.
    if (!target || target === document.documentElement || target === document.body) return null;
    const r = target.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? {rect:[r.x + window.scrollX, r.y + window.scrollY, r.width, r.height]} : null;
  };
  const reset = () => { draft = null; hover = null; pointer = null; paint(); };
  const listeners = [];
  const listen = (target, type, handler, options) => { target.addEventListener(type, handler, options); listeners.push([target, type, handler, options]); };
  const dispose = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    host.remove();
    for (const [target, type, handler, options] of listeners) target.removeEventListener(type, handler, options);
  };
  const setMode = next => { state.mode = next; reset(); cursor(); };
  state = { host, mode, marks, paint, reset, setMode, dispose };
  window[key] = state;
  cursor();
  const select = mark => { if (mark && marks.length < 32) marks.push(mark); };
  const meaningful = mark => mark && (mark.points ? mark.points.length > 1 : mark.rect[2] >= 4 && mark.rect[3] >= 4);
  const finish = commit => {
    const mark = draft;
    pointer = null;
    draft = null;
    if (commit && meaningful(mark)) select(mark);
    paint();
  };
  listen(host, "pointerdown", e => {
    if (!e.isTrusted || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // A release can be lost (outside the page, focus change); never let it block the next mark.
    if (pointer !== null) finish(true);
    if (state.mode === "element") {
      hover = null;
      select(elementAt(e));
      paint();
      return;
    }
    pointer = e.pointerId;
    try { host.setPointerCapture(e.pointerId); } catch {}
    const p = point(e);
    draft = state.mode === "draw" ? { points:[p] } : { start:p, rect:[p[0],p[1],0,0] };
    paint();
  });
  const updateDraft = e => {
    if (!e.isTrusted) return;
    if (state.mode === "element" && pointer === null) {
      const next = elementAt(e);
      if (next === hover || (next && hover && next.rect.every((v, i) => v === hover.rect[i]))) return;
      hover = next;
      schedulePaint();
      return;
    }
    if (e.pointerId !== pointer || !draft) return;
    const p = point(e);
    if (draft.points) {
      if (draft.points.length < 1200) draft.points.push(p);
    } else {
      const [x,y] = draft.start;
      draft.rect = [Math.min(x,p[0]),Math.min(y,p[1]),Math.abs(x-p[0]),Math.abs(y-p[1])];
    }
    schedulePaint();
  };
  listen(host, "pointermove", updateDraft);
  listen(host, "pointerup", e => {
    if (!e.isTrusted || e.pointerId !== pointer) return;
    // Chromium can coalesce the final move into the release on a fast drag.
    if (draft?.rect) updateDraft(e);
    finish(true);
  });
  listen(host, "pointercancel", e => { if (e.isTrusted && e.pointerId === pointer) finish(false); });
  listen(host, "lostpointercapture", e => { if (e.pointerId === pointer) finish(true); });
  listen(host, "pointerleave", () => { if (hover) { hover = null; paint(); } });
  // Keep page clicks, menus and text selection from acting while a tool is active.
  for (const type of ["click", "dblclick", "contextmenu", "mousedown", "mouseup"]) {
    listen(host, type, e => { e.preventDefault(); e.stopPropagation(); });
  }
  listen(window, "resize", paint);
  listen(window, "scroll", () => { hover = null; schedulePaint(); }, true);
  listen(window, "blur", () => { if (pointer !== null) finish(true); });
  paint();
})();
