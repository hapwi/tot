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
  // T3 Soft: phones paint the conversation canvas; wider windows paint the sidebar frame.
  const phone = matchMedia("(max-width: 639px)").matches;
  const background = dark ? (phone ? "#141414" : "#1c1c1c") : phone ? "#f6f6f6" : "#efefef";
  document.documentElement.style.backgroundColor = background;
  // Kept in step with src/shared/companion.ts by test/companion-contract.test.ts.
  const colors = "blue sky teal green violet plum rose coral orange amber silver graphite".split(
    " ",
  );
  const bodies: Record<string, string> = {
    pebble: "tot-pebble-body-v2.webp",
    bloom: "tot-loop-body-v2.webp",
    drop: "tot-drop-body-v2.webp",
    seed: "tot-seed-body-v3.png",
    cushion: "tot-cushion-body-v3.png",
    sprout: "tot-sprout-body-v3.png",
    comet: "tot-comet-body-v3.png",
    fold: "tot-fold-body-v3.png",
    bean: "tot-bean-body-v3.png",
  };
  const color = colors.includes(String(look.color)) ? String(look.color) : "blue";
  document.documentElement.dataset.totColor = color;
  // Fetch the header companion before the app boots so it appears whole, not painted in.
  const body = Object.hasOwn(bodies, String(look.appearance))
    ? bodies[String(look.appearance)]
    : bodies.pebble;
  const preload = document.createElement("link");
  preload.rel = "preload";
  preload.as = "image";
  preload.href = `/assets/${body}`;
  document.head.append(preload);
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    meta.removeAttribute("media");
    meta.setAttribute("content", background);
  });
  document
    .querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    ?.setAttribute("content", dark ? "black-translucent" : "default");
  document
    .querySelector('link[rel="manifest"]')
    ?.setAttribute("href", dark ? "/manifest.webmanifest" : "/manifest-light.webmanifest");
}
