import type { App, WebContents } from "electron";

// Electron can release a child view's webContents before the window's closed event.
export function closeViewContents(
  view: { webContents?: Pick<WebContents, "isDestroyed" | "close"> } | null,
) {
  const contents = view?.webContents;
  if (contents && !contents.isDestroyed()) contents.close();
}

// Closing the last window quits Tot only after the main window has opened. Before that,
// startup owns quitting: onboarding closes its own window before the host check creates
// the main window, so `window-all-closed` fires in between and must not end the app.
// Startup quits explicitly when onboarding is cancelled or the host cannot be opened.
export function desktopLifecycle(
  app: Pick<App, "on" | "quit">,
  shutdown?: {
    stop: () => Promise<void>;
    failed: (error: unknown) => void;
  },
) {
  let mainWindowOpened = false;
  let allowed = false;
  let stopping: Promise<void> | undefined;
  app.on("before-quit", (event) => {
    if (!shutdown || allowed) return;
    event.preventDefault();
    if (stopping) return;
    stopping = Promise.resolve()
      .then(() => shutdown.stop())
      .then(
        () => {
          allowed = true;
          app.quit();
        },
        (error) => {
          stopping = undefined;
          shutdown.failed(error);
        },
      );
  });
  app.on("window-all-closed", () => {
    if (mainWindowOpened) app.quit();
  });
  return {
    canCloseMainWindow() {
      return !shutdown || allowed;
    },
    mainWindowOpened() {
      mainWindowOpened = true;
    },
  };
}
