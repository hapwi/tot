import type { App } from "electron";

// Closing the last window quits Tot only after the main window has opened. Before that,
// startup owns quitting: onboarding closes its own window before the host check creates
// the main window, so `window-all-closed` fires in between and must not end the app.
// Startup quits explicitly when onboarding is cancelled or the host cannot be opened.
export function desktopLifecycle(app: Pick<App, "on" | "quit">) {
  let mainWindowOpened = false;
  app.on("window-all-closed", () => {
    if (mainWindowOpened) app.quit();
  });
  return {
    mainWindowOpened() {
      mainWindowOpened = true;
    },
  };
}
