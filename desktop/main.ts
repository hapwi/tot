import {
  BrowserPasskeys,
  configurePasskeys,
  installPasskeyAccountSelection,
  passkeyStatus,
  type PasskeyConfiguration,
} from "./browser-passkeys.ts";
import { macPasskeyBackend } from "./browser-passkey-mac.ts";
import { cancelBrowserAnnotation, pickBrowserAnnotation } from "./browser-annotation.ts";
import { videoPictureInPicture } from "./video-picture-in-picture.ts";
import type { PreviewAnnotationPayload } from "./browser-annotation-types.ts";
import { BROWSER_SESSION_PREFERENCES } from "./browser-session.ts";
import {
  AUTOMATION_VIEWPORT,
  browserViewport,
  applyBrowserViewport,
  waitForBrowserViewport,
} from "./browser-viewport.ts";
import { repairAppImageLauncher } from "./appimage-launcher.ts";
import { prepareAppImageUpdate } from "./appimage-prepare.ts";
import { homedir } from "node:os";
import type {
  DesktopSnapshot,
  BridgeCapability,
  PreviewBounds,
} from "../web/src/lib/workbench-bridge.ts";
import type { CreatePreview, DesktopCommand, DesktopRequest, NativePreview } from "./types.ts";
import {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  shell,
  dialog,
  Menu,
  safeStorage,
  screen,
  Tray,
  nativeImage,
} from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync } from "node:fs";
import { capturePage } from "./capture.ts";
import { serviceOrigin, browserUrl, trustedSender, previewBounds } from "./guards.ts";
import { serviceConnection, servicePage, serviceRecovery } from "./service-startup.ts";
import { createServiceScreen } from "./service-screen.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { savedConnection, chooseConnection } from "./connection.ts";
import { installBundledClient } from "./client-assets.ts";
import { DesktopUpdates } from "./updates.ts";
import { backgroundUpdateChecks } from "./update-checks.ts";
import { ImageMenu, imageSaveName } from "./image-menu.ts";
import {
  ReleaseDownloads,
  createDirectLinuxUpdater,
  createDirectMacUpdater,
  macDeveloperIdSigned,
} from "./release-download.ts";
import { downloadMacDelta } from "./mac-differential.ts";
import {
  consumeMacUpdateResult,
  macUpdateSupport,
  removeStaleMacUpdates,
  stageMacUpdate,
  startMacUpdateHelper,
  type StagedMacUpdate,
} from "./mac-update.ts";
import {
  setupLocalHost,
  startInstalledLocalHost,
  installedLocalHost,
  stopLocalHost,
  prepareLocalHostUpdate,
} from "./local-host.ts";
import {
  writeUpdateIntent,
  readUpdateIntent,
  clearUpdateIntent,
  matchesUpdateIntent,
} from "./update-intent.ts";
import { hostUpdateTransport, updateRemoteHost } from "./host-update-client.ts";
import { hostControllerPollMs } from "../src/update-timing.ts";
import { randomUUID } from "node:crypto";
import { DeviceBrowser } from "./device-browser.ts";
import type { DesktopBrowserKey } from "../src/shared/browser-transport.ts";
import { hostUpdateFeedback } from "./host-update-progress.ts";
import type { HostUpdateView } from "./host-update-client.ts";
import { hostUpdateAvailable } from "./host-startup.ts";
import { watchLocalHostUpdate } from "./host-updates.ts";
import { browserPermission, mainWindowPermission } from "./browser-permissions.ts";
import { downloadAllowed } from "./download-security.ts";
import { closeViewContents, desktopLifecycle } from "./lifecycle.ts";
import { macWindowChromeCss, windowChrome } from "./window-chrome.ts";
import { readWindowState, initialWindowState, rememberWindowState } from "./window-state.ts";
import {
  initializeBrowserStorage,
  linuxPasswordStore,
  storageCapability,
} from "./linux-secret-storage.ts";
import { discoverSources, publicSources, sourceRunning } from "./browser-import-sources.ts";
import { readSourceCookies } from "./browser-cookie-readers.ts";
import { BrowserCookieImport } from "./browser-import.ts";
import type {
  BrowserLoginStatus,
  BrowserLoginRequest,
  StorageCapability,
} from "./browser-login-types.ts";

let earlyStorageError = "";
if (process.platform === "linux") {
  try {
    const store = linuxPasswordStore(process.env, app.commandLine.getSwitchValue("password-store"));
    if (store) app.commandLine.appendSwitch("password-store", store);
  } catch {
    earlyStorageError =
      "Invalid Linux password-store override. Choose gnome-libsecret, kwallet, kwallet5 or kwallet6 with TOT_LINUX_PASSWORD_STORE, then reopen Tot. Plaintext storage is disabled.";
    app.commandLine.appendSwitch("password-store", "gnome-libsecret");
  }
}
let passkeyConfiguration: PasskeyConfiguration = {};
const browserPasskeys = new BrowserPasskeys(macPasskeyBackend);
let browserStorage: StorageCapability = {
  status: "unavailable",
  backend: "unknown",
  message: "Protected browser storage has not initialized.",
};
const cookieImport = new BrowserCookieImport({
  discover: () => discoverSources(homedir(), process.platform, process.env),
  read: (source, profile, signal) => readSourceCookies(source, profile, process.platform, signal),
  running: sourceRunning,
  storage: () => browserStorage,
  target: () => session.fromPartition(BROWSER_SESSION_PREFERENCES.partition).cookies,
  confirm: async (source, profile) => {
    if (!window || window.isDestroyed()) return false;
    const result = await dialog.showMessageBox(window, {
      type: "question",
      message: "Import browser sessions into Tot on this device?",
      detail: `Copy cookies from ${source} (${profile}) into Tot's shared local browser profile. Existing cookies with the same site, name and path will be replaced. Later browser changes stay separate. The operating system may ask you to unlock or allow cookie-key access. Passwords and passkeys are not copied.`,
      buttons: ["Cancel", "Import cookies"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return result.response === 1;
  },
});
const browserLoginStatus = (): BrowserLoginStatus => ({
  profile: "Tot on this device",
  partition: BROWSER_SESSION_PREFERENCES.partition,
  storage: browserStorage,
  passkeys: passkeyStatus(process.platform, passkeyConfiguration),
  import: cookieImport.state,
});

async function browserLogin(input: BrowserLoginRequest) {
  if (!input || typeof input !== "object") throw new Error("Invalid browser login request.");
  switch (input.type) {
    case "status":
      return browserLoginStatus();
    case "sources":
      return publicSources(await discoverSources(homedir(), process.platform, process.env));
    case "import":
      return cookieImport.start(input.sourceId, input.profileId, input.operationId);
    case "cancel":
      return cookieImport.cancel(input.operationId);
    case "safari-permission":
      if (process.platform === "darwin")
        await shell.openExternal(
          "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        );
      return;
    default:
      throw new Error("Invalid browser login request.");
  }
}

const directory = dirname(fileURLToPath(import.meta.url));
let origin: string;
let hostingHere = false;
let fetchHost: typeof fetch = fetch;
const developmentOrigin =
  !app.isPackaged && process.env.TOT_DESKTOP_DEV_URL
    ? serviceOrigin(process.env.TOT_DESKTOP_DEV_URL)
    : null;
if (developmentOrigin) {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(developmentOrigin))
    throw new Error("The development interface must use an explicit local HTTP port.");
  process.env.TOT_DESKTOP_SERVICE = developmentOrigin;
}
app.setName(developmentOrigin ? "Dev Tot" : "Tot");
if (process.platform === "linux") app.setDesktopName("tot-desktop.desktop");
const userData = join(
  app.getPath("appData"),
  developmentOrigin ? "tot-desktop-development" : "tot-desktop",
);
mkdirSync(userData, { recursive: true, mode: 0o700 });
app.setPath("userData", userData);
const locked = app.requestSingleInstanceLock();
const lifecycle = desktopLifecycle(app, {
  stop: stopLocalHost,
  failed: (error) =>
    dialog.showErrorBox(
      "Tot could not finish shutting down",
      `${error instanceof Error ? error.message : String(error)}\nTry quitting Tot again. Your conversation is saved.`,
    ),
});
let window: BrowserWindow | null;
let composerView: WebContentsView | null = null;
let connectionScreen: ReturnType<typeof createServiceScreen> | null = null;
let composerRequested = false;
let miniChatShortcutEnabled = false;
let composerRect = { x: 0, y: 0, width: 0, height: 0 };
const annotationQueue = new Map<number, PreviewAnnotationPayload[]>();
function interceptWorkbenchTabShortcut(event: Electron.Event, input: Electron.Input) {
  const key = input.key.toLowerCase();
  if (input.type !== "keyDown" || input.alt || input.shift || !(input.meta || input.control))
    return false;
  const miniModifier =
    process.platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  const shortcut =
    key === "m" && miniModifier
      ? "toggle-mini-chat"
      : key === "w"
        ? "close-tab"
        : key === "t"
          ? "new-browser-tab"
          : null;
  if (!shortcut || (shortcut === "toggle-mini-chat" && !miniChatShortcutEnabled)) return false;
  event.preventDefault();
  if (window && !window.isDestroyed() && !(input.isAutoRepeat && shortcut !== "close-tab")) {
    if (shortcut === "new-browser-tab" || shortcut === "toggle-mini-chat")
      window.webContents.focus();
    window.webContents.send("tot:workbench-shortcut", shortcut);
  }
  return true;
}
function syncComposerOverlay() {
  if (!window || window.isDestroyed() || !composerView?.webContents || composerView.webContents.isDestroyed())
    return;
  const visible = composerRequested && !connectionScreen?.visible;
  if (visible) {
    const size = window.getContentSize();
    const next = previewBounds(composerRect, size, window.webContents.getZoomFactor());
    const previous = composerView.getBounds();
    if (
      next.x !== previous.x ||
      next.y !== previous.y ||
      next.width !== previous.width ||
      next.height !== previous.height
    )
      composerView.setBounds(next);
    if (window.contentView.children.at(-1) !== composerView)
      window.contentView.addChildView(composerView);
  }
  if (composerView.getVisible() !== visible) composerView.setVisible(visible);
  connectionScreen?.front();
}
async function setComposerOverlay(input: {
  visible: boolean;
  focus?: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}) {
  if (!window || window.isDestroyed()) return;
  if (
    typeof input.visible !== "boolean" ||
    !input.bounds ||
    !Object.values(input.bounds).every((v) => typeof v === "number" && Number.isFinite(v))
  )
    throw new Error("Invalid composer position.");
  composerRequested = input.visible;
  composerRect = input.bounds;
  if (!composerView) {
    // The hidden overlay must paint and acknowledge its first composer before it is revealed.
    const overlay = new WebContentsView({
      webPreferences: {
        preload: join(directory, "preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });
    composerView = overlay;
    overlay.setBackgroundColor("#00000000");
    overlay.setVisible(false);
    const zoom = window.webContents.getZoomFactor(),
      size = window.getContentSize();
    overlay.setBounds({
      x: 0,
      y: 0,
      width: Math.min(size[0], Math.round(760 * zoom)),
      height: Math.min(size[1], Math.round(500 * zoom)),
    });
    window.contentView.addChildView(overlay);
    overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    overlay.webContents.on("will-navigate", (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
    overlay.webContents.on("will-redirect", (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
    overlay.webContents.on("will-attach-webview", (event) => event.preventDefault());
    overlay.webContents.on("before-input-event", (event, input) => {
      if (interceptWorkbenchTabShortcut(event, input)) return;
      if (input.type !== "keyDown" || input.alt || !(input.control || input.meta)) return;
      const key = input.key.toLowerCase();
      if (!(((key === "j" || key === "b") && !input.shift) || (key === "t" && input.shift))) return;
      if (!window || window.isDestroyed()) return;
      event.preventDefault();
      window.webContents.sendInputEvent({
        type: "keyDown",
        keyCode: input.key,
        modifiers: [input.meta ? "meta" : "control", ...(input.shift ? ["shift" as const] : [])],
      });
    });
    const overlayId = overlay.webContents.id;
    overlay.webContents.once("destroyed", () => {
      annotationQueue.delete(overlayId);
      if (composerView === overlay) composerView = null;
    });
    try {
      await overlay.webContents.loadURL(`${origin}/?tot-composer-overlay=1`);
    } catch (error) {
      if (composerView === overlay && overlay.webContents && !overlay.webContents.isDestroyed()) {
        if (window && !window.isDestroyed()) window.contentView.removeChildView(overlay);
        overlay.webContents.close();
      }
      throw error;
    }
  }
  if (composerView?.webContents && !composerView.webContents.isDestroyed())
    composerView.webContents.setZoomFactor(window.webContents.getZoomFactor());
  syncComposerOverlay();
  if (input.focus && composerRequested && composerView?.webContents && !composerView.webContents.isDestroyed())
    composerView.webContents.focus();
}

const tabs = new Map<string, NativePreview>();
let activeTabId: string | null = null;
let workAreaSessionId = randomUUID();
let browserAutomation: DeviceBrowser | undefined;
let revision = 1;
let previewHost: DesktopSnapshot["previewHost"] = null;
const capabilities: BridgeCapability[] = [
  "deviceToolbar",
  "annotate",
  "videoPictureInPicture",
  "composerOverlay",
  "stop",
  "hardReload",
  "devtools",
  "zoom",
  "colorScheme",
  "clearData",
  "setProject",
  "capture",
  "openExternal",
  "idempotentCreate",
  "totControl",
];
const snapshot = (): DesktopSnapshot => ({
  version: 2,
  revision,
  maxTabs: 8,
  capabilities,
  previewHost,
  platform: process.platform,
  nativePreview: true,
  automation: browserAutomation?.clientId ? "device" : "manual",
  browserClientId: browserAutomation?.clientId,
  browserError: browserAutomation?.error,
  tabs: [...tabs.values()].map((tab) => ({
    ...tab.state,
    controlledBy: browserAutomation?.controlOf(tab.state.id) ?? null,
  })),
  activeTabId,
  workAreaSessionId,
});
const emit = () => {
  connectionScreen?.front();
  revision++;
  if (window && !window.isDestroyed()) window.webContents.send("tot:desktop-state", snapshot());
  if (composerView?.webContents && !composerView.webContents.isDestroyed())
    composerView.webContents.send("tot:desktop-state", snapshot());
  syncBrowserShield();
};
const hide = (tab: NativePreview) => {
  if (!tab.attached) return;
  cancelBrowserAnnotation(tab.view.webContents);
  tab.view.setVisible(false);
  tab.attached = false;
  syncBrowserShield();
  // Menus temporarily cover the native guest. Keep its bounds and emulation exactly
  // as displayed so a second overlay cannot capture a resized or reflowed page.
  tab.view.webContents.setAudioMuted(!tab.state.videoPictureInPicture);
};
function closeWorkArea() {
  for (const tab of tabs.values()) {
    hide(tab);
    window?.contentView.removeChildView(tab.view);
    closeViewContents(tab.view);
  }
  tabs.clear();
  activeTabId = null;
  workAreaSessionId = randomUUID();
  emit();
}
function current(id: string) {
  const tab = tabs.get(id);
  if (!tab?.view.webContents || tab.view.webContents.isDestroyed())
    throw new Error("This preview tab has closed.");
  return tab;
}
function activate(id: string) {
  if (activeTabId === id) return;
  for (const tab of tabs.values()) hide(tab);
  activeTabId = id;
  emit();
}
function sync(tab: NativePreview) {
  const wc = tab.view.webContents;
  if (wc.isDestroyed()) return;
  Object.assign(tab.state, {
    url: wc.getURL() || tab.state.url,
    title: wc.getTitle() || "Preview",
    loading: wc.isLoading(),
    zoomFactor: wc.getZoomFactor(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
  });
  emit();
}
async function navigate(tab: NativePreview, value: string) {
  const url = browserUrl(value, origin);
  tab.state.error = null;
  tab.state.favicon = null;
  tab.state.url = url;
  tab.state.loading = true;
  emit();
  // did-fail-load owns failures. A rejected promise from an older load must not overwrite
  // a newer navigation's state (including a successful redirect or a pressed Back button).
  void tab.view.webContents.loadURL(url).catch(() => {});
}
async function refreshBinding() {
  const response = await fetchHost(`${origin}/api/workbench/capabilities`, {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error("The selected Tot service could not verify this project binding.");
  const capability = await response.json();
  previewHost =
    capability.instanceId && capability.environmentId
      ? {
          instanceId: capability.instanceId,
          environmentId: capability.environmentId,
          locality: origin.startsWith("http:") ? "service-host" : "remote",
        }
      : null;
  const authorizedProjects = new Set(capability.authorizedProjectIds ?? []);
  for (const tab of tabs.values())
    if (
      tab.environmentId !== capability.environmentId ||
      !authorizedProjects.has(tab.state.projectId)
    )
      tab.state.projectId = null;
  return capability;
}
const previewReceipts = new Map<string, Pick<CreatePreview, "url" | "projectId">>();
const userCreations = new Map<
  string,
  Pick<CreatePreview, "url" | "projectId"> & { promise: Promise<DesktopSnapshot> }
>();
async function create(input: CreatePreview = {}): Promise<DesktopSnapshot> {
  if (input.creationKey != null) {
    if (
      (input.origin && input.origin !== "user") ||
      typeof input.creationKey !== "string" ||
      !/^[a-zA-Z0-9:-]{16,240}$/.test(input.creationKey)
    )
      throw new Error("Invalid user preview creation identity.");
    const creationKey = input.creationKey;
    let saved = userCreations.get(creationKey);
    if (saved && (saved.url !== input.url || saved.projectId !== input.projectId))
      throw new Error("This browser opening already has a different project or address.");
    if (!saved) {
      if (userCreations.size >= 1024)
        throw new Error("Restart Tot normally before opening more browser tabs.");
      const promise = createTab(input);
      saved = { url: input.url, projectId: input.projectId, promise };
      userCreations.set(creationKey, saved);
      void promise.catch(() => {
        if (userCreations.get(creationKey)?.promise === promise) userCreations.delete(creationKey);
      });
    }
    await saved.promise;
    if (![...tabs.values()].some((tab) => tab.state.creationKey === creationKey))
      throw new Error("This browser opening was already closed. Open a new Browser tab.");
    return snapshot();
  }
  return createTab(input);
}
async function createTab(
  input: CreatePreview = {},
  browserKey?: DesktopBrowserKey,
): Promise<DesktopSnapshot> {
  if (input.origin === "tot") {
    if (typeof input.requestId !== "string" || !/^[a-zA-Z0-9-]{16,80}$/.test(input.requestId))
      throw new Error("A stable Tot preview request identity is required.");
    if (previewReceipts.has(input.requestId)) {
      const saved = previewReceipts.get(input.requestId)!;
      if (saved.url !== input.url || saved.projectId !== input.projectId)
        throw new Error("This preview request identity has different content.");
      const existing = [...tabs.values()].find((tab) => tab.state.requestId === input.requestId);
      if (!existing)
        throw new Error("This requested preview was already closed or its creation is uncertain.");
      return snapshot();
    }
    if (previewReceipts.size >= 256) previewReceipts.delete(previewReceipts.keys().next().value!);
    previewReceipts.set(input.requestId, { url: input.url, projectId: input.projectId });
  }
  if (tabs.size >= 8) throw new Error("Close a preview tab before opening another (8 maximum).");
  const url = browserUrl(input?.url ?? "about:blank", origin);
  if (
    input?.projectId != null &&
    (typeof input.projectId !== "string" || input.projectId.length > 1000)
  )
    throw new Error("Invalid project identity.");
  const binding = input?.projectId ? await refreshBinding() : null;
  if (input?.projectId && !binding?.authorizedProjectIds?.includes(input.projectId))
    throw new Error("This project is not authorized by the current Tot connection.");
  if (tabs.size >= 8) throw new Error("Close a preview tab before opening another (8 maximum).");
  const id = `preview-${randomUUID()}`;
  if (browserStorage.status !== "protected") throw new Error(browserStorage.message);
  const view = new WebContentsView({
    webPreferences: {
      ...BROWSER_SESSION_PREFERENCES,
      preload: join(directory, "browser-input-preload.cjs"),
      additionalArguments: passkeyConfiguration.browserPasskeys ? ["--tot-browser-passkeys"] : [],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const tab: NativePreview = {
    view,
    browserKey,
    attached: false,
    environmentId: binding?.environmentId ?? null,
    state: {
      id,
      projectId: input.projectId ?? null,
      url,
      title: "Preview",
      loading: true,
      canGoBack: false,
      canGoForward: false,
      error: null,
      favicon: null,
      zoomFactor: 1,
      colorScheme: "system",
      origin: input.origin && ["tot", "popup"].includes(input.origin) ? input.origin : "user",
      requestId: input.origin === "tot" ? (input.requestId ?? null) : null,
      creationKey: input.creationKey ?? null,
      ...(browserKey ? { viewport: { ...AUTOMATION_VIEWPORT } } : {}),
    },
  };
  tabs.set(id, tab);
  view.setBackgroundColor("#1c1c1c");
  // Retain the guest's native surface while hidden; reparenting it on each pane
  // switch can leave a blank Wayland surface when the same guest returns.
  if (!window || window.isDestroyed()) {
    tabs.delete(id);
    view.webContents.close();
    throw new Error("The Tot window has closed.");
  }
  view.setVisible(false);
  view.setBounds({ x: 0, y: 0, ...AUTOMATION_VIEWPORT });
  // Keep the focused composer in place when inserting a background browser surface.
  window.contentView.addChildView(view, 0);
  const wc = view.webContents;
  // window.close() and CDP can destroy a guest without going through the workbench.
  wc.once("destroyed", () => {
    if (tabs.get(id) !== tab) return;
    forgetNativeTab(tab);
    emit();
  });
  tab.toggleVideoPictureInPicture = videoPictureInPicture(wc, (active) => {
    if (tabs.get(id) !== tab || wc.isDestroyed()) return;
    tab.state.videoPictureInPicture = active;
    wc.setAudioMuted(!tab.attached && !active);
    emit();
  });
  if (passkeyConfiguration.browserPasskeys) browserPasskeys.attach(wc, () => window);
  // Initialize an inert renderer, then configure metrics before the first site's scripts
  // choose a responsive layout. Applying renderer-local emulation after load is too late.
  await wc.loadURL("about:blank");
  if (wc.isDestroyed() || tabs.get(id) !== tab) throw new Error("This browser tab has closed.");
  tab.viewportReady = true;
  await applyViewport(tab);
  wc.ipc.on("tot:browser-mouse-navigate", (event, input: unknown) => {
    if (
      wc.isDestroyed() ||
      event.senderFrame !== wc.mainFrame ||
      !input ||
      typeof input !== "object" ||
      !("direction" in input)
    )
      return;
    if (input.direction === "back" && wc.navigationHistory.canGoBack())
      wc.navigationHistory.goBack();
    if (input.direction === "forward" && wc.navigationHistory.canGoForward())
      wc.navigationHistory.goForward();
  });
  const acceptsUserFocus = () =>
    tab.attached && activeTabId === id && browserAutomation?.controlOf(id) !== "tot";
  wc.on("before-input-event", (event, input) => {
    if (!acceptsUserFocus()) return;
    if (interceptWorkbenchTabShortcut(event, input)) return;
    if (
      input.type === "keyDown" &&
      (input.control || input.meta) &&
      input.key.toLowerCase() === "l"
    ) {
      event.preventDefault();
      if (activeTabId === tab.state.id && window && !window.isDestroyed()) {
        window.webContents.focus();
        window.webContents.send("tot:browser-focus-address");
      }
    }
  });
  wc.on("did-start-navigation", (_event, url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return;
    tab.state.error = null;
    tab.state.url = url;
    tab.state.favicon = null;
    sync(tab);
  });
  wc.on("page-favicon-updated", (_event, icons) => {
    tab.state.favicon =
      icons.find((value) => {
        try {
          return ["http:", "https:", "data:"].includes(new URL(value).protocol);
        } catch {
          return false;
        }
      }) ?? null;
    emit();
  });
  wc.on("did-start-loading", () => sync(tab));
  wc.on("did-stop-loading", () => sync(tab));
  wc.on("did-finish-load", () => {
    tab.viewportReady = true;
    void applyViewport(tab).catch((error) => {
      tab.state.error =
        error instanceof Error ? error.message : "The browser dimensions could not be applied.";
      emit();
    });
  });
  wc.on("did-navigate", () => sync(tab));
  wc.on("did-navigate-in-page", () => sync(tab));
  wc.on("page-title-updated", () => sync(tab));
  wc.on("will-navigate", (event, target) => {
    try {
      browserUrl(target, origin);
    } catch {
      event.preventDefault();
    }
  });
  wc.on("will-redirect", (event, target) => {
    try {
      browserUrl(target, origin);
    } catch {
      event.preventDefault();
    }
  });
  wc.setWindowOpenHandler(({ url: target }) => {
    try {
      const foreground = acceptsUserFocus();
      void create({
        url: target,
        projectId: tab.state.projectId,
        origin: foreground ? "popup" : "tot",
        activate: foreground,
        ...(foreground ? {} : { requestId: randomUUID() }),
      }).catch(() => {});
    } catch {}
    return { action: "deny" };
  });
  wc.on("did-fail-load", (_event, code, description, _url, mainFrame) => {
    if (mainFrame && code !== -3) {
      tab.state.error = description;
      tab.state.loading = false;
      emit();
    }
  });
  wc.on("render-process-gone", () => {
    tab.viewportReady = false;
    tab.state.error = "The preview process stopped. Reload this tab.";
    tab.state.loading = false;
    emit();
  });
  if (input.activate ?? input.origin !== "tot") activate(id);
  else emit();
  if (browserKey) {
    browserAutomation?.attach({ id, wc }, browserKey, true);
    void navigate(tab, url).catch(() => {});
  } else {
    await navigate(tab, url);
    if (browserAutomation?.clientId)
      void browserAutomation.share({ id, wc }).catch((error) => {
        browserAutomation!.error = error.message;
        emit();
      });
  }
  syncComposerOverlay();
  return snapshot();
}
// User actions that would change a page Tot is driving. Selecting, inspecting and taking over stay open.
const TOT_CONTROLLED_PAUSES = new Set<DesktopCommand["type"]>([
  "navigate",
  "back",
  "forward",
  "reload",
  "stop",
  "hardReload",
  "viewport",
  "zoom",
  "colorScheme",
  "clearData",
]);
async function command(input: DesktopCommand) {
  const tab = current(input?.tabId),
    wc = tab.view.webContents;
  if (
    TOT_CONTROLLED_PAUSES.has(input?.type) &&
    browserAutomation?.controlOf(tab.state.id) === "tot"
  )
    throw new Error("Tot is using this tab. Take over to use it, or open your own tab.");
  switch (input?.type) {
    case "takeOver":
      if (!browserAutomation?.takeOver(tab.state.id)) throw new Error("Tot is not using this tab.");
      break;
    case "handBack":
      browserAutomation?.handBack(tab.state.id);
      break;
    case "viewport":
      tab.state.viewport = browserViewport(input.value);
      await applyViewport(tab);
      break;
    case "activate":
      activate(tab.state.id);
      break;
    case "navigate":
      await navigate(tab, input.url);
      break;
    case "back":
      if (wc.navigationHistory.canGoBack()) {
        tab.state.error = null;
        wc.navigationHistory.goBack();
      }
      break;
    case "forward":
      if (wc.navigationHistory.canGoForward()) {
        tab.state.error = null;
        wc.navigationHistory.goForward();
      }
      break;
    case "reload":
      tab.state.error = null;
      wc.reload();
      break;
    case "stop":
      wc.stop();
      sync(tab);
      break;
    case "hardReload":
      tab.state.error = null;
      wc.reloadIgnoringCache();
      break;
    case "devtools":
      wc.openDevTools({ mode: "detach" });
      break;
    case "zoom": {
      const factor =
        ("factor" in input ? input.factor : undefined) ??
        (input.value === "in"
          ? wc.getZoomFactor() * 1.2
          : input.value === "out"
            ? wc.getZoomFactor() / 1.2
            : 1);
      if (!Number.isFinite(factor) || factor < 0.25 || factor > 3)
        throw new Error("Zoom must be between 25% and 300%.");
      wc.setZoomFactor(factor);
      tab.state.zoomFactor = wc.getZoomFactor();
      break;
    }
    case "colorScheme": {
      if (!["system", "light", "dark"].includes(input.value))
        throw new Error("Choose system, light or dark.");
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Emulation.setEmulatedMedia", {
        features:
          input.value === "system" ? [] : [{ name: "prefers-color-scheme", value: input.value }],
      });
      tab.state.colorScheme = input.value;
      break;
    }
    case "clearData": {
      const selected = new URL(browserUrl(wc.getURL(), origin));
      if (
        !["http:", "https:"].includes(selected.protocol) ||
        !["cookies", "cache"].includes(input.data)
      )
        throw new Error("Choose cookies or cache for the active preview site.");
      if (input.data === "cache")
        await wc.session.clearData({ dataTypes: ["cache"], origins: [selected.origin] });
      else {
        const cookies = await wc.session.cookies.get({ url: selected.href });
        await Promise.all(
          cookies
            .filter((cookie) => cookie.domain?.replace(/^\./, "") === selected.hostname)
            .map((cookie) =>
              wc.session.cookies.remove(`${selected.origin}${cookie.path}`, cookie.name),
            ),
        );
      }
      break;
    }
    case "setProject": {
      if (input.projectId == null) {
        tab.state.projectId = null;
        tab.environmentId = null;
        break;
      }
      const binding = await refreshBinding();
      if (
        typeof input.projectId !== "string" ||
        !binding.authorizedProjectIds?.includes(input.projectId)
      )
        throw new Error("This project is not authorized by the current Tot connection.");
      tab.state.projectId = input.projectId;
      tab.environmentId = binding.environmentId;
      break;
    }
    case "close":
      closeNativeTab(tab);
      break;
    default:
      throw new Error("Unknown preview action.");
  }
  emit();
  return snapshot();
}
function forgetNativeTab(tab: NativePreview) {
  if (window && !window.isDestroyed()) window.contentView.removeChildView(tab.view);
  tabs.delete(tab.state.id);
  if (activeTabId === tab.state.id) activeTabId = [...tabs.keys()].at(-1) ?? null;
  syncBrowserShield();
}
function closeNativeTab(tab: NativePreview) {
  const wc = tab.view.webContents;
  if (wc && !wc.isDestroyed()) hide(tab);
  forgetNativeTab(tab);
  if (wc && !wc.isDestroyed()) wc.close();
}
/**
 * While Tot holds the visible tab, a transparent native view covers it. The user's pointer lands
 * on the shield and never reaches the page, while Tot's CDP input goes straight to the page, so
 * the two are told apart by route rather than by timing.
 */
let browserShield: { view: WebContentsView; window: BrowserWindow } | null = null;
function syncBrowserShield() {
  if (!window || window.isDestroyed()) return;
  const tab = activeTabId ? tabs.get(activeTabId) : undefined;
  const cover =
    tab?.attached &&
    tab.view.webContents &&
    !tab.view.webContents.isDestroyed() &&
    browserAutomation?.controlOf(tab.state.id) === "tot"
      ? tab
      : undefined;
  if (!cover) {
    if (browserShield?.view.getVisible()) browserShield.view.setVisible(false);
    return;
  }
  if (
    !browserShield ||
    browserShield.window !== window ||
    !browserShield.view.webContents || browserShield.view.webContents.isDestroyed()
  ) {
    closeViewContents(browserShield?.view ?? null);
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, focusOnNavigation: false },
    });
    view.setBackgroundColor("#00000000");
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    void view.webContents
      .loadURL("data:text/html,<style>html{background:transparent;cursor:default}</style>")
      .catch(() => {});
    browserShield = { view, window };
  }
  const shield = browserShield.view;
  if (window.contentView.children[window.contentView.children.indexOf(cover.view) + 1] !== shield) {
    if (window.contentView.children.includes(shield)) window.contentView.removeChildView(shield);
    window.contentView.addChildView(shield, window.contentView.children.indexOf(cover.view) + 1);
  }
  const rectangle = cover.view.getBounds();
  const previous = shield.getBounds();
  if (
    Object.keys(rectangle).some(
      (key) => rectangle[key as keyof typeof rectangle] !== previous[key as keyof typeof previous],
    )
  )
    shield.setBounds(rectangle);
  shield.setBorderRadius(cover.cornerRadius ?? 0);
  if (!shield.getVisible()) shield.setVisible(true);
  if (cover.view.webContents.isFocused()) shield.webContents.focus();
}
async function applyViewport(tab: NativePreview) {
  const wc = tab.view.webContents;
  if (wc.isDestroyed() || !tab.viewportReady) return;
  const viewport = tab.state.viewport ?? (!tab.attached ? AUTOMATION_VIEWPORT : null);
  await applyBrowserViewport(wc, viewport, tab.view.getBounds());
}
async function bounds(input: PreviewBounds) {
  // React cleanup can arrive after the close command has already removed its native tab.
  if (input?.visible === false && !tabs.has(input.tabId)) return;
  const tab = current(input?.tabId);
  if (!window || window.isDestroyed()) throw new Error("The Tot window has closed.");
  if (typeof input.visible !== "boolean") throw new Error("Invalid preview visibility.");
  const rectangle = previewBounds(
    input.bounds,
    window.getContentSize(),
    window.webContents.getZoomFactor(),
  );
  if (
    !input.visible ||
    tab.state.id !== activeTabId ||
    rectangle.width < 1 ||
    rectangle.height < 1
  ) {
    hide(tab);
    return;
  }
  // Native guests paint above the shell, outside the workbench's CSS clip.
  const cssRadius = input.cornerRadius ?? 0;
  const radius = Number.isFinite(cssRadius)
    ? Math.max(
        0,
        Math.min(
          Math.round(cssRadius * window.webContents.getZoomFactor()),
          Math.floor(Math.min(rectangle.width, rectangle.height) / 2),
        ),
      )
    : 0;
  if (tab.cornerRadius !== radius) {
    tab.view.setBorderRadius(radius);
    tab.cornerRadius = radius;
  }
  const previousBounds = tab.view.getBounds();
  if (
    Object.keys(rectangle).some(
      (key) =>
        rectangle[key as keyof typeof rectangle] !== previousBounds[key as keyof typeof rectangle],
    )
  )
    tab.view.setBounds(rectangle);
  const resuming = !tab.attached;
  if (!tab.attached) {
    tab.view.setVisible(true);
    tab.attached = true;
    tab.view.webContents.invalidate();
  }
  syncBrowserShield();
  await applyViewport(tab);
  if (!tab.attached || tab.state.id !== activeTabId) return;
  tab.view.webContents.setAudioMuted(false);
  syncComposerOverlay();
  if (resuming) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        tab.view.webContents.executeJavaScriptInIsolatedWorld(1004, [
          {
            code: "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))))",
          },
        ]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 500);
        }),
      ]);
    } catch {
      // A tab may close while the renderer is painting; do not strand the shell's snapshot.
    } finally {
      clearTimeout(timer);
    }
  }
}
async function start() {
  const hostFetch: typeof fetch = async (input, options) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.origin !== origin) throw new Error("Host requests must use the selected Tot origin.");
    const headers = new Headers(options?.headers);
    const cookies = await session.defaultSession.cookies.get({ url: origin });
    if (cookies.length)
      headers.set("cookie", cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "));
    headers.set("origin", origin);
    return fetch(input, { ...options, headers, redirect: "error" });
  };
  fetchHost = hostFetch;
  // Unsigned Mac apps cannot use Electron's updater, so Tot verifies and swaps the exact release itself.
  const macApp =
    process.platform === "darwin" && app.isPackaged
      ? dirname(dirname(dirname(process.execPath)))
      : null;
  const macUpdates = join(userData, "updates");
  const macUnavailable = macApp ? await macUpdateSupport(macApp) : null;
  // A Developer ID build updates through Squirrel.Mac like T3 Code; older ad-hoc builds keep the
  // verified swap helper, which is also how they move onto the first signed release.
  const macSigned =
    macApp && !macUnavailable ? await macDeveloperIdSigned(macApp, promisify(execFile)) : false;
  let lastUpdateFailure: string | null = null;
  if (macApp) {
    lastUpdateFailure = await consumeMacUpdateResult(macUpdates);
    // A failed update can leave the only good copy in a backup, so keep backups until one succeeds.
    void removeStaleMacUpdates(macApp, { backups: !lastUpdateFailure });
  }
  const hostUpdateTransportForConnection = hostUpdateTransport(origin, hostFetch);
  const updateRemote = async (version: string) => {
    try {
      await updateRemoteHost({
        version,
        transport: hostUpdateTransportForConnection,
        progress: (reason, percent) =>
          updates.setHostUpdate({
            phase: "waiting",
            version,
            reason,
            ...(percent === undefined ? {} : { progress: percent }),
          }),
      });
    } finally {
      updates.setHostUpdate(undefined);
    }
  };
  const updateIntentFile = join(userData, "update-intent.json");
  let preparingAppUpdate = false;
  const authorizeHostUpdate = async (version: string) => {
    if (!hostingHere) {
      const host = await hostUpdateTransportForConnection();
      if (host.backendVersion !== version || host.appVersion !== version)
        await updateRemote(version);
      return;
    }
    const owned = await installedLocalHost();
    if (!owned || owned.origin !== origin || !owned.instanceId)
      throw new Error("The owned Tot host could not be verified. The app was not updated.");
    await writeUpdateIntent(updateIntentFile, { version, origin, instanceId: owned.instanceId });
    preparingAppUpdate = true;
    updates.setHostUpdate({
      phase: "waiting",
      version,
      reason:
        "Saving eligible threads before restarting Tot. Stops and pending decisions remain in place.",
    });
    await prepareLocalHostUpdate();
  };
  const updates = new DesktopUpdates({
    beforeInstall: authorizeHostUpdate,
    // A Linux AppImage update is unpacked while Tot still runs, so the restart skips that step.
    ...(app.isPackaged && process.platform === "linux" && process.env.APPIMAGE_EXTRACT_AND_RUN
      ? { prepareInstall: (file: string) => prepareAppImageUpdate(file) }
      : {}),
    afterInstallFailure: async (version) => {
      if (!hostingHere) return;
      const [intent, owned] = await Promise.all([
        readUpdateIntent(updateIntentFile),
        installedLocalHost(),
      ]);
      if (!intent || !owned || !matchesUpdateIntent(intent, version, origin, owned.instanceId))
        return;
      await startInstalledLocalHost();
      await clearUpdateIntent(updateIntentFile, intent);
      preparingAppUpdate = false;
      updates.setHostUpdate(undefined);
    },
    version: app.getVersion(),
    origin,
    fetch: hostFetch,
    automatic:
      macSigned ||
      (app.isPackaged &&
        process.platform === "linux" &&
        process.arch === "x64" &&
        Boolean(process.env.APPIMAGE)),
    differential: !macSigned,
    emit: (state) => {
      if (window && !window.isDestroyed()) window.webContents.send("tot:updates", state);
    },
    mac:
      macApp && !macSigned
        ? {
            unavailable: macUnavailable,
            create: (version, fetchAsset) => {
              let staged: StagedMacUpdate | null = null;
              return {
                download: async (onProgress) => {
                  staged = await stageMacUpdate({
                    version,
                    appPath: macApp,
                    workDirectory: macUpdates,
                    fetchAsset,
                    onProgress,
                    downloadDelta: (input) =>
                      downloadMacDelta(input, new ReleaseDownloads(version, origin, hostFetch)),
                  });
                },
                install: async () => {
                  if (!staged) throw new Error("Download the Tot update before restarting.");
                  await startMacUpdateHelper({
                    staged,
                    appPath: macApp,
                    workDirectory: macUpdates,
                    pid: process.pid,
                  });
                  app.quit();
                },
              };
            },
          }
        : undefined,
    createUpdater: (version) =>
      macSigned
        ? createDirectMacUpdater(
            new ReleaseDownloads(version, origin, hostFetch),
            version,
            undefined,
            userData,
          )
        : createDirectLinuxUpdater(new ReleaseDownloads(version, origin, hostFetch), version),
  });
  if (lastUpdateFailure)
    updates.report(
      `The last Tot update did not finish. ${lastUpdateFailure} Your connection and pairing settings were kept.`,
    );
  // Like T3 Code, the menu check reports in the header's update control instead of a dialog. A
  // found update starts downloading, since asking was the user's request for it.
  const checkUpdates = async () => {
    const state = await updates.check();
    if (state.phase !== "available") return;
    if (state.mode === "automatic") await updates.download();
    else if (state.releaseUrl) await shell.openExternal(state.releaseUrl);
  };
  let cancelHostUpdate = () => {};
  let updatingHost = false;
  let hostInstallerRunning = false;
  const updateLocalHost = async (resume = false) => {
    if (
      !hostingHere ||
      !app.isPackaged ||
      updatingHost ||
      updates.state.hostUpdate?.phase === "waiting"
    )
      return updates.state;
    updatingHost = true;
    try {
      const owned = await installedLocalHost();
      if (!owned || owned.origin !== origin || !owned.instanceId)
        throw new Error("The owned Tot host could not be verified.");
      const intent = await readUpdateIntent(updateIntentFile);
      const authorized =
        owned && intent && matchesUpdateIntent(intent, app.getVersion(), origin, owned.instanceId);
      // The server runs inside this app, so it follows the app's version without asking again.
      if (!resume && !authorized)
        await writeUpdateIntent(updateIntentFile, {
          version: app.getVersion(),
          origin,
          instanceId: owned.instanceId,
        });
      updates.setHostUpdate({
        phase: "waiting",
        version: app.getVersion(),
        reason: "Updating Tot on this computer. It will reconnect automatically.",
      });
      const install = async () => {
        const [owned, intent] = await Promise.all([
          installedLocalHost(),
          readUpdateIntent(updateIntentFile),
        ]);
        if (
          !owned ||
          !intent ||
          !matchesUpdateIntent(intent, app.getVersion(), origin, owned.instanceId)
        )
          throw new Error(
            "The Tot update no longer matches this app and host. Review the update before retrying.",
          );
        let result: Awaited<ReturnType<typeof setupLocalHost>>;
        hostInstallerRunning = true;
        try {
          result = await setupLocalHost((reason) => {
            updates.setHostUpdate({ phase: "waiting", version: app.getVersion(), reason });
            if (serviceScreen.visible)
              serviceScreen.show({ checking: true, updating: true, detail: reason });
          });
        } finally {
          hostInstallerRunning = false;
        }
        if (!result.deferred && result.version !== app.getVersion())
          throw new Error("The Tot update did not finish. Retry the update before continuing.");
        return result;
      };
      const finish = async () => {
        const intent = await readUpdateIntent(updateIntentFile);
        if (window && !window.isDestroyed()) await page.reload();
        if (intent) await clearUpdateIntent(updateIntentFile, intent);
      };
      const result = await install();
      cancelHostUpdate();
      cancelHostUpdate = watchLocalHostUpdate({
        initial: result,
        install,
        finish,
        emit: (status) => updates.setHostUpdate(status),
      });
    } catch (error) {
      updates.setHostUpdate({
        phase: "error",
        version: app.getVersion(),
        reason:
          error instanceof Error
            ? error.message.split("\n")[0].slice(0, 300)
            : "The local host update failed. Your existing host is preserved.",
      });
    } finally {
      updatingHost = false;
    }
    return updates.state;
  };
  const changeConnection = async () => {
    if (await chooseConnection(window, { origin })) {
      cancelHostUpdate();
      app.relaunch();
      app.quit();
    }
  };
  const applicationMenu: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin"
      ? ([
          {
            label: "Tot",
            submenu: [
              { role: "about" },
              { label: "Connection…", click: changeConnection },
              { label: "Check for Updates…", click: checkUpdates },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ] satisfies Electron.MenuItemConstructorOptions[])
      : ([
          {
            label: "File",
            submenu: [
              { label: "Connection…", click: changeConnection },
              { label: "Check for Updates…", click: checkUpdates },
              { role: "quit" },
            ],
          },
        ] as Electron.MenuItemConstructorOptions[])),
    { role: "editMenu" },
    { role: "viewMenu" },
  ];
  const normalMenu = Menu.buildFromTemplate([...applicationMenu, { role: "windowMenu" }]);
  // AppKit can resolve Cmd+M through the Window menu before the focused guest receives a key.
  const miniChatMenu =
    process.platform === "darwin"
      ? Menu.buildFromTemplate([
          ...applicationMenu,
          {
            role: "windowMenu",
            submenu: [
              {
                label: "Toggle Mini Chat",
                accelerator: "Command+M",
                click: (_item, focused) => {
                  if (!window || focused !== window || !miniChatShortcutEnabled) return;
                  window.webContents.focus();
                  window.webContents.send("tot:workbench-shortcut", "toggle-mini-chat");
                },
              },
              { label: "Minimize", click: (_item, focused) => focused?.minimize() },
              { role: "zoom" },
              { type: "separator" },
              { role: "front" },
            ],
          },
        ])
      : null;
  function enableMiniChatShortcut(enabled: boolean) {
    if (miniChatShortcutEnabled === enabled) return;
    miniChatShortcutEnabled = enabled;
    if (miniChatMenu) Menu.setApplicationMenu(enabled ? miniChatMenu : normalMenu);
  }
  Menu.setApplicationMenu(normalMenu);
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) =>
    callback(mainWindowPermission(permission)),
  );
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    mainWindowPermission(permission),
  );
  if (browserStorage.status === "protected") {
    const browserSession = session.fromPartition(BROWSER_SESSION_PREFERENCES.partition);
    installPasskeyAccountSelection(browserSession, dialog, (frame) => {
      if (!frame || !window || window.isDestroyed()) return null;
      const tab = [...tabs.values()].find(
        (tab) =>
          tab.view.webContents &&
          !tab.view.webContents.isDestroyed() &&
          tab.view.webContents.mainFrame === frame &&
          tab.view.webContents.isFocused(),
      );
      return tab ? window : null;
    });
    browserSession.setPermissionRequestHandler((wc, permission, callback) =>
      callback(browserPermission(permission, wc.isFocused())),
    );
    browserSession.setPermissionCheckHandler((wc, permission) =>
      browserPermission(permission, wc?.isFocused() ?? false),
    );
    // The preview partition has no allow path; every download here stays cancelled.
    browserSession.on("will-download", (event) => event.preventDefault());
  }
  const windowStateFile = join(userData, "window-state.json");
  const { maximized, fullscreen, ...initialBounds } = initialWindowState(
    readWindowState(windowStateFile),
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
  );
  window = new BrowserWindow({
    ...initialBounds,
    show: false,
    minWidth: 360,
    minHeight: 320,
    title: developmentOrigin ? "Dev Tot" : "Tot",
    autoHideMenuBar: true,
    backgroundColor: "#1c1c1c",
    icon: join(directory, "icon.png"),
    ...windowChrome(process.platform),
    webPreferences: {
      preload: join(directory, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  const presentWindow = rememberWindowState(window, windowStateFile, {
    ...initialBounds,
    maximized,
    fullscreen,
  });
  lifecycle.mainWindowOpened();
  window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) enableMiniChatShortcut(false);
  });
  window.webContents.on("before-input-event", interceptWorkbenchTabShortcut);
  if (process.platform === "darwin")
    window.webContents.on("dom-ready", () => {
      void window?.webContents.insertCSS(macWindowChromeCss).catch(() => {});
    });
  const imageMenu = new ImageMenu(() => {
    dialog.showErrorBox("Image could not be saved", "Try saving the image again.");
  });
  const appContents = window.webContents;
  appContents.on("context-menu", (_event, params) => {
    const items = imageMenu.items(appContents, params);
    if (items.length && window && !window.isDestroyed())
      Menu.buildFromTemplate(items).popup({ window });
  });
  // Blob-backed chat images require a one-use grant from the user's native Save image action.
  window.webContents.session.on("will-download", (event, item, contents) => {
    if (imageMenu.consume(item.getURL(), contents)) {
      item.setSaveDialogOptions({
        title: "Save image",
        defaultPath: join(app.getPath("downloads"), imageSaveName(item.getMimeType())),
      });
      return;
    }
    if (!downloadAllowed(item.getURL(), [origin])) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      void shell.openExternal(browserUrl(url));
    } catch {}
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
    try {
      void shell.openExternal(browserUrl(url));
    } catch {}
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  ipcMain.handle("tot:desktop", async (event, request: DesktopRequest) => {
    if (!window) throw new Error("The Tot window has closed.");
    const caller = event.sender;
    const overlayCaller = composerView && caller === composerView.webContents;
    trustedSender(event, overlayCaller ? composerView!.webContents : window.webContents, origin);
    switch (request.action) {
      case "project-folder": {
        if (previewHost?.locality !== "service-host")
          throw new Error("Enter a folder path on the selected Tot host.");
        const result = await dialog.showOpenDialog(window, {
          title: "Add a Tot project",
          properties: ["openDirectory"],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
      }
      case "browser-login":
        if (overlayCaller) throw new Error("Browser login settings require the main window.");
        return browserLogin(request.input);
      case "close-window":
        if (overlayCaller) throw new Error("Only the main window closes the app window.");
        setImmediate(() => {
          if (window && !window.isDestroyed()) window.close();
        });
        return;
      case "browser-client-id":
        return browserAutomation?.clientId;
      case "mini-chat-shortcut":
        if (overlayCaller) throw new Error("Only the main window controls work-area shortcuts.");
        enableMiniChatShortcut(request.enabled === true);
        return;
      case "composer-overlay":
        if (overlayCaller) throw new Error("Only the main window positions the composer.");
        return setComposerOverlay(request.input);
      case "composer-overlay-size":
        if (!overlayCaller) throw new Error("Only the composer view reports its size.");
        if (
          !Number.isFinite(request.input.height) ||
          request.input.height < 0 ||
          request.input.height > 4000
        )
          throw new Error("Invalid composer size.");
        window.webContents.send("tot:composer-overlay-size", request.input.height);
        return;
      case "annotations": {
        const pending = annotationQueue.get(caller.id) ?? [];
        annotationQueue.delete(caller.id);
        return pending;
      }
      case "cancel-pick":
        cancelBrowserAnnotation(current(request.input.tabId).view.webContents);
        return;
      case "video-picture-in-picture": {
        if (overlayCaller) throw new Error("Use the browser menu to open a floating video.");
        const tab = current(request.input.tabId);
        const canOpen = () => activeTabId === tab.state.id && /^https?:\/\//i.test(tab.state.url);
        if (canOpen()) await tab.toggleVideoPictureInPicture?.(canOpen);
        return;
      }
      case "pick": {
        const tab = current(request.input.tabId);
        const viewport = tab.state.viewport;
        const bounds = tab.view.getBounds();
        const scale = viewport
          ? Math.min(1, bounds.width / viewport.width, bounds.height / viewport.height)
          : 1;
        const annotation = await pickBrowserAnnotation(
          tab.view.webContents,
          request.input.theme,
          scale,
        );
        if (annotation && window && !window.isDestroyed()) {
          const target =
            composerRequested && composerView?.webContents && !composerView.webContents.isDestroyed()
              ? composerView.webContents
              : window.webContents;
          const rows = annotationQueue.get(target.id) ?? [];
          annotationQueue.set(target.id, [...rows.slice(-15), annotation]);
          target.send("tot:browser-annotation");
          target.focus();
        }
        return annotation;
      }
      case "updates":
        switch (request.input) {
          case "state":
            return updates.state;
          case "check":
            return updates.check();
          case "host":
            if (hostingHere) return updateLocalHost();
            try {
              await updateRemote(updates.state.hostUpdate?.version ?? app.getVersion());
            } catch (error) {
              updates.setHostUpdate({
                phase: "error",
                version: app.getVersion(),
                reason: error instanceof Error ? error.message : "The host update failed.",
              });
            }
            return updates.state;
          case "download":
          case "install":
            return updates.applyOffer(request.input, request.expectedVersion);
          case "release":
            if (updates.state.releaseUrl) await shell.openExternal(updates.state.releaseUrl);
            return updates.state;
          default:
            throw new Error("Unknown update action.");
        }
      case "state":
        await refreshBinding().catch(() => {
          previewHost = null;
          for (const tab of tabs.values()) tab.state.projectId = null;
        });
        return snapshot();
      case "create":
        return create(request.input);
      case "command":
        return command(request.input);
      case "bounds":
        return bounds(request.input);
      case "capture": {
        const tab = current(request.input.tabId);
        return {
          dataUrl: (
            await capturePage(tab.view.webContents, () => tabs.get(tab.state.id) === tab, {
              stayHidden: true,
            })
          ).toDataURL(),
          url: tab.state.url,
          title: tab.state.title,
        };
      }
      case "external":
        return shell.openExternal(browserUrl(request.input.url));
      default:
        throw new Error("Unknown desktop action.");
    }
  });
  window.on("resize", () => {
    if (!window) return;
    for (const tab of tabs.values())
      if (tab.attached) {
        tab.view.setBounds(previewBounds(tab.view.getBounds(), window.getContentSize()));
        void applyViewport(tab).catch(() => {});
      }
    syncComposerOverlay();
    emit();
  });
  window.on("close", (event) => {
    if (hostingHere && !lifecycle.canCloseMainWindow()) {
      // Hosting keeps running in the tray, so other devices stay connected and work continues.
      event.preventDefault();
      closeWorkArea();
      window?.hide();
      showHostingTray();
    }
  });
  window.on("closed", () => {
    enableMiniChatShortcut(false);
    const closingTabs = [...tabs.values()];
    tabs.clear();
    activeTabId = null;
    for (const tab of closingTabs) closeViewContents(tab.view);
    composerRequested = false;
    closeViewContents(composerView);
    composerView = null;
    annotationQueue.clear();
    window = null;
  });
  window.once("closed", () => {
    cancelHostUpdate();
  });
  const desktopWindow = window;
  const service = serviceConnection({
    origin,
    manageLocal: hostingHere,
    canStartLocal: () => !hostInstallerRunning && !preparingAppUpdate,
    fetchService: hostFetch,
    ...(hostingHere
      ? {
          startLocal: async () => {
            await startInstalledLocalHost();
          },
        }
      : {}),
  });
  const page = servicePage({
    connect: () => service.connect(),
    load: async () => {
      // The connection screen can paint while the host starts. Compare the UI only once
      // service.connect() has reached that host, including after a coordinated host update.
      if (!developmentOrigin) {
        const matches = await installBundledClient(
          session.defaultSession,
          join(directory, "client"),
          origin,
          hostFetch,
        );
        if (!matches) console.info("Using the connected host’s matching Tot interface.");
      }
      if (!desktopWindow.isDestroyed()) await desktopWindow.loadURL(origin);
    },
    closed: () => desktopWindow.isDestroyed(),
  });
  const updateChecks = backgroundUpdateChecks(async () => {
    if (
      desktopWindow.isDestroyed() ||
      preparingAppUpdate ||
      updatingHost ||
      updates.state.hostUpdate?.phase === "waiting" ||
      (await service.probe(8000)) !== "ready"
    )
      return "waiting";
    const state = await updates.check({ background: true });
    // Like T3 Code, an update this app can install downloads quietly as soon as it is found, so
    // choosing Update restarts right away instead of downloading (and unpacking) first.
    if (state.phase === "available" && state.mode === "automatic" && !updates.installable)
      void updates.download().catch(() => {});
    return state.phase === "error" && state.errorContext === "check" ? "retry" : "done";
  });
  let monitor: NodeJS.Timeout | undefined;
  // A connected page stays put through a slow or dropped health check (a Tailscale hiccup, a busy
  // host); only several misses in a row mean the host is really gone and recovery should show.
  let missed = 0;
  const watchService = () => {
    if (desktopWindow.isDestroyed() || preparingAppUpdate) return;
    monitor = setTimeout(async () => {
      if (preparingAppUpdate) return;
      try {
        if ((await service.probe(8000)) === "ready") {
          missed = 0;
          if (desktopWindow.isDestroyed() || preparingAppUpdate) return;
          if (desktopWindow.webContents.isCrashed()) {
            // The host can be healthy after Chromium loses the chat process.
            // Recover just the page, at the existing monitor cadence.
            page.failed();
            void loadService();
            return;
          }
          watchService();
          return;
        }
      } catch {}
      if (++missed < 3) {
        watchService();
        return;
      }
      missed = 0;
      void loadService();
    }, 5000);
  };
  const recovery = serviceRecovery({
    ready: async () => {
      await page.ready();
      if (!desktopWindow.isDestroyed()) {
        updateChecks.ready();
        watchService();
      }
    },
    show: (state) => {
      connectionScreen?.show(state);
      syncComposerOverlay();
    },
    hide: () => connectionScreen?.hide(),
    closed: () => desktopWindow.isDestroyed(),
  });
  const serviceScreen = createServiceScreen(desktopWindow, {
    origin,
    ready: presentWindow,
    retry: () => {
      clearTimeout(monitor);
      void recovery.retry();
    },
    change: changeConnection,
    ...(process.platform === "darwin" && new URL(origin).hostname.endsWith(".ts.net")
      ? {
          openTailscale: async () => {
            await promisify(execFile)("/usr/bin/open", ["-a", "Tailscale"], { timeout: 5000 });
          },
        }
      : {}),
    hidden: syncComposerOverlay,
  });
  connectionScreen = serviceScreen;
  const loadService = () => {
    clearTimeout(monitor);
    return recovery.recover();
  };
  desktopWindow.on("closed", () => {
    updateChecks.close();
    clearTimeout(monitor);
    recovery.close();
    service.close();
    serviceScreen.close();
    if (connectionScreen === serviceScreen) connectionScreen = null;
  });
  desktopWindow.webContents.on("did-fail-load", (_event, code, _description, url, mainFrame) => {
    if (mainFrame && code !== -3 && URL.canParse(url) && new URL(url).origin === origin) {
      page.failed();
      void loadService();
    }
  });
  browserAutomation = new DeviceBrowser({
    origin,
    fetchHost: hostFetch,
    identityFile: join(userData, "browser-device-id"),
    label: process.platform === "darwin" ? "Mac" : "Linux",
    hosting: hostingHere,
    pages: () =>
      [...tabs.values()]
        .filter((tab) => tab.view.webContents && !tab.view.webContents.isDestroyed())
        .map((tab) => ({
          id: tab.state.id,
          wc: tab.view.webContents,
          selected: tab.state.id === activeTabId,
        })),
    create: async (url, key) => {
      // Tot-opened tabs need a request identity; each agent opening is its own request.
      await createTab({ url, origin: "tot", activate: false, requestId: randomUUID() }, key);
      const tab = [...tabs.values()].find(
        (tab) => tab.browserKey?.threadId === key.threadId && tab.browserKey?.tabId === key.tabId,
      );
      if (!tab) throw new Error("The local browser tab could not be opened.");
      return { id: tab.state.id, wc: tab.view.webContents };
    },
    closePage: async (tabId) => {
      const tab = tabs.get(tabId);
      if (!tab) return;
      closeNativeTab(tab);
      emit();
    },
    resizePage: async (tabId, viewport) => {
      const tab = current(tabId);
      tab.state.viewport = viewport;
      await applyViewport(tab);
      emit();
      await waitForBrowserViewport(tab.view.webContents);
      return tab.view.webContents.executeJavaScript("({ width: innerWidth, height: innerHeight })");
    },
    changed: emit,
  });
  void browserAutomation.start().catch((error) => {
    browserAutomation!.error = error.message;
    emit();
  });
  desktopWindow.once("closed", () => {
    browserAutomation?.stop();
    if (browserShield?.window === desktopWindow) {
      closeViewContents(browserShield.view);
      browserShield = null;
    }
  });
  // Do not boot the old engine between app replacement and backend installation:
  // its sealed runs belong to the same coordinated update.
  if (hostingHere) {
    const owned = await installedLocalHost();
    const intent = await readUpdateIntent(updateIntentFile);
    if (
      owned &&
      intent &&
      matchesUpdateIntent(intent, app.getVersion(), origin, owned.instanceId)
    ) {
      serviceScreen.show({
        checking: true,
        updating: true,
        detail: "Installing the update. Tot will reconnect automatically.",
      });
      await updateLocalHost(true);
    }
  }
  await loadService();
  if (hostingHere && !desktopWindow.isDestroyed()) {
    // Read the receipt after any authorized host update.
    const installed = await installedLocalHost().catch(() => null);
    if (
      !updates.state.hostUpdate &&
      installed &&
      hostUpdateAvailable(installed.version, app.getVersion())
    )
      void updateLocalHost();
  }
  let hostControllerBusy = false;
  const controllerId = randomUUID();
  let controlledRequest: HostUpdateView["request"] = null;
  const reportHostUpdate = async (input: Record<string, unknown> = {}) => {
    const view = await hostUpdateTransportForConnection({
      action: "controller",
      id: controllerId,
      version: app.getVersion(),
      ...hostUpdateFeedback(controlledRequest, updates.state),
      ...input,
    });
    controlledRequest = view.request;
    return view;
  };
  let hostReportPending = false;
  const controlHostUpdate = async () => {
    if (desktopWindow.isDestroyed() || hostReportPending) return;
    // Keep reporting progress during a long download/install and after app replacement.
    hostReportPending = true;
    const host = await reportHostUpdate()
      .catch(() => null)
      .finally(() => {
        hostReportPending = false;
      });
    if (!host || hostControllerBusy || host.request?.phase !== "queued") return;
    hostControllerBusy = true;
    const request = host.request;
    const requestId = request.id;
    try {
      await reportHostUpdate({ requestId, phase: "downloading" });
      if (request.version === app.getVersion()) {
        const owned = await installedLocalHost();
        if (!owned || owned.origin !== origin || !owned.instanceId)
          throw new Error("The owned Tot host could not be verified.");
        await writeUpdateIntent(updateIntentFile, {
          version: request.version,
          origin,
          instanceId: owned.instanceId,
        });
        await reportHostUpdate({
          requestId,
          phase: "installing",
          detail: "Saving work and installing the matching Tot backend.",
        });
        await updateLocalHost(true);
        if (updates.state.hostUpdate?.phase === "error")
          throw new Error(updates.state.hostUpdate.reason);
      } else {
        const state = await updates.check();
        if (state.version !== request.version || state.mode !== "automatic")
          throw new Error(
            "The hosting app cannot install this exact release automatically. Its existing version is preserved.",
          );
        if (!updates.installable) await updates.download();
        if (!updates.installable)
          throw new Error(updates.state.error ?? "The host app download did not complete.");
        await reportHostUpdate({
          requestId,
          phase: "installing",
          detail: "Saving eligible threads before restarting the hosting app.",
        });
        const result = await updates.install();
        if (result.phase === "error") throw new Error(result.error);
      }
    } catch (error) {
      if (requestId)
        await reportHostUpdate({
          requestId,
          phase: "error",
          error: error instanceof Error ? error.message : "The host update failed.",
        }).catch(() => {});
    } finally {
      hostControllerBusy = false;
    }
  };
  if (app.isPackaged && hostingHere) {
    void controlHostUpdate();
    const timer = setInterval(() => void controlHostUpdate(), hostControllerPollMs);
    desktopWindow.once("closed", () => clearInterval(timer));
  } else if (app.isPackaged) {
    const host = await hostUpdateTransportForConnection().catch(() => null);
    if (host && hostUpdateAvailable(host.backendVersion, app.getVersion()))
      updates.setHostUpdate({
        phase: "available",
        version: app.getVersion(),
        reason: `Tot ${app.getVersion()} is available for the hosting computer.`,
      });
  }
  if (!app.isPackaged && !desktopWindow.isDestroyed() && process.env.TOT_DESKTOP_VERIFY_DIR) {
    const { verifyDesktop } = await import("./verify.ts");
    await verifyDesktop({
      window: desktopWindow,
      tabs,
      bounds,
      snapshot,
      directory: process.env.TOT_DESKTOP_VERIFY_DIR,
    });
  }
}
let tray: Tray | null = null;
function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
function showHostingTray() {
  if (tray) return;
  const image = nativeImage.createFromPath(join(directory, "icon.png")).resize({ width: 18 });
  if (process.platform === "darwin") image.setTemplateImage(false);
  tray = new Tray(image);
  tray.setToolTip("Tot is running");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Tot", click: showWindow },
      { type: "separator" },
      { label: "Quit Tot", click: () => app.quit() },
    ]),
  );
  tray.on("click", showWindow);
}
if (!locked) app.quit();
else {
  // Launch Services can deliver URLs before the Tot window and connection are ready.
  const pendingMacUrls: string[] = [];
  let macUrlsReady = false;
  let macBrowserLinksEnabled = false;
  const openMacUrl = (url: string) => {
    if (!macBrowserLinksEnabled) return;
    showWindow();
    // Use the existing foreground browser-tab route, as for a website's new tab.
    void create({ url, origin: "popup", activate: true }).catch((error: unknown) =>
      dialog.showErrorBox("Tot could not open the link", String(error)),
    );
  };
  if (process.platform === "darwin" && app.isPackaged) {
    app.on("open-url", (event, url) => {
      if (!/^https?:\/\//i.test(url) || url.length > 8192) return;
      event.preventDefault();
      if (macUrlsReady) openMacUrl(url);
      else if (pendingMacUrls.length < 8) pendingMacUrls.push(url);
    });
  }
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app
    .whenReady()
    .then(async () => {
      let metadata: PasskeyConfiguration = {};
      try {
        metadata =
          JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).totWebAuthn ?? {};
      } catch {}
      macBrowserLinksEnabled = metadata.browserPasskeys === true;
      passkeyConfiguration = await configurePasskeys(app, process.platform, metadata);
      try {
        browserStorage = earlyStorageError
          ? { status: "unavailable", backend: "invalid-override", message: earlyStorageError }
          : await initializeBrowserStorage(process.platform, safeStorage);
      } catch {
        browserStorage = storageCapability(process.platform, "unavailable", false);
      }
      if (app.isPackaged && process.platform === "linux" && process.env.APPIMAGE) {
        try {
          repairAppImageLauncher(
            join(homedir(), ".local/bin/tot-desktop"),
            process.env.APPIMAGE,
            join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "tot-desktop/tmp"),
          );
        } catch (error) {
          console.warn("Could not repair the managed Tot launcher", error);
        }
      }
      const selected = (await savedConnection()) ?? (await chooseConnection());
      if (!selected) {
        app.quit();
        return;
      }
      origin = serviceOrigin(selected.origin);
      const owned = await installedLocalHost().catch(() => null);
      hostingHere =
        selected.mode === "host" ||
        Boolean(owned && owned.origin === origin && selected.mode === "local");
      await start();
      macUrlsReady = true;
      for (const url of pendingMacUrls.splice(0)) openMacUrl(url);
    })
    .catch((error) => {
      if (!app.isPackaged && process.env.TOT_DESKTOP_VERIFY_DIR) {
        console.error(error);
        app.exit(1);
        return;
      }
      dialog.showErrorBox("Tot could not open", error.message);
      app.quit();
    });
}
