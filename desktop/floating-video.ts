import { BaseWindow, screen, WebContentsView, type BrowserWindow, type Rectangle } from "electron";

const toolbarHeight = 42;
const toolbarOrigin = "https://tot-floating-controls.invalid";
const actions = ["back", "forward", "reload", "tabs", "return"] as const;
export type FloatingBrowserAction = (typeof actions)[number];
const glyph = (path: string) =>
  `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
const link = (action: FloatingBrowserAction, label: string, path: string, text = "") =>
  `<a class="${action}" href="${toolbarOrigin}/${action}" title="${label}" aria-label="${label}"${action === "tabs" ? ' aria-haspopup="menu"' : ""}>${glyph(path)}${text ? `<span>${text}</span>` : ""}</a>`;

const controls = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; font: 12px system-ui; background: light-dark(#f5f5f5,#1c1c1c); color: light-dark(#222,#e5e5e5); }
  body { margin: 0; }
  nav { box-sizing: border-box; display: flex; align-items: center; gap: 3px; height: ${toolbarHeight}px; padding: 0 8px;
    border-bottom: 1px solid light-dark(#ddd,#363636); }
  a { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-width: 28px; height: 28px;
    flex-shrink: 0; border-radius: 7px; color: inherit; text-decoration: none; }
  a:hover { background: light-dark(#e6e6e6,#313131); }
  a:focus-visible { outline: 2px solid Highlight; outline-offset: -2px; }
  .title { flex: 1; min-width: 0; margin: 0 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tabs, .return { padding: 0 5px; }
  @media (max-width: 380px) { a > span { display: none; } }
</style>
<nav aria-label="Floating browser">
  ${link("back", "Back", "m15 18-6-6 6-6")}
  ${link("forward", "Forward", "m9 18 6-6-6-6")}
  ${link("reload", "Reload", "M20 7v5h-5 M20 12a8 8 0 1 0-2 5")}
  <span class="title"></span>
  ${link("tabs", "Switch tabs", "M8 5h8v12H8z M5 9v12h8", "Tabs")}
  ${link("return", "Return to tab", "M20 5v14H4 M15 9l-5 5 5 5", "Return")}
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
  const page = Boolean(onAction);
  const area = screen.getDisplayMatching(owner.getBounds()).workArea;
  const bounds = page
    ? {
        width: Math.max(1, Math.min(580, area.width - 32)),
        height: Math.max(1, Math.min(440, area.height - 62)),
      }
    : floatingVideoBounds(area, options.ratio);
  const player = new BaseWindow({
    title: page ? "Floating page" : "Video",
    ...bounds,
    minWidth: Math.min(bounds.width, page ? 300 : 220),
    minHeight: Math.min(bounds.height, 180),
    useContentSize: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    autoHideMenuBar: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    resizable: true,
    backgroundColor: "#1c1c1c",
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
  });
  const surface = player.contentView;
  let guest: { view: WebContentsView; returnToTab: () => void } | undefined;
  let toolbar: WebContentsView | undefined;
  let closed = false;
  let shown = false;
  let title = "";
  const updateTitle = () => {
    if (toolbar && !toolbar.webContents.isDestroyed())
      void toolbar.webContents
        .executeJavaScript(
          `(() => { const heading = document.querySelector('.title'); heading.textContent = heading.title = ${JSON.stringify(title)}; })()`,
        )
        .catch(() => {});
  };
  const layout = () => {
    const [width, height] = player.getContentSize();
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
  const close = () => {
    if (!player.isDestroyed()) player.close();
  };
  const dispose = () => {
    closed = true;
    owner.off("closed", close);
    player.off("resize", layout);
    if (toolbar && !toolbar.webContents.isDestroyed()) toolbar.webContents.close();
  };
  player.on("resize", layout);
  player.once("close", release);
  player.once("closed", dispose);
  owner.once("closed", close);
  try {
    player.setMenu(null);
    // The native frame is slightly larger than the content.
    const outer = player.getBounds();
    player.setPosition(
      area.x + Math.max(0, area.width - outer.width - 16),
      area.y + Math.max(0, area.height - outer.height - 16),
    );
    if (onAction) {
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
      surface.addChildView(toolbar);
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
    isFocused: () => player.isFocused(),
    setTitle(next: string) {
      title = next;
      updateTitle();
    },
    show(covered = false) {
      shown = true;
      if (!page || !covered) player.show();
    },
    setCovered(covered: boolean) {
      if (!page || !shown || player.isDestroyed()) return;
      if (covered) player.hide();
      else if (!player.isVisible()) player.showInactive();
    },
    attach(view: WebContentsView, returnToTab: () => void) {
      release();
      surface.addChildView(view);
      guest = { view, returnToTab };
      layout();
    },
  };
}
