import type { BrowserWindowConstructorOptions } from "electron";

// T3's macOS treatment: no gray title bar, traffic lights centered on the floating header row.
// Tot's header controls are 28px tall at 12px from the top, so their center is 26px;
// native buttons are 14px tall and do not scale with page zoom.
const HEADER_ROW_CENTER = 26;
const WINDOW_BUTTON_RADIUS = 7;

export function windowChrome(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  if (platform !== "darwin") return {};
  return {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: HEADER_ROW_CENTER - WINDOW_BUTTON_RADIUS },
  };
}

/**
 * Injected by the desktop shell, not shipped in the web bundle, so a host-served interface that
 * predates this window style still clears the traffic lights and keeps a drag area. It relies only
 * on the shell header and the sidebar's data attributes, unchanged since 0.4.0-alpha.10.
 */
export const macWindowChromeCss = `
header.pointer-events-none,
[data-slot="sidebar-inner"] > [data-sidebar="header"] {
  -webkit-app-region: drag;
}
header.pointer-events-none :is(button, a, input, select, textarea, [role="button"], [tabindex]),
[data-slot="sidebar-inner"] > [data-sidebar="header"] :is(button, a, input, select, textarea, [role="button"], [tabindex]) {
  -webkit-app-region: no-drag;
}
:root:not(:has([data-slot="sidebar"][data-state="expanded"])) header.pointer-events-none {
  padding-left: 80px;
}
[data-slot="sidebar-inner"] > [data-sidebar="header"],
[data-slot="sidebar"][data-mobile="true"] {
  padding-top: 2.25rem;
}
[data-slot="sidebar"][data-mobile="true"] > :last-child {
  top: 3.75rem;
}
`;
