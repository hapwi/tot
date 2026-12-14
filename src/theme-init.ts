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
  // light sidebar, dark canvas and dark sidebar.
  const palettes: Record<string, string[]> = {
    "tot-bot": [
      "oklch(0.973146 0 0)",
      "oklch(0.952131 0 0)",
      "oklch(0.191251 0 0)",
      "oklch(0.22645 0 0)",
    ],
    "t3-code": ["#fcfcfc", "#fafafa", "oklch(0 0 0)", "oklch(0 0 0)"],
    "t3-chat": [
      "oklch(0.982446 0.010114 325.653)",
      "#f2eaf2",
      "oklch(0.22813 0.020366 307.469)",
      "#211c25",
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
  // Phones paint the conversation canvas; wider windows paint the sidebar frame.
  const phone = matchMedia("(max-width: 639px)").matches;
  const background = palettes[palette][(dark ? 2 : 0) + (phone ? 0 : 1)];
  document.documentElement.style.backgroundColor = background;
  // Kept in step with src/shared/companion.ts by test/companion-contract.test.ts.
  const colors = "blue sky teal green violet plum rose coral orange amber silver graphite".split(
    " ",
  );
  const color = colors.includes(String(look.color)) ? String(look.color) : "blue";
  document.documentElement.dataset.totColor = color;
  const preload = document.createElement("link");
  preload.rel = "preload";
  preload.as = "image";
  preload.href = "/assets/tot-marble.png";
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
