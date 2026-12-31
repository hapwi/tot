// This mode enlarges the original playing element in the same browser page.
// It does not capture or copy a video stream, or create a second browser session.
(() => {
  const key = "__tot_floating_video__";
  window[key]?.();
  const video = [...document.querySelectorAll("video")].find(v => !v.paused && !v.ended && v.readyState > 1);
  if (!video) return "play-video";
  const original = video.getBoundingClientRect();
  if (original.width < 16 || original.height < 16) return "unsupported";
  const values = {
    position: "fixed", inset: "0", margin: "0", padding: "0", border: "0",
    width: "100vw", height: "100vh", "min-width": "0", "min-height": "0",
    "max-width": "none", "max-height": "none", "z-index": "2147483647",
    transform: "none", "object-fit": "contain", "background-color": "black",
    "pointer-events": "auto", "border-radius": "0"
  };
  const controls = video.controls;
  const previous = [];
  for (const [name, value] of Object.entries(values)) {
    const old = [name, video.style.getPropertyValue(name), video.style.getPropertyPriority(name)];
    video.style.setProperty(name, value, "important");
    previous.push([...old, video.style.getPropertyValue(name)]);
  }
  video.controls = true;
  const restore = () => {
    for (const [name, value, priority, applied] of previous) {
      if (video.style.getPropertyValue(name) !== applied || video.style.getPropertyPriority(name) !== "important") continue;
      if (value) video.style.setProperty(name, value, priority); else video.style.removeProperty(name);
    }
    video.controls = controls;
    delete window[key];
  };
  window[key] = restore;
  const rect = video.getBoundingClientRect();
  if (Math.abs(rect.x) > 2 || Math.abs(rect.y) > 2 || Math.abs(rect.width - window.innerWidth) > 2 || Math.abs(rect.height - window.innerHeight) > 2) {
    restore();
    return "unsupported";
  }
  return "ready";
})();
