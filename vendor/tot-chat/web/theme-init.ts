// The companion shell already resolved the user's palette before this frame loads.
// Keep native boot/error handling, but avoid a black flash before React can connect.
try {
  if (window.parent !== window && window.parent.location.origin === location.origin) {
    document.documentElement.dataset.totEmbedded = "true";
    const root = window.parent.document.documentElement;
    const palette = window.parent.getComputedStyle(root);
    const background = palette.getPropertyValue("--background").trim();
    const foreground = palette.getPropertyValue("--foreground").trim();
    document.documentElement.classList.toggle("dark", root.classList.contains("dark"));
    document.documentElement.style.backgroundColor = background;
    document.documentElement.style.setProperty("--boot-background", background);
    document.documentElement.style.setProperty("--boot-foreground", foreground);
    document.documentElement.dataset.themeSelected = "true";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", background);
  }
} catch {
  /* A standalone client retains its normal native boot theme. */
}
