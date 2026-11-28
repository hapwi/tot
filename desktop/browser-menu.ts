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
      ...(web && !locked
        ? floating
          ? [
              action(tab.floatingPage ? "Return page to tab" : "Return video to tab", "pip"),
              separator,
            ]
          : [
              action("Float page", "page"),
              ...(!tab.privateLogin ? [action("Video picture-in-picture", "pip")] : []),
              separator,
            ]
        : []),
      {
        label: `Zoom (${Math.round((tab.zoomFactor ?? 1) * 100)}%)`,
        enabled: !locked,
        submenu: [
          action("Zoom in", "zoomIn"),
          action("Zoom out", "zoomOut"),
          action("Reset zoom", "zoomReset"),
        ],
      },
      {
        label: "Appearance",
        enabled: !locked,
        submenu: (["system", "light", "dark"] as const).map((color) =>
          action(color[0]!.toUpperCase() + color.slice(1), color, {
            type: "radio",
            checked: (tab.colorScheme ?? "system") === color,
          }),
        ),
      },
      separator,
      ...(/^https:/i.test(tab.url) && !locked
        ? [action(tab.privateLogin ? "Saved passwords…" : "Sign in privately…", "passwords")]
        : []),
      ...(web && tab.adBlocking !== undefined
        ? [
            action("Block ads and trackers", "adBlocking", {
              type: "checkbox",
              checked: tab.adBlocking,
            }),
          ]
        : []),
      {
        label: "Site data",
        enabled: web && !locked,
        submenu: [action("Clear site cookies", "cookies"), action("Clear site cache", "cache")],
      },
      separator,
      {
        label: "Advanced",
        submenu: [
          action(tab.viewport ? "Hide device toolbar" : "Show device toolbar", "device", {
            enabled: !locked,
          }),
          action("Hard reload", "hardReload", { enabled: !locked }),
          action("Developer tools", "devtools"),
          ...(web && !locked && !floating && !tab.privateLogin
            ? [action("Float video feed", "feed")]
            : []),
        ],
      },
    ];
    Menu.buildFromTemplate(items).popup({ window, x, y, callback: () => resolve(selected) });
  });
}
