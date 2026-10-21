// Classic same-origin script runs before the app stylesheet without weakening CSP.
{
  let look: { theme?: unknown; color?: unknown; appearance?: unknown } = {};
  try {
    look = JSON.parse(localStorage.getItem("tot:look") || "{}") ?? {};
  } catch {
    /* Use the system theme when storage is unavailable. */
  }
  const dark =
    look.theme === "dark" ||
    (look.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  document.documentElement.style.backgroundColor = dark ? "#18191c" : "#f7f9fc";
  if (typeof look.color === "string" && ["blue", "violet", "green", "rose"].includes(look.color))
    document.documentElement.dataset.totColor = look.color;
  // Fetch the header companion before the app boots so it appears whole, not painted in.
  const art = { orbit: "knot", pebble: "pebble", bloom: "loop" }[String(look.appearance)] ?? "knot";
  const preload = document.createElement("link");
  preload.rel = "preload";
  preload.as = "image";
  preload.href = `/assets/tot-${art}-face.webp`;
  document.head.append(preload);
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    meta.removeAttribute("media");
    meta.setAttribute("content", dark ? "#18191c" : "#f7f9fc");
  });
  document
    .querySelector('link[rel="manifest"]')
    ?.setAttribute("href", dark ? "/manifest.webmanifest" : "/manifest-light.webmanifest");
}
