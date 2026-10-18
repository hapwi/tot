import { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog } from 'electron';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capturePage } from './capture.js';
import { serviceOrigin, browserUrl, trustedSender, previewBounds } from './guards.js';
import { serviceConnection } from './service-startup.js';

const directory = dirname(fileURLToPath(import.meta.url));
const origin = serviceOrigin(process.env.TOT_DESKTOP_SERVICE ?? 'http://127.0.0.1:4317');
app.setName('Tot');
if (process.platform === 'linux') app.setDesktopName('tot-desktop.desktop');
app.setPath('userData', join(app.getPath('appData'), 'tot-desktop'));
const locked = app.requestSingleInstanceLock();
let window;
const tabs = new Map();
let activeTabId = null;
let nextTabId = 0;
const snapshot = () => ({ platform: process.platform, nativePreview: true, automation: 'manual', tabs: [...tabs.values()].map(tab => ({ ...tab.state })), activeTabId });
const emit = () => { if (window && !window.isDestroyed()) window.webContents.send('tot:desktop-state', snapshot()); };
const hide = tab => { tab.view.setVisible(false); tab.attached = false; tab.view.webContents.setAudioMuted(true); };
function current(id) {
  const tab = tabs.get(id);
  if (!tab) throw new Error('This preview tab has closed.');
  return tab;
}
function activate(id) {
  for (const tab of tabs.values()) hide(tab);
  activeTabId = id;
  emit();
}
function sync(tab) {
  const wc = tab.view.webContents;
  if (wc.isDestroyed()) return;
  Object.assign(tab.state, { url: wc.getURL() || tab.state.url, title: wc.getTitle() || 'Preview', loading: wc.isLoading(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward() });
  emit();
}
async function navigate(tab, value) {
  const url = browserUrl(value, origin);
  tab.state.error = null; tab.state.url = url; tab.state.loading = true; emit();
  void tab.view.webContents.loadURL(url).catch(error => { if (!tab.view.webContents.isDestroyed() && error.code !== 'ERR_ABORTED') { tab.state.error = error.message; tab.state.loading = false; emit(); } });
}
async function refreshBinding() {
  const response = await fetch(`${origin}/api/workbench/capabilities`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('The local Tot service could not verify this project binding.');
  const capability = await response.json();
  for (const tab of tabs.values()) if (tab.environmentId !== capability.environmentId || !capability.authorizedProjectIds?.includes(tab.state.projectId)) tab.state.projectId = null;
  return capability;
}
async function create(input) {
  if (tabs.size >= 8) throw new Error('Close a preview tab before opening another (8 maximum).');
  const url = browserUrl(input?.url, origin);
  if (input?.projectId != null && (typeof input.projectId !== 'string' || input.projectId.length > 1000)) throw new Error('Invalid project identity.');
  const binding = input?.projectId ? await refreshBinding() : null;
  if (input?.projectId && !binding?.authorizedProjectIds?.includes(input.projectId)) throw new Error('This project is not authorized by the current Tot connection.');
  const id = `preview-${++nextTabId}`;
  const view = new WebContentsView({ webPreferences: { partition: 'persist:tot-project-preview', contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false } });
  const tab = { view, attached: false, environmentId: binding?.environmentId ?? null, state: { id, projectId: input.projectId ?? null, url, title: 'Preview', loading: true, canGoBack: false, canGoForward: false, error: null } };
  tabs.set(id, tab);
  view.setBackgroundColor('#202126');
  // Retain the guest's native surface while hidden; reparenting it on each pane
  // switch can leave a blank Wayland surface when the same guest returns.
  window.contentView.addChildView(view);
  view.setVisible(false);
  const wc = view.webContents;
  for (const event of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) wc.on(event, () => sync(tab));
  wc.on('will-navigate', (event, target) => { try { browserUrl(target, origin); } catch { event.preventDefault(); } });
  wc.on('will-redirect', (event, target) => { try { browserUrl(target, origin); } catch { event.preventDefault(); } });
  wc.setWindowOpenHandler(({ url: target }) => { try { void create({ url: target, projectId: tab.state.projectId }).catch(() => {}); } catch {} return { action: 'deny' }; });
  wc.on('did-fail-load', (_event, code, description, _url, mainFrame) => { if (mainFrame && code !== -3) { tab.state.error = description; tab.state.loading = false; emit(); } });
  wc.on('render-process-gone', () => { tab.state.error = 'The preview process stopped. Reload this tab.'; tab.state.loading = false; emit(); });
  activate(id); await navigate(tab, url); return snapshot();
}
async function command(input) {
  const tab = current(input?.tabId), wc = tab.view.webContents;
  switch (input?.type) {
    case 'activate': activate(tab.state.id); break;
    case 'navigate': await navigate(tab, input.url); break;
    case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
    case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
    case 'reload': tab.state.error = null; wc.reload(); break;
    case 'close': {
      hide(tab); window.contentView.removeChildView(tab.view); tabs.delete(tab.state.id); wc.close();
      if (activeTabId === tab.state.id) activeTabId = [...tabs.keys()].at(-1) ?? null;
      break;
    }
    default: throw new Error('Unknown preview action.');
  }
  emit(); return snapshot();
}
function bounds(input) {
  const tab = current(input?.tabId);
  if (typeof input.visible !== 'boolean') throw new Error('Invalid preview visibility.');
  const rectangle = previewBounds(input.bounds, window.getContentSize(), window.webContents.getZoomFactor());
  if (!input.visible || tab.state.id !== activeTabId || rectangle.width < 1 || rectangle.height < 1) { hide(tab); return; }
  tab.view.setBounds(rectangle);
  if (!tab.attached) { tab.view.setVisible(true); tab.attached = true; tab.view.webContents.invalidate(); }
  tab.view.webContents.setAudioMuted(false);
}
async function start() {
  const browserSession = session.fromPartition('persist:tot-project-preview');
  browserSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  browserSession.on('will-download', event => event.preventDefault());
  window = new BrowserWindow({ width: 1440, height: 960, minWidth: 360, minHeight: 320, title: 'Tot', autoHideMenuBar: true, backgroundColor: '#141517', icon: join(directory, 'icon.png'), webPreferences: { preload: join(directory, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
  window.webContents.setWindowOpenHandler(({ url }) => { try { void shell.openExternal(browserUrl(url)); } catch {} return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault(); try { void shell.openExternal(browserUrl(url)); } catch {}
  });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  ipcMain.handle('tot:desktop', async (event, { action, input } = {}) => {
    trustedSender(event, window.webContents, origin);
    switch (action) {
      case 'state': await refreshBinding().catch(() => { for (const tab of tabs.values()) tab.state.projectId = null; }); return snapshot();
      case 'create': return create(input);
      case 'command': return command(input);
      case 'bounds': return bounds(input);
      case 'capture': { const tab = current(input?.tabId); return { dataUrl: (await capturePage(tab.view.webContents, () => tabs.get(tab.state.id) === tab)).toDataURL(), url: tab.state.url, title: tab.state.title }; }
      case 'external': return shell.openExternal(browserUrl(input?.url));
      default: throw new Error('Unknown desktop action.');
    }
  });
  window.on('resize', () => {
    for (const tab of tabs.values()) if (tab.attached) tab.view.setBounds(previewBounds(tab.view.getBounds(), window.getContentSize()));
    emit();
  });
  window.on('closed', () => { for (const tab of tabs.values()) tab.view.webContents.close(); tabs.clear(); window = null; });
  const desktopWindow = window;
  const service = serviceConnection({ origin });
  let recovery = null, monitor;
  const watchService = () => {
    if (desktopWindow.isDestroyed()) return;
    monitor = setTimeout(async () => {
      try {
        if (await service.probe() === 'ready') { watchService(); return; }
      } catch {}
      void loadService();
    }, 5000);
  };
  const loadService = () => {
    if (recovery || desktopWindow.isDestroyed()) return recovery;
    clearTimeout(monitor);
    recovery = (async () => {
      while (!desktopWindow.isDestroyed()) {
        try {
          await service.connect();
          if (desktopWindow.isDestroyed()) return;
          await desktopWindow.loadURL(origin);
          watchService();
          return;
        } catch (error) {
          if (desktopWindow.isDestroyed()) return;
          const { response } = await dialog.showMessageBox(desktopWindow, { type: 'error', title: 'Tot could not connect', message: 'The local Tot service is unavailable.', detail: `${error.message}\n\nRetry after resolving the service or connection problem at ${origin}.`, buttons: ['Retry', 'Close Tot'], defaultId: 0, cancelId: 1 });
          if (response !== 0) { desktopWindow.close(); return; }
        }
      }
    })().finally(() => { recovery = null; });
    return recovery;
  };
  desktopWindow.on('closed', () => { clearTimeout(monitor); service.close(); });
  desktopWindow.webContents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
    if (mainFrame && code !== -3 && URL.canParse(url) && new URL(url).origin === origin) void loadService();
  });
  await loadService();
  if (!desktopWindow.isDestroyed() && process.env.TOT_DESKTOP_VERIFY_DIR) {
    const { verifyDesktop } = await import('./verify.js');
    await verifyDesktop({ window, tabs, create, command, bounds, snapshot, origin, directory: process.env.TOT_DESKTOP_VERIFY_DIR });
  }
}
if (!locked) app.quit();
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(start).catch(error => { console.error(error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
}
