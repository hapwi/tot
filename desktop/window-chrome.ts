import type { BrowserWindowConstructorOptions } from "electron";

// Native buttons and web controls share the 52px row inside the inset pane.
const HEADER_ROW_HEIGHT = 52;
const WINDOW_BUTTON_RADIUS = 7;
const PANE_INSET = 8;
const PANE_CONTENT_INSET = PANE_INSET + 1;

export function macWindowButtonPosition(zoom = 1) {
  return {
    x: Math.round((16 + PANE_INSET) * zoom),
    y: Math.round((PANE_CONTENT_INSET + HEADER_ROW_HEIGHT / 2) * zoom - WINDOW_BUTTON_RADIUS),
  };
}

export function windowChrome(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  if (platform !== "darwin") return {};
  return {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: macWindowButtonPosition(),
  };
}

/**
 * Injected by the desktop shell, not shipped in the web bundle, so a host-served interface that
 * predates this window style still clears the traffic lights. Like T3, the main sidebar trigger
 * stays beside the lights whether the sidebar is expanded or collapsed.
 */
export const macWindowChromeCss = `
[data-slot="sidebar-inset"] {
  margin: 0;
  border-radius: 0;
}
/* A covering work area keeps the same inset and native-button clearance as the chat. */
.tot-workbench[data-overlay] [data-slot="workbench-header"] {
  height: ${HEADER_ROW_HEIGHT}px;
  padding-left: 84px;
  padding-top: var(--tot-safe-top, 0px);
  -webkit-app-region: drag;
}
.tot-workbench[data-mac-workbench-expanded] [data-slot="workbench-header"] {
  padding-left: 8px;
}
/* Electron 44 inherits app-region. Match T3's titlebar boundary: blank chrome can drag, but the
   covering work area's tabs, overflow controls and composer toggle must receive pointer input. */
.tot-workbench[data-overlay] [data-slot="workbench-header"] > * {
  -webkit-app-region: no-drag;
}
/* The chat header centers its controls in this row. Center the work area's tabs and buttons the
   same way, so the panel toggle and its neighbours stay put when the work area opens or closes. */
[data-slot="workbench-header"] > * {
  align-self: center;
  padding-top: 0;
}
[data-slot="workbench-header"] :is(button, a, input, select, textarea, [role="tablist"], [tabindex]) {
  -webkit-app-region: no-drag;
}
header.pointer-events-none {
  height: ${HEADER_ROW_HEIGHT}px;
  padding-top: 0;
  align-items: center;
}
/* The embedded chat draws its panel controls in the last 73px. End the drag region exactly there
   (a drag region would swallow their clicks) and keep the shell's usual 8px gap before them. */
header.pointer-events-none:has(> [data-native-panel-controls]) {
  right: 73px;
  padding-right: 8px;
}
header.pointer-events-none > [data-native-panel-controls] {
  margin-right: 0;
}
header.pointer-events-none,
[data-slot="sidebar-inner"] > [data-sidebar="header"] {
  -webkit-app-region: drag;
}
/* Native drag hit-testing ignores z-index. The covered shell/sidebar headers must stop
   contributing drag regions too; no-drag controls in a covering sibling cannot cancel them. */
body:has(.tot-workbench[data-overlay]) header.pointer-events-none,
body:has(.tot-workbench[data-overlay]) [data-slot="sidebar-inner"] > [data-sidebar="header"] {
  -webkit-app-region: no-drag;
}
header.pointer-events-none :is(button, a, input, select, textarea, [role="button"], [tabindex]),
[data-slot="sidebar-inner"] > [data-sidebar="header"] :is(button, a, input, select, textarea, [role="button"], [tabindex]) {
  -webkit-app-region: no-drag;
}
header.pointer-events-none > [data-slot="sidebar-trigger"] {
  position: fixed;
  left: 84px;
  top: ${HEADER_ROW_HEIGHT / 2}px;
  translate: 0 -50%;
}
@media (min-width: 768px) {
  [data-slot="sidebar-container"] {
    padding: 0;
  }
  [data-slot="sidebar-inner"] > [data-sidebar="header"] {
    padding-top: 0;
  }
  [data-slot="sidebar-inner"] > [data-sidebar="header"] > :first-child {
    height: ${HEADER_ROW_HEIGHT}px;
    flex-shrink: 0;
    padding-left: 120px;
    gap: 6px;
  }
}
[data-slot="sidebar"][data-mobile="true"] {
  padding-top: 2.25rem;
}
[data-slot="sidebar"][data-mobile="true"] > :last-child {
  top: 3.75rem;
}
`;
