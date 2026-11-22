import { BaseWindow, screen, WebContentsView, type BrowserWindow, type Rectangle } from "electron";

const toolbarHeight = 38;
const toolbarOrigin = "https://tot-floating-controls.invalid";
const actions = ["back", "forward", "reload", "tabs"] as const;
export type FloatingBrowserAction = (typeof actions)[number];
const controls = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; font: 13px system-ui; background: Canvas; color: CanvasText; }
  body { margin: 0; }
  nav { box-sizing: border-box; display: flex; align-items: center; gap: 3px; height: 38px; padding: 0 7px;
    border-bottom: 1px solid color-mix(in srgb, CanvasText 14%, transparent); }
  a { display: inline-grid; place-items: center; min-width: 28px; height: 28px; border-radius: 5px;
    color: inherit; text-decoration: none; }
  a:hover { background: color-mix(in srgb, CanvasText 11%, transparent); }
  a:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  .icon { font-size: 21px; line-height: 1; }
  .tabs { margin-inline-start: auto; padding: 0 9px; background: ButtonFace; }
</style>
<nav aria-label="Floating browser">
  <a class="icon" href="${toolbarOrigin}/back" title="Back" aria-label="Back">‹</a>
  <a class="icon" href="${toolbarOrigin}/forward" title="Forward" aria-label="Forward">›</a>
  <a class="icon" href="${toolbarOrigin}/reload" title="Reload" aria-label="Reload">↻</a>
  <a class="tabs" href="${toolbarOrigin}/tabs" aria-haspopup="menu">Tabs ▾</a>
</nav>`;

export function floatingVideoBounds(area: Rectangle, videoRatio: number): Rectangle {
  const margin = 16;
  const ratio = Math.min(2, Math.max(0.52, videoRatio > 0 ? videoRatio : 1));
  const height = Math.max(
    1,
    Math.floor(
      Math.min(
        ratio < 1 ? 584 : 340,
        area.height - margin * 2 - 30,
        (area.width - margin * 2) / ratio,
      ),
    ),
  );
  const width = Math.round(height * ratio);
  return {
    width,
    height,
    x: area.x + area.width - width - margin,
    y: area.y + area.height - height - margin,
  };
}

/** Reparent live guests so browsing and media continue in the same renderers. */
export function createFloatingBrowser(
  owner: BrowserWindow,
  options: { ratio: number; onAction?: (action: FloatingBrowserAction) => void },
) {
  const area = screen.getDisplayMatching(owner.getBounds()).workArea;
  const { width, height, x, y } = floatingVideoBounds(area, options.ratio);
  const onAction = options.onAction;
  const player = new BaseWindow({
    title: onAction ? "Floating browser" : "Video",
    x,
    y,
    width,
    height,
    useContentSize: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    backgroundColor: "#171717",
  });
  let guest: { view: WebContentsView; returnToTab: () => void } | undefined;
  let toolbar: WebContentsView | undefined;
  const layout = () => {
    const [width, height] = player.getContentSize();
    const top = toolbar ? toolbarHeight : 0;
    toolbar?.setBounds({ x: 0, y: 0, width, height: top });
    guest?.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  };
  const release = () => {
    const previous = guest;
    if (!previous) return;
    guest = undefined;
    player.contentView.removeChildView(previous.view);
    previous.returnToTab();
  };
  player.on("resize", layout);
  player.on("close", release);
  player.on("closed", () => toolbar?.webContents.close());
  try {
    // Content height excludes the real title bar, which must also fit on screen.
    const outer = player.getBounds();
    player.setPosition(
      area.x + area.width - outer.width - 16,
      area.y + area.height - outer.height - 16,
    );
    if (onAction) {
      toolbar = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
      const wc = toolbar.webContents;
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.on("will-navigate", (event) => {
        event.preventDefault();
        const action = actions.find((value) => event.url === `${toolbarOrigin}/${value}`);
        if (action && player.isFocused()) onAction(action);
      });
      player.contentView.addChildView(toolbar);
      void wc
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(controls)}`)
        .catch(() => {});
    }
  } catch (error) {
    player.close();
    throw error;
  }
  return {
    window: player,
    attach(view: WebContentsView, returnToTab: () => void) {
      release();
      player.contentView.addChildView(view);
      guest = { view, returnToTab };
      layout();
    },
  };
}
