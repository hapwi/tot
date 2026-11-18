// Classic same-origin script runs before the app stylesheet without weakening CSP.
{
  let look: {
    theme?: unknown;
    palette?: unknown;
    lightPalette?: unknown;
    darkPalette?: unknown;
    color?: unknown;
    appearance?: unknown;
  } = {};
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
  // Kept in step with src/shared/app-themes.ts by test/app-themes.test.ts: each theme's light canvas,
  // light sidebar, dark canvas and dark sidebar. Tot Bot has no rule in themes.css.
  const palettes: Record<string, string[]> = {
    "tot-bot": ["#fafafa", "#f5f5f5", "#1c1c1c", "#1c1c1c"],
    "t3-code": ["#fcfcfc", "#fafafa", "#0a0a0a", "#000000"],
    "t3-chat": [
      "oklch(0.982446 0.010114 325.653)",
      "oklch(0.928886 0.031178 322.592)",
      "oklch(0.22813 0.020366 307.469)",
      "oklch(0.185778 0.019368 322.159)",
    ],
    grove: [
      "oklch(0.972369 0.005497 157.15)",
      "oklch(0.936464 0.014601 163.554)",
      "oklch(0.260865 0.02152 162.75)",
      "oklch(0.309925 0.032827 160.944)",
    ],
    ocean: [
      "oklch(0.974199 0.002856 241.597)",
      "oklch(0.939254 0.01193 241.729)",
      "oklch(0.242641 0.024125 250.573)",
      "oklch(0.290387 0.032043 247.274)",
    ],
    ember: [
      "oklch(0.976527 0.002685 60.725)",
      "oklch(0.942267 0.01151 50.785)",
      "oklch(0.245899 0.019144 42.044)",
      "oklch(0.293349 0.029554 46.882)",
    ],
    iris: [
      "oklch(0.976531 0.003855 303.226)",
      "oklch(0.941387 0.014687 300.474)",
      "oklch(0.225975 0.031062 293.741)",
      "oklch(0.266743 0.044689 294.138)",
    ],
  };
  // Light and dark are chosen independently; earlier builds saved one palette for both.
  const known = (value: unknown) => Object.hasOwn(palettes, String(value));
  const both = known(look.palette) ? String(look.palette) : "tot-bot";
  const light = known(look.lightPalette) ? String(look.lightPalette) : both;
  const darkPalette = known(look.darkPalette) ? String(look.darkPalette) : both;
  document.documentElement.dataset.totLightTheme = light;
  document.documentElement.dataset.totDarkTheme = darkPalette;
  const palette = dark ? darkPalette : light;
  // T3 Soft: phones paint the conversation canvas; wider windows paint the sidebar frame.
  const phone = matchMedia("(max-width: 639px)").matches;
  const background = palettes[palette][(dark ? 2 : 0) + (phone ? 0 : 1)];
  document.documentElement.style.backgroundColor = background;
  // Kept in step with src/shared/companion.ts by test/companion-contract.test.ts.
  const colors = "blue sky teal green violet plum rose coral orange amber silver graphite".split(
    " ",
  );
  const bodies: Record<string, string> = {
    pebble: "tot-pebble-body-v2.webp",
    bloom: "tot-loop-body-v2.webp",
    drop: "tot-drop-body-v2.webp",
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
