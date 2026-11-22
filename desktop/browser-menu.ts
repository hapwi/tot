import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { BrowserMenuAction, PreviewTab } from "../web/src/lib/workbench-bridge.ts";

export function openBrowserMenu(
  window: BrowserWindow,
  tab: PreviewTab & { adBlocking?: boolean },
  point: { x: number; y: number },
): Promise<BrowserMenuAction | null> {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return Promise.resolve(null);
  const [width, height] = window.getContentSize();
  const zoom = window.webContents.getZoomFactor();
  const x = Math.round(Math.max(0, Math.min(width, point.x * zoom)));
  const y = Math.round(Math.max(0, Math.min(height, point.y * zoom)));
  const web = /^https?:\/\//i.test(tab.url);
  const locked = tab.controlledBy === "tot";
  return new Promise((resolve) => {
    let selected: BrowserMenuAction | null = null;
    const action = (
      label: string,
      id: BrowserMenuAction,
      options?: MenuItemConstructorOptions,
    ): MenuItemConstructorOptions => ({
      label,
      click: () => {
        selected = id;
      },
      ...options,
    });
    const separator = { type: "separator" as const };
    const floating = tab.floatingPage || tab.videoPictureInPicture;
    const items: MenuItemConstructorOptions[] = [
      ...(/^https:/i.test(tab.url) && !locked
        ? [action(tab.privateLogin ? "Saved passwords…" : "Sign in privately…", "passwords")]
        : []),
      ...(web && tab.adBlocking !== undefined
        ? [
            action("Block ads and trackers on this site", "adBlocking", {
              type: "checkbox",
              checked: tab.adBlocking,
            }),
          ]
        : []),
      ...(web && !locked
        ? floating
          ? [action("Return to tab", "pip")]
          : [
              ...(!tab.privateLogin ? [action("Picture-in-picture", "pip")] : []),
              action("Float page", "page"),
              ...(!tab.privateLogin ? [action("Float video feed", "feed")] : []),
            ]
        : []),
      action(tab.viewport ? "Hide device toolbar" : "Show device toolbar", "device", {
        enabled: !locked,
      }),
      separator,
      action("Hard reload", "hardReload", { enabled: !locked }),
      action("Developer tools", "devtools"),
      separator,
      { label: `Zoom · ${Math.round((tab.zoomFactor ?? 1) * 100)}%`, enabled: false },
      action("Zoom in", "zoomIn", { enabled: !locked }),
      action("Zoom out", "zoomOut", { enabled: !locked }),
      action("Reset zoom", "zoomReset", { enabled: !locked }),
      separator,
      { label: "Appearance", enabled: false },
      ...(["system", "light", "dark"] as const).map((color) =>
        action(color[0]!.toUpperCase() + color.slice(1), color, {
          type: "radio",
          checked: (tab.colorScheme ?? "system") === color,
          enabled: !locked,
        }),
      ),
      separator,
      action("Clear site cookies", "cookies", { enabled: web && !locked }),
      action("Clear site cache", "cache", { enabled: web && !locked }),
    ];
    Menu.buildFromTemplate(items).popup({ window, x, y, callback: () => resolve(selected) });
  });
}
