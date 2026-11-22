import {
  BaseWindow,
  screen,
  View,
  WebContentsView,
  type BrowserWindow,
  type Rectangle,
} from "electron";

const toolbarHeight = 38;
const toolbarOrigin = "https://tot-floating-controls.invalid";
const actions = ["back", "forward", "reload", "tabs", "return"] as const;
export type FloatingBrowserAction = (typeof actions)[number];
const controls = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; font: 13px system-ui; background: Canvas; color: CanvasText; }
  body { margin: 0; }
  nav { box-sizing: border-box; display: flex; align-items: center; gap: 3px; height: 38px; padding: 0 7px;
    border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); }
  a { display: inline-grid; place-items: center; min-width: 28px; height: 28px; border-radius: 5px;
    color: inherit; text-decoration: none; }
  a:hover { background: color-mix(in srgb, CanvasText 11%, transparent); }
  a:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  .icon { font-size: 21px; line-height: 1; }
  .title { flex: 1; min-width: 0; margin: 0 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tabs { padding: 0 9px; background: ButtonFace; }
</style>
<nav aria-label="Floating browser">
  <a class="icon" href="${toolbarOrigin}/back" title="Back" aria-label="Back">‹</a>
  <a class="icon" href="${toolbarOrigin}/forward" title="Forward" aria-label="Forward">›</a>
  <a class="icon" href="${toolbarOrigin}/reload" title="Reload" aria-label="Reload">↻</a>
  <span class="title" aria-hidden="true"></span>
  <a class="tabs" href="${toolbarOrigin}/tabs" aria-haspopup="menu">Tabs ▾</a>
  <a class="icon" href="${toolbarOrigin}/return" title="Return to tab" aria-label="Return to tab">×</a>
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
  const onAction = options.onAction;
  const area = onAction ? undefined : screen.getDisplayMatching(owner.getBounds()).workArea;
  const player = area
    ? new BaseWindow({
        title: "Video",
        ...floatingVideoBounds(area, options.ratio),
        useContentSize: true,
        show: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        fullscreenable: false,
        minimizable: false,
        maximizable: false,
        backgroundColor: "#171717",
      })
    : owner;
  const panel = onAction ? new View() : undefined;
  const surface = panel ?? player.contentView;
  let guest: { view: WebContentsView; returnToTab: () => void } | undefined;
  let toolbar: WebContentsView | undefined;
  let closed = false;
  let title = "";
  const updateTitle = () => {
    if (toolbar && !toolbar.webContents.isDestroyed())
      void toolbar.webContents
        .executeJavaScript(
          `document.querySelector('.title').textContent = ${JSON.stringify(title)}`,
        )
        .catch(() => {});
  };
  const layout = () => {
    const [windowWidth, windowHeight] = player.getContentSize();
    const width = panel ? Math.min(530, windowWidth - 32) : windowWidth;
    const height = panel
      ? Math.min(410, windowHeight - 32, Math.round(width / options.ratio) + toolbarHeight)
      : windowHeight;
    panel?.setBounds({ x: windowWidth - width - 16, y: windowHeight - height - 16, width, height });
    toolbar?.setBounds({ x: 0, y: 0, width, height: toolbarHeight });
    const y = toolbar ? toolbarHeight : 0;
    guest?.view.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
  };
  const release = () => {
    const previous = guest;
    if (!previous) return;
    guest = undefined;
    surface.removeChildView(previous.view);
    previous.returnToTab();
  };
  const dispose = () => {
    if (closed) return;
    closed = true;
    player.off("resize", layout);
    player.off("closed", dispose);
    release();
    if (panel && !player.isDestroyed()) player.contentView.removeChildView(panel);
    if (toolbar && !toolbar.webContents.isDestroyed()) toolbar.webContents.close();
  };
  const close = () => {
    if (panel) dispose();
    else if (!player.isDestroyed()) player.close();
  };
  player.on("resize", layout);
  player.once("closed", dispose);
  if (!panel) player.once("close", release);
  try {
    // Content height excludes the real title bar, which must also fit on screen.
    if (area) {
      const outer = player.getBounds();
      player.setPosition(
        area.x + area.width - outer.width - 16,
        area.y + area.height - outer.height - 16,
      );
    }
    if (onAction && panel) {
      panel.setBorderRadius(12);
      panel.setBackgroundColor("#171717");
      panel.setVisible(false);
      owner.contentView.addChildView(panel);
      toolbar = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
      const wc = toolbar.webContents;
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.on("will-navigate", (event) => {
        event.preventDefault();
        const action = actions.find((value) => event.url === `${toolbarOrigin}/${value}`);
        if (action && player.isFocused()) {
          if (action === "return") close();
          else onAction(action);
        }
      });
      wc.on("did-finish-load", updateTitle);
      panel.addChildView(toolbar);
      void wc
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(controls)}`)
        .catch(() => {});
    }
  } catch (error) {
    close();
    throw error;
  }
  return {
    window: player,
    close,
    isDestroyed: () => closed || player.isDestroyed(),
    isFocused: () => player.isFocused() && (!panel || guest?.view.webContents.isFocused() === true),
    setTitle(next: string) {
      title = next;
      updateTitle();
    },
    show(covered = false) {
      if (panel) {
        owner.contentView.addChildView(panel);
        panel.setVisible(!covered);
      } else player.show();
    },
    setCovered(covered: boolean) {
      panel?.setVisible(!covered);
    },
    attach(view: WebContentsView, returnToTab: () => void) {
      release();
      surface.addChildView(view);
      guest = { view, returnToTab };
      layout();
    },
  };
}
