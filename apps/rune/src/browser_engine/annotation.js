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
      state.paint();
    } else {
      state.mode = mode;
    }
    return;
  }
  if (mode === "clear" || !document.documentElement) return;
  const host = document.createElement("div");
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:auto;touch-action:none;cursor:crosshair";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block;pointer-events:none";
  host.attachShadow({mode:"closed"}).append(canvas);
  document.documentElement.append(host);
  const ctx = canvas.getContext("2d");
  const marks = [];
  let draft = null;
  let pointer = null;
  const point = e => [e.clientX, e.clientY];
  const paint = () => {
    const scale = Math.min(3, window.devicePixelRatio || 1);
    const width = Math.ceil(window.innerWidth * scale);
    const height = Math.ceil(window.innerHeight * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width / scale, height / scale);
    const all = draft ? marks.concat(draft) : marks;
    for (const mark of all) {
      ctx.beginPath();
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#ef6b00";
      ctx.fillStyle = "rgba(250,130,24,.17)";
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
  const dispose = () => { host.remove(); window.removeEventListener("resize", paint); };
  state = { host, mode, marks, paint, dispose };
  window[key] = state;
  const select = (mark) => { if (marks.length < 32) marks.push(mark); paint(); };
  host.addEventListener("pointerdown", e => {
    if (!e.isTrusted || e.button !== 0 || pointer !== null) return;
    e.preventDefault();
    e.stopPropagation();
    if (state.mode === "element") {
      host.style.pointerEvents = "none";
      const target = document.elementFromPoint(e.clientX,e.clientY);
      host.style.pointerEvents = "auto";
      const r = target?.getBoundingClientRect();
      if (r) select({rect:[r.x, r.y, r.width, r.height]});
      return;
    }
    pointer = e.pointerId;
    host.setPointerCapture(e.pointerId);
    const p = point(e);
    draft = state.mode === "draw" ? { points:[p] } : { start:p, rect:[p[0],p[1],0,0] };
  });
  host.addEventListener("pointermove", e => {
    if (!e.isTrusted || e.pointerId !== pointer || !draft) return;
    const p = point(e);
    if (draft.points) {
      if (draft.points.length < 1200) draft.points.push(p);
    } else {
      const [x,y] = draft.start;
      draft.rect = [Math.min(x,p[0]),Math.min(y,p[1]),Math.abs(x-p[0]),Math.abs(y-p[1])];
    }
    paint();
  });
  const finish = e => {
    if (!e.isTrusted || e.pointerId !== pointer) return;
    const mark = draft;
    pointer = null;
    draft = null;
    if (e.type === "pointerup" && mark) select(mark); else paint();
  };
  host.addEventListener("pointerup", finish);
  host.addEventListener("pointercancel", finish);
  window.addEventListener("resize", paint);
  paint();
})();
