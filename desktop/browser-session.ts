import type { WebContentsView } from "electron";
import type { ColorScheme } from "../web/src/lib/workbench-bridge.ts";

/** One device-local login profile; automation also works while a pane is covered. */
export const BROWSER_SESSION_PREFERENCES = {
  partition: "persist:tot-project-preview",
  backgroundThrottling: false,
  // A page navigation must not move native keyboard focus away from the user’s editor.
  focusOnNavigation: false,
} as const;

/** Keep the guest's media query and its blank loading canvas in the same appearance. */
export async function applyBrowserAppearance(
  view: WebContentsView,
  preference: ColorScheme,
  systemDark: boolean,
) {
  const dark = preference === "dark" || (preference === "system" && systemDark);
  view.setBackgroundColor(dark ? "#1c1c1c" : "#ffffff");
  const control = view.webContents.debugger;
  if (!control.isAttached()) control.attach("1.3");
  await control.sendCommand("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }],
  });
}
