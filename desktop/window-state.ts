import { readFileSync, writeFileSync, renameSync } from "node:fs";
import type { BrowserWindow, Rectangle } from "electron";

export type WindowState = Rectangle & { maximized: boolean; fullscreen: boolean };
const validRect = (value: unknown): value is Rectangle => {
  if (!value || typeof value !== "object") return false;
  const rect = value as Rectangle;
  return (
    [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
    rect.width >= 360 &&
    rect.height >= 320 &&
    rect.width <= 32768 &&
    rect.height <= 32768
  );
};

export function readWindowState(file: string): WindowState | null {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as WindowState;
    return validRect(value) &&
      typeof value.maximized === "boolean" &&
      typeof value.fullscreen === "boolean"
      ? value
      : null;
  } catch {
    return null;
  }
}

/** Restore normal bounds, keeping the title bar reachable after a monitor is disconnected. */
export function initialWindowState(
  saved: WindowState | null,
  workAreas: readonly Rectangle[],
  primary: Rectangle,
): WindowState {
  const area = saved
    ? (workAreas.find(
        (area) =>
          saved.x < area.x + area.width &&
          saved.x + saved.width > area.x &&
          saved.y < area.y + area.height &&
          saved.y + saved.height > area.y,
      ) ?? primary)
    : primary;
  const width = Math.min(saved?.width ?? 1440, area.width);
  const height = Math.min(saved?.height ?? 960, area.height);
  return {
    x: saved
      ? Math.max(area.x, Math.min(saved.x, area.x + area.width - width))
      : Math.round(area.x + (area.width - width) / 2),
    y: saved
      ? Math.max(area.y, Math.min(saved.y, area.y + area.height - height))
      : Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    maximized: saved?.maximized ?? false,
    fullscreen: saved?.fullscreen ?? false,
  };
}

// Same normal-bounds/event approach as T3 Code DesktopWindow (MIT; vendor/t3/LICENSE).
export function rememberWindowState(window: BrowserWindow, file: string, initial: WindowState) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ready = false;
  let maximized = initial.maximized;
  const save = () => {
    clearTimeout(timer);
    if (!ready || window.isDestroyed()) return;
    const fullscreen = window.isFullScreen();
    if (!fullscreen && !window.isMinimized()) maximized = window.isMaximized();
    const bounds =
      window.isMaximized() || fullscreen || window.isMinimized()
        ? window.getNormalBounds()
        : window.getBounds();
    if (!validRect(bounds)) return;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify({ ...bounds, maximized, fullscreen }), {
        mode: 0o600,
      });
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.warn("Tot could not save its window position:", error);
    }
  };
  const schedule = () => {
    if (!ready) return;
    clearTimeout(timer);
    timer = setTimeout(save, 500);
  };
  const show = () => {
    if (ready || window.isDestroyed()) return;
    if (initial.maximized) window.maximize();
    if (initial.fullscreen) window.setFullScreen(true);
    window.show();
    ready = true;
  };
  window.once("ready-to-show", show);
  // Each event is registered by name so Electron's overloads type-check.
  window.on("move", schedule);
  window.on("resize", schedule);
  window.on("maximize", schedule);
  window.on("unmaximize", schedule);
  window.on("enter-full-screen", schedule);
  window.on("leave-full-screen", schedule);
  window.on("close", save);
  window.once("closed", () => clearTimeout(timer));
  return show;
}
