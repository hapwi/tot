import { runeWorkspace } from "./rune-workspace.ts";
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
import { createFloatingBrowser, type FloatingBrowserAction } from "./floating-video.ts";
import type { PreviewAnnotationPayload } from "./browser-annotation-types.ts";
import { applyBrowserAppearance, BROWSER_SESSION_PREFERENCES } from "./browser-session.ts";
import {
  AUTOMATION_VIEWPORT,
  browserCaptureSize,
  browserViewport,
  applyBrowserViewport,
  waitForBrowserViewport,
} from "./browser-viewport.ts";
import { refreshAppImageLauncherIcon, repairAppImageLauncher } from "./appimage-launcher.ts";
import { prepareAppImageUpdate } from "./appimage-prepare.ts";
import { homedir } from "node:os";
import { rm } from "node:fs/promises";
import type {
  DesktopSnapshot,
  BridgeCapability,
  PreviewBounds,
} from "../web/src/lib/workbench-bridge.ts";
import { previewHostIdentity } from "./preview-host.ts";
import type { CreatePreview, DesktopCommand, DesktopRequest, NativePreview } from "./types.ts";
import { browserTabSiteChange } from "./browser-address.ts";
import {
  app,
  BrowserWindow,
  View,
  WebContentsView,
  ipcMain,
  session,
  shell,
  dialog,
  Menu,
  MenuItem,
  safeStorage,
  screen,
  Tray,
  nativeImage,
  nativeTheme,
  type MouseInputEvent,
  type Rectangle,
} from "electron";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import {
  checkpointBrowserUpdate,
  flushBrowserProfile,
  restoreBrowserUpdate,
} from "./browser-profile.ts";
import { BrowserPasswords, browserPasswordOrigin } from "./browser-passwords.ts";
import { openBrowserMenu } from "./browser-menu.ts";
import { BrowserAdBlocker } from "./browser-ad-blocker.ts";
import { capturePage, cropEmulatedPreviewCapture, waitForBrowserCapturePaint } from "./capture.ts";
import { serviceOrigin, browserUrl, trustedSender, previewBounds } from "./guards.ts";
import { macToolbarHoverContains } from "./browser-toolbar-geometry.ts";
import { serviceConnection, servicePage, serviceRecovery } from "./service-startup.ts";
import { updateRecovery, watchFleetUpdate } from "./update-recovery.ts";
import { hostInstallStages, readHostUpdateNotice } from "../src/shared/host-update.ts";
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
  writeAppUpdateHandoff,
  consumeAppUpdateHandoff,
} from "./update-intent.ts";
import { hostUpdateTransport, updateRemoteHost } from "./host-update-client.ts";
import { hostControllerPollMs } from "../src/update-timing.ts";
import { randomUUID } from "node:crypto";
import { DeviceBrowser } from "./device-browser.ts";
import type { DesktopBrowserKey } from "../src/shared/browser-transport.ts";
import { workbenchActionShortcut } from "./workbench-shortcuts.ts";
import { hostUpdateFeedback } from "./host-update-progress.ts";
import type { HostUpdateView } from "./host-update-client.ts";
import { hostUpdateAvailable } from "./host-startup.ts";
import { watchLocalHostUpdate } from "./host-updates.ts";
import { browserPermission, mainWindowPermission } from "./browser-permissions.ts";
import { downloadAllowed } from "./download-security.ts";
import { closeViewContents, desktopLifecycle } from "./lifecycle.ts";
import { macWindowButtonPosition, macWindowChromeCss, windowChrome } from "./window-chrome.ts";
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
  confirm: async (source, profile, site) => {
    if (!window || window.isDestroyed()) return false;
    const result = await dialog.showMessageBox(window, {
      type: "question",
      message: site ? `Import the sign-in session for ${site}?` : "Import browser sessions into Tot on this device?",
      detail: site
        ? `Copy only cookies ${site} can use from ${source} (${profile}) into Tot on this device. This includes cookies shared by its parent domain. Matching cookies in Tot can be replaced. Passwords and passkeys are not copied.`
        : `Copy cookies from ${source} (${profile}) into Tot's shared local browser profile. Existing cookies with the same site, name and path will be replaced. Later browser changes stay separate. The operating system may ask you to unlock or allow cookie-key access. Passwords and passkeys are not copied.`,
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
    case "import-site":
      return cookieImport.startSite(input.sourceId, input.profileId, input.operationId, input.site);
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
const updateCookiesFile = join(userData, "browser-update-cookies");
const passwords = new BrowserPasswords(join(userData, "browser-passwords"), safeStorage);
const adBlocker = new BrowserAdBlocker(
  join(userData, "browser-ad-blocking-exceptions"),
  safeStorage,
);
const getBrowserSession = () => session.fromPartition(BROWSER_SESSION_PREFERENCES.partition);
async function preserveBrowserUpdate(version: string) {
  if (browserStorage.status !== "protected") return;
  const profile = getBrowserSession();
  const probe = new WebContentsView({ webPreferences: { session: profile, sandbox: true } });
  try {
    probe.webContents.debugger.attach("1.3");
    await checkpointBrowserUpdate(profile, updateCookiesFile, safeStorage, version, async () => {
      const result = await probe.webContents.debugger.sendCommand("Network.getAllCookies");
      if (!Array.isArray(result.cookies)) throw new Error("Could not read the browser session.");
      return result.cookies;
    });
  } catch {
    console.warn("Tot could not save session cookies for this update.");
  } finally {
    closeViewContents(probe);
  }
}
const locked = app.requestSingleInstanceLock();
const lifecycle = desktopLifecycle(app, {
  stop: async () => {
    if (browserStorage.status === "protected")
      await flushBrowserProfile(getBrowserSession()).catch(() => {});
    await stopLocalHost();
  },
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
  if (input.type !== "keyDown" || input.alt || !(input.meta || input.control))
    return false;
  const primaryModifier =
    process.platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  const shortcut = input.shift
    ? workbenchActionShortcut({ key, primary: primaryModifier, shift: true, alt: input.alt })
    : key === "m" && primaryModifier
      ? "toggle-mini-chat"
      : key === "w"
        ? "close-tab"
        : key === "t"
          ? "new-browser-tab"
          : null;
  if (!shortcut || (shortcut === "toggle-mini-chat" && !miniChatShortcutEnabled)) return false;
  event.preventDefault();
  if (window && !window.isDestroyed() && !(input.isAutoRepeat && shortcut !== "close-tab")) {
    if (shortcut === "new-browser-tab" && activeTabId) {
      const page = tabs.get(activeTabId);
      if (page) hide(page);
    }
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
const MAX_BROWSER_TABS = 24;
const MAX_AGENT_TABS = 8;
let activeTabId: string | null = null;
let floatingPageCovered = false;
let workAreaSessionId = randomUUID();
let browserAutomation: DeviceBrowser | undefined;
let revision = 1;
let previewHost: DesktopSnapshot["previewHost"] = null;
const capabilities: BridgeCapability[] = [
  "deviceToolbar",
  "annotate",
  "videoPictureInPicture",
  "floatingVideo",
  "floatingPage",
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
  "browserPasswords",
  "browserMenu",
];
const snapshot = (): DesktopSnapshot => ({
  version: 2,
  revision,
  maxTabs: MAX_BROWSER_TABS,
  capabilities,
  previewHost,
  platform: process.platform,
  nativePreview: true,
  automation: browserAutomation?.clientId ? "device" : "manual",
  browserClientId: browserAutomation?.clientId,
  browserError: browserAutomation?.error,
  tabs: [...tabs.values()].map((tab) => ({
    ...tab.state,
    adBlocking: /^https?:\/\//i.test(tab.state.url) ? adBlocker.enabled(tab.state.url) : undefined,
    controlledBy: browserAutomation?.controlOf(tab.state.id) ?? null,
    agentThreadId: tab.state.privateLogin ? undefined : browserAutomation?.threadOf(tab.state.id) ?? tab.browserKey?.threadId,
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
const hide = (tab: NativePreview, toolbarCovered = false) => {
  if (!tab.attached && !tab.toolbarCovered) return;
  tab.toolbarCovered = toolbarCovered;
  if (tab.attached) {
    cancelBrowserAnnotation(tab.view.webContents);
    tab.view.setVisible(false);
    tab.clip.setVisible(false);
    // Remove the native layer on macOS so it can't cover or intercept the shell.
    if (process.platform === "darwin" && window && !window.isDestroyed())
      window.contentView.removeChildView(tab.clip);
    tab.attached = false;
  }
  if (!toolbarCovered && tab.toolbarEdgeHovered) publishToolbarEdge(tab, false);
  syncMacToolbarHover();
  syncBrowserShield();
  // Menus temporarily cover the native guest. Keep its bounds and emulation exactly
  // as displayed so a second overlay cannot capture a resized or reflowed page.
  if (!toolbarCovered) tab.view.webContents.setAudioMuted(!tab.state.videoPictureInPicture);
};
function closeWorkArea() {
  for (const tab of tabs.values()) closeNativeTab(tab);
  activeTabId = null;
  workAreaSessionId = randomUUID();
  emit();
}
function retainBrowserTabsOnShellReload() {
  macWorkbenchExpanded = undefined;
  for (const tab of tabs.values()) {
    tab.state.retainedOnReload = true;
    delete tab.state.revealRequestId;
    hide(tab);
  }
  syncMacWindowControls();
}
function current(id: string) {
  const tab = tabs.get(id);
  if (!tab?.view.webContents || tab.view.webContents.isDestroyed())
    throw new Error("This preview tab has closed.");
  return tab;
}
function navigateHistory(tab: NativePreview, direction: "back" | "forward") {
  const contents = tab.view.webContents;
  if (contents.isDestroyed()) return;
  const history = contents.navigationHistory;
  if (direction === "back" ? history.canGoBack() : history.canGoForward()) {
    tab.state.error = null;
    if (direction === "back") history.goBack();
    else history.goForward();
  }
}
function canUseBrowserHistory(tab: NativePreview) {
  return (
    ((tab.attached && activeTabId === tab.state.id) || tab.floatingWindow?.isFocused() === true) &&
    browserAutomation?.controlOf(tab.state.id) !== "tot"
  );
}
const recentHistoryInput = new WeakMap<NativePreview, { source: string; at: number }>();
function browserHistoryInput(tab: NativePreview, direction: "back" | "forward", source: string) {
  if (!canUseBrowserHistory(tab)) return;
  const now = Date.now();
  const previous = recentHistoryInput.get(tab);
  // Some platforms deliver one physical gesture both as native and guest input.
  if (
    previous &&
    previous.source !== source &&
    now - previous.at < (source === "swipe" || previous.source === "swipe" ? 420 : 140)
  )
    return;
  recentHistoryInput.set(tab, { source, at: now });
  navigateHistory(tab, direction);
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
    loading: wc.isLoading(),
    zoomFactor: wc.getZoomFactor(),
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
  });
  if (tab.state.floatingPage) tab.floatingWindow?.setTitle(tab.state.title);
  emit();
}
async function navigate(tab: NativePreview, value: string, httpReferrer?: Electron.Referrer) {
  const url = browserUrl(value, origin);
  tab.state.error = null;
  tab.state.url = url;
  tab.state.loading = true;
  emit();
  // did-fail-load owns failures. A rejected promise from an older load must not overwrite
  // a newer navigation's state (including a successful redirect or a pressed Back button).
  void tab.view.webContents.loadURL(url, httpReferrer ? { httpReferrer } : undefined).catch(() => {});
}
async function refreshBinding() {
  const response = await fetchHost(`${origin}/api/workbench/capabilities`, {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error("The selected Tot service could not verify this project binding.");
  const capability = await response.json();
  if (!capability.instanceId || !capability.environmentId)
    throw new Error("Tot is reconnecting. Try opening this tab again.");
  const previousHost = previewHostIdentity(previewHost);
  previewHost = {
    instanceId: capability.instanceId,
    environmentId: capability.environmentId,
    locality: origin.startsWith("http:") ? "service-host" : "remote",
  };
  const hostChanged = previousHost !== previewHostIdentity(previewHost);
  const authorizedProjects = new Set(capability.authorizedProjectIds ?? []);
  let cleared = false;
  for (const tab of tabs.values())
    if (
      tab.state.projectId &&
      ((previousHost && hostChanged) ||
        tab.environmentId !== capability.environmentId ||
        !authorizedProjects.has(tab.state.projectId))
    ) {
      tab.state.projectId = null;
      cleared = true;
    }
  if (hostChanged || cleared) emit();
  return capability;
}
const previewReceipts = new Map<string, Pick<CreatePreview, "url" | "projectId">>();
const userCreations = new Map<
  string,
  Pick<CreatePreview, "url" | "projectId" | "expectedHost"> & { promise: Promise<DesktopSnapshot> }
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
    if (saved && (saved.url !== input.url || saved.projectId !== input.projectId ||
      saved.expectedHost !== input.expectedHost))
      throw new Error("This browser opening already has a different project or address.");
    if (!saved) {
      if (userCreations.size >= 1024)
        throw new Error("Restart Tot normally before opening more browser tabs.");
      const promise = createTab(input);
      saved = { url: input.url, projectId: input.projectId, expectedHost: input.expectedHost, promise };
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
  privateLogin = false,
): Promise<DesktopSnapshot> {
  const requestId = input.origin === "tot" ? input.requestId : undefined;
  if (input.origin === "tot" && (typeof requestId !== "string" || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)))
    throw new Error("A stable Tot preview request identity is required.");
  const existingRequest = () => {
    const saved = requestId && previewReceipts.get(requestId);
    if (!saved) return false;
    if (saved.url !== input.url || saved.projectId !== input.projectId)
      throw new Error("This preview request identity has different content.");
    if (![...tabs.values()].some((tab) => tab.state.requestId === requestId))
      throw new Error("This requested preview was already closed or its creation is uncertain.");
    return true;
  };
  if (existingRequest()) return snapshot();
  const url = browserUrl(input?.url ?? "about:blank", origin);
  if (
    input?.projectId != null &&
    (typeof input.projectId !== "string" || input.projectId.length > 1000)
  )
    throw new Error("Invalid project identity.");
  const binding = input.projectId || input.expectedHost ? await refreshBinding() : null;
  if (input.expectedHost && previewHostIdentity(previewHost) !== input.expectedHost)
    throw new Error("The desktop connection changed. Open Browser again in the current project.");
  if (input?.projectId && !binding?.authorizedProjectIds?.includes(input.projectId))
    throw new Error("This project is not authorized by the current Tot connection.");
  if (existingRequest()) return snapshot();
  const backgroundAgent = Boolean(browserKey || (input.origin === "tot" && !input.activate));
  const count = [...tabs.values()].filter((tab) => Boolean(tab.backgroundAgent) === backgroundAgent).length;
  if (count >= (backgroundAgent ? MAX_AGENT_TABS : MAX_BROWSER_TABS))
    throw new Error(backgroundAgent
      ? "Tot has eight background tabs open. Reuse a tab or close an unused one."
      : "Close a browser tab before opening another (24 maximum).");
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
  const clip = new View();
  // Clip the live browser at the overlay edge without resizing its viewport.
  clip.setBorderRadius(1);
  clip.setVisible(false);
  const pageBounds = { x: 0, y: 0, ...AUTOMATION_VIEWPORT };
  clip.setBounds(pageBounds);
  clip.addChildView(view);
  const tab: NativePreview = {
    clip,
    pageBounds,
    toolbarInset: 0,
    watchToolbarEdge: false,
    view,
    browserKey,
    backgroundAgent,
    attached: false,
    environmentId: binding?.environmentId ?? null,
    documentOrigin: null,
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
      ...(privateLogin ? { privateLogin: true } : {}),
    },
  };
  tabs.set(id, tab);
  if (!window || window.isDestroyed()) {
    tabs.delete(id);
    view.webContents.close();
    throw new Error("The Tot window has closed.");
  }
  view.setVisible(false);
  view.setBounds(pageBounds);
  // Wayland guests can return blank if their native surface is reparented.
  if (process.platform !== "darwin") window.contentView.addChildView(clip, 0);
  if (requestId) {
    if (previewReceipts.size >= 256) previewReceipts.delete(previewReceipts.keys().next().value!);
    previewReceipts.set(requestId, { url: input.url, projectId: input.projectId });
  }
  const wc = view.webContents;
  // window.close() and CDP can destroy a guest without going through the workbench.
  wc.once("destroyed", () => {
    if (tabs.get(id) !== tab) return;
    forgetNativeTab(tab);
    emit();
  });
  tab.toggleVideoPictureInPicture = videoPictureInPicture(wc, (active) => {
    if (tabs.get(id) !== tab || wc.isDestroyed()) return;
    tab.state.videoPictureInPicture = active || Boolean(tab.state.floatingVideo);
    wc.setAudioMuted(!tab.attached && !active && !tab.floatingWindow);
    emit();
  });
  if (passkeyConfiguration.browserPasskeys) browserPasskeys.attach(wc, () => window);
  // Initialize an inert renderer, then configure metrics before the first site's scripts
  // choose a responsive layout. Applying renderer-local emulation after load is too late.
  try {
    await wc.loadURL("about:blank");
    if (wc.isDestroyed() || tabs.get(id) !== tab) throw new Error("This browser tab has closed.");
    tab.viewportReady = true;
    await applyViewport(tab);
    await applyBrowserAppearance(view, "system", nativeTheme.shouldUseDarkColors);
  } catch (error) {
    if (tabs.get(id) === tab) {
      if (requestId) previewReceipts.delete(requestId);
      closeNativeTab(tab);
      emit();
    }
    throw error;
  }
  wc.ipc.on("tot:browser-mouse-navigate", (event, input: unknown) => {
    if (
      wc.isDestroyed() ||
      !canUseBrowserHistory(tab) ||
      event.senderFrame !== wc.mainFrame ||
      !input ||
      typeof input !== "object" ||
      !("direction" in input)
    )
      return;
    if (input.direction === "back" || input.direction === "forward")
      browserHistoryInput(
        tab,
        input.direction,
        "source" in input && input.source === "wheel" ? "wheel" : "thumb",
      );
  });
  const acceptsUserFocus = () => canUseBrowserHistory(tab);
  wc.ipc.on("tot:browser-password-field", (event, focused: unknown) => {
    if (event.senderFrame !== wc.mainFrame || focused !== true || tab.state.passwordField) return;
    tab.state.passwordField = true;
    emit();
  });
  wc.on("dom-ready", () => {
    if (tab.state.privateLogin) wc.send("tot:browser-private-sign-in");
  });
  wc.ipc.on("tot:browser-sign-in-username", (event, username: unknown) => {
    if (tab.state.privateLogin && event.senderFrame === wc.mainFrame)
      passwords.rememberUsername(wc, username);
  });
  wc.on("context-menu", (_event, params) => {
    if (!window || window.isDestroyed()) return;
    const privateField = tab.state.privateLogin && params.isEditable;
    if (privateField && tab.state.passwordField && browserPasswordOrigin(wc.getURL())) {
      void command({ type: "passwords", tabId: id }).catch(() => {});
    } else if (privateField || tab.watchToolbarEdge) {
      Menu.buildFromTemplate([
        ...(tab.watchToolbarEdge
          ? [{ label: "Show Browser Toolbar", click: showBrowserToolbar }]
          : []),
        ...(privateField ? ([
          ...(tab.watchToolbarEdge ? [{ type: "separator" as const }] : []),
          { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
        ] satisfies Electron.MenuItemConstructorOptions[]) : []),
      ]).popup({ window });
    }
  });
  // Chromium can send thumb-button history to the outer app even over a guest.
  wc.on("before-mouse-event", (event, mouse) => {
    if (mouse.type === "mouseMove") updateToolbarEdge(tab, mouse);
    const button: string | undefined = mouse.button;
    if (
      (button !== "back" && button !== "forward") ||
      (mouse.type !== "mouseDown" && mouse.type !== "mouseUp")
    )
      return;
    event.preventDefault();
    if (mouse.type === "mouseUp") browserHistoryInput(tab, button, "thumb");
  });
  wc.on("before-input-event", (event, input) => {
    if (!acceptsUserFocus()) return;
    if (tab.state.floatingPage && input.type === "keyDown" && input.control && input.key === "Tab") {
      event.preventDefault();
      const choices = [...tabs.values()].filter(canFloatTab);
      const index = choices.indexOf(tab);
      const next = choices.at((index + (input.shift ? -1 : 1)) % choices.length);
      if (next && tab.floatingWindow) void attachFloatingTab(tab.floatingWindow, next, true).catch(() => {});
      return;
    }
    if (!tab.floatingWindow && interceptWorkbenchTabShortcut(event, input)) return;
    if (
      input.type === "keyDown" &&
      !input.shift &&
      !input.control &&
      ((input.alt && !input.meta && (input.key === "ArrowLeft" || input.key === "ArrowRight")) ||
        (process.platform === "darwin" &&
          input.meta &&
          !input.alt &&
          (input.key === "[" || input.key === "]")))
    ) {
      event.preventDefault();
      navigateHistory(tab, input.key === "ArrowLeft" || input.key === "[" ? "back" : "forward");
      return;
    }
    if (
      input.type === "keyDown" &&
      (input.control || input.meta) &&
      input.key.toLowerCase() === "l"
    ) {
      event.preventDefault();
      if (!tab.floatingWindow && activeTabId === tab.state.id && window && !window.isDestroyed()) {
        window.webContents.focus();
        window.webContents.send("tot:browser-focus-address");
      }
    }
  });
  wc.on("did-start-navigation", (_event, url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return;
    tab.state.passwordField = false;
    tab.state.error = null;
    tab.state.url = url;
    sync(tab);
  });
  wc.on("page-favicon-updated", (_event, icons) => {
    const favicon = icons.find((value) => {
      const protocol = URL.parse(value)?.protocol;
      return protocol === "http:" || protocol === "https:" || protocol === "data:";
    });
    if (!favicon || favicon === tab.state.favicon) return;
    tab.state.favicon = favicon;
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
  wc.on("did-navigate", (_event, url) => {
    // Keep the tab's identity through same-site loads. Only a committed site change resets it.
    const site = browserTabSiteChange(url, tab.documentOrigin);
    if (site) {
      tab.documentOrigin = site.origin;
      tab.state.title = site.title;
      tab.state.favicon = site.favicon;
    }
    sync(tab);
  });
  wc.on("did-navigate-in-page", (_event, _url, mainFrame) => {
    if (mainFrame) sync(tab);
  });
  wc.on("page-title-updated", (_event, title) => {
    if (!title.trim() || title === tab.state.title) return;
    tab.state.title = title;
    sync(tab);
  });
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
  wc.setWindowOpenHandler(({ url: target, disposition, postBody, referrer }) => {
    try {
      if (tab.state.privateLogin) {
        void createTab({ url: target, origin: "popup", activate: true }, undefined, true).catch(
          () => {},
        );
        return { action: "deny" };
      }
      const foreground = acceptsUserFocus();
      if (!foreground && browserAutomation?.controlOf(id) === "tot" &&
          disposition === "foreground-tab" && !postBody && /^https?:\/\//i.test(target) &&
          new URL(target).origin === new URL(wc.getURL()).origin) {
        void navigate(tab, target, referrer).catch(() => {});
        return { action: "deny" };
      }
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
    if (!privateLogin && browserAutomation?.clientId)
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
  "passwords",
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
    case "adBlocking":
      adBlocker.toggle(wc.getURL());
      break;
    case "passwords": {
      if (
        !window ||
        window.isDestroyed() ||
        !window.isFocused() ||
        activeTabId !== tab.state.id ||
        !browserPasswordOrigin(wc.getURL()) ||
        browserStorage.status !== "protected"
      )
        throw new Error("Open the sign-in page over HTTPS to use saved passwords.");
      if (!tab.state.privateLogin) {
        tab.state.privateLogin = true;
        browserAutomation?.makePrivate({ id: tab.state.id, wc });
        wc.send("tot:browser-private-sign-in");
        emit();
      }
      const owner = window;
      await passwords.open(
        wc,
        owner,
        () =>
          !owner.isDestroyed() &&
          activeTabId === tab.state.id &&
          tab.state.privateLogin === true &&
          browserStorage.status === "protected",
      );
      break;
    }
    case "takeOver":
      if (!browserAutomation?.takeOver(tab.state.id)) throw new Error("Tot is not using this tab.");
      break;
    case "handBack":
      if (tab.floatingWindow)
        throw new Error("Return the page to its tab before handing control back.");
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
    case "forward":
      navigateHistory(tab, input.type);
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
      const previous = tab.state.colorScheme;
      tab.state.colorScheme = input.value;
      try {
        await applyBrowserAppearance(tab.view, input.value, nativeTheme.shouldUseDarkColors);
      } catch (error) {
        if (tab.state.colorScheme === input.value) tab.state.colorScheme = previous;
        throw error;
      }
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
  tabs.delete(tab.state.id);
  if (tab.floatingWindow && !tab.floatingWindow.isDestroyed()) tab.floatingWindow.close();
  if (window && !window.isDestroyed()) window.contentView.removeChildView(tab.clip);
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
let macToolbarHover: ReturnType<typeof setInterval> | undefined;
let macWorkbenchExpanded: boolean | undefined;
let macBrowserButtonsHidden: boolean | undefined;

function showBrowserToolbar() {
  if (window && !window.isDestroyed())
    window.webContents.send("tot:workbench-shortcut", "show-browser-toolbar");
}

function publishToolbarEdge(tab: NativePreview, hovered: boolean) {
  if (tab.toolbarEdgeHovered === hovered) return;
  tab.toolbarEdgeHovered = hovered;
  if (window && !window.isDestroyed())
    window.webContents.send("tot:browser-toolbar-edge", tab.state.id, hovered);
}

function updateToolbarEdge(tab: NativePreview, mouse: MouseInputEvent) {
  if (
    process.platform === "darwin" ||
    !tab.attached ||
    tab.state.id !== activeTabId ||
    !tab.watchToolbarEdge ||
    tab.floatingWindow ||
    !window ||
    window.isDestroyed()
  )
    return;
  // Widget coordinates can start at an embedded frame in the middle of the page.
  // Use the event and window's shared coordinate space, including Wayland's window origin.
  const { globalX, globalY } = mouse;
  const { x: windowX, y: windowY } = window.getContentBounds();
  const { x, y, width } = tab.pageBounds;
  const left = windowX + x;
  const top = windowY + y;
  const edgeHeight = 8;
  publishToolbarEdge(
    tab,
    tab.toolbarInset < edgeHeight &&
      globalX !== undefined && globalY !== undefined &&
      globalX >= left && globalX < left + width &&
      globalY >= top && globalY < top + edgeHeight,
  );
}

function macToolbarTarget() {
  const tab = activeTabId ? tabs.get(activeTabId) : undefined;
  if (
    !window ||
    window.isDestroyed() ||
    !window.isVisible() ||
    window.isMinimized() ||
    !(tab?.attached || tab?.toolbarCovered) ||
    !tab.watchToolbarEdge ||
    tab.floatingWindow
  )
    return;
  return { owner: window, tab };
}

function syncMacToolbarHover() {
  if (process.platform !== "darwin") return;
  if (!macToolbarTarget()) {
    clearInterval(macToolbarHover);
    macToolbarHover = undefined;
    return;
  }
  // macOS can route the pointer to the page, shell or title bar. Track the
  // physical edge independently while a focused tab uses the floating toolbar.
  macToolbarHover ??= setInterval(() => {
    const target = macToolbarTarget();
    if (!target) {
      syncMacToolbarHover();
      return;
    }
    const { owner, tab } = target;
    const content = owner.getContentBounds();
    const pointer = screen.getCursorScreenPoint();
    const { x, y, width, height } = tab.toolbarBounds ?? {
      ...tab.pageBounds,
      height: tab.toolbarInset,
    };
    publishToolbarEdge(
      tab,
      macToolbarHoverContains(
        pointer,
        { x: content.x + x, y: content.y + y, width, height },
        owner.getBounds().y,
      ),
    );
  }, 50);
}

function syncMacWindowControls() {
  if (process.platform !== "darwin" || !window || window.isDestroyed() || window.isFullScreen()) return;
  const tab = activeTabId ? tabs.get(activeTabId) : undefined;
  // Older renderers still send the expanded flag with the attached browser.
  const hidden = macWorkbenchExpanded ?? Boolean(tab?.attached && tab.hideBrowserWindowControls);
  const changed = macBrowserButtonsHidden !== hidden;
  if (changed) {
    window.setWindowButtonVisibility(!hidden);
    macBrowserButtonsHidden = hidden;
  }
  if (hidden) return;
  const desired = macWindowButtonPosition(window.webContents.getZoomFactor());
  const current = window.getWindowButtonPosition();
  if (changed || current?.x !== desired.x || current?.y !== desired.y)
    window.setWindowButtonPosition(desired);
}

function syncBrowserShield() {
  if (!window || window.isDestroyed()) return;
  syncMacWindowControls();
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
    view.webContents.on("before-input-event", interceptWorkbenchTabShortcut);
    view.webContents.on("before-mouse-event", (_event, mouse) => {
      const active = activeTabId ? tabs.get(activeTabId) : undefined;
      if (active && mouse.type === "mouseMove") updateToolbarEdge(active, mouse);
    });
    void view.webContents
      .loadURL("data:text/html,<style>html{background:transparent;cursor:default}</style>")
      .catch(() => {});
    browserShield = { view, window };
  }
  const shield = browserShield.view;
  if (window.contentView.children[window.contentView.children.indexOf(cover.clip) + 1] !== shield) {
    if (window.contentView.children.includes(shield)) window.contentView.removeChildView(shield);
    window.contentView.addChildView(shield, window.contentView.children.indexOf(cover.clip) + 1);
  }
  const rectangle = cover.clip.getBounds();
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
async function applyViewport(tab: NativePreview, moved = false) {
  const wc = tab.view.webContents;
  if (wc.isDestroyed() || !tab.viewportReady) return;
  const viewport = tab.floatingWindow
    ? null
    // The background automation canvas is a fallback. Visible tabs emulate a device only on request.
    : (tab.state.viewport ?? (!tab.attached && !tab.toolbarCovered ? AUTOMATION_VIEWPORT : null));
  const updated = await applyBrowserViewport(wc, viewport, tab.view.getBounds());
  // Repaint the guest at its final scale and position. The old Mac surface can
  // otherwise keep painting beyond the resized view until the tab reattaches.
  if (process.platform === "darwin" && tab.attached && !wc.isDestroyed() && (updated || (moved && viewport)))
    wc.invalidate();
}
function layoutBrowserPage(tab: NativePreview, rectangle: Rectangle, toolbarInset: number) {
  const inset = Math.min(toolbarInset, Math.max(0, rectangle.height - 1));
  if (tab.toolbarInset > inset) tab.toolbarEdgeHovered = undefined;
  const clip = { ...rectangle, y: rectangle.y + inset, height: rectangle.height - inset };
  // A Mac WebContentsView can paint past its parent clip. Keep the native page itself below the chrome.
  const page = process.platform === "darwin"
    ? { x: 0, y: 0, width: clip.width, height: clip.height }
    : { x: 0, y: -inset, width: rectangle.width, height: rectangle.height };
  const previousClip = tab.clip.getBounds();
  const previousPage = tab.view.getBounds();
  const clipChanged = Object.keys(clip).some(
    (key) => clip[key as keyof Rectangle] !== previousClip[key as keyof Rectangle],
  );
  const pageChanged = Object.keys(page).some(
    (key) => page[key as keyof Rectangle] !== previousPage[key as keyof Rectangle],
  );
  if (clipChanged) tab.clip.setBounds(clip);
  if (pageChanged) tab.view.setBounds(page);
  tab.pageBounds = rectangle;
  tab.toolbarInset = inset;
  return clipChanged || pageChanged;
}

async function bounds(input: PreviewBounds) {
  // React cleanup can arrive after the close command has already removed its native tab.
  if (input?.visible === false && !tabs.has(input.tabId)) return;
  const tab = current(input?.tabId);
  if (tab.floatingWindow) return;
  if (!window || window.isDestroyed()) throw new Error("The Tot window has closed.");
  if (typeof input.visible !== "boolean") throw new Error("Invalid preview visibility.");
  if (input.toolbar && (!Number.isFinite(input.toolbar.inset) || input.toolbar.inset < 0))
    throw new Error("Invalid browser toolbar position.");
  const zoom = window.webContents.getZoomFactor();
  const size = window.getContentSize();
  const mac = process.platform === "darwin";
  const rectangle = previewBounds(input.bounds, size, zoom, mac ? "inside" : "nearest");
  if (
    !input.visible ||
    tab.state.id !== activeTabId ||
    rectangle.width < 1 ||
    rectangle.height < 1
  ) {
    const coveredEdge =
      mac && !input.visible && tab.watchToolbarEdge &&
      tab.state.id === activeTabId && input.toolbar?.edge;
    if (coveredEdge) tab.toolbarBounds = previewBounds(coveredEdge, size, zoom);
    hide(tab, Boolean(coveredEdge));
    if (coveredEdge && !tab.state.privateLogin && rectangle.width > 0 && rectangle.height > 0) {
      const moved = layoutBrowserPage(tab, rectangle, 0);
      if (moved) {
        await applyViewport(tab);
        if (!tab.view.webContents.isDestroyed()) tab.view.webContents.invalidate();
      }
    }
    return;
  }
  // Native guests paint above the shell, outside the workbench's CSS clip.
  const cssRadius = input.cornerRadius ?? 0;
  const radius = Number.isFinite(cssRadius)
    ? Math.max(
        0,
        Math.min(
          (mac ? Math.ceil : Math.round)(cssRadius * zoom),
          Math.floor(Math.min(rectangle.width, rectangle.height) / 2),
        ),
      )
    : 0;
  if (tab.cornerRadius !== radius) {
    if (mac) tab.clip.setBorderRadius(radius);
    tab.view.setBorderRadius(radius);
    tab.cornerRadius = radius;
  }
  const watch = Boolean(input.toolbar);
  if (watch !== tab.watchToolbarEdge) tab.toolbarEdgeHovered = undefined;
  tab.watchToolbarEdge = watch;
  tab.toolbarBounds = input.toolbar?.edge && previewBounds(input.toolbar.edge, size, zoom);
  tab.hideBrowserWindowControls = input.toolbar?.hideWindowControls === true;
  const moved = layoutBrowserPage(tab, rectangle, Math.round((input.toolbar?.inset ?? 0) * zoom));
  const resuming = !tab.attached;
  if (!tab.attached) {
    if (!tab.toolbarCovered) tab.toolbarEdgeHovered = undefined;
    tab.toolbarCovered = false;
    if (process.platform === "darwin") window.contentView.addChildView(tab.clip, 0);
    tab.clip.setVisible(true);
    tab.view.setVisible(true);
    tab.attached = true;
    tab.view.webContents.invalidate();
  }
  syncMacToolbarHover();
  syncBrowserShield();
  await applyViewport(tab, moved && !resuming);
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

function canFloatTab(tab: NativePreview) {
  return (
    tabs.get(tab.state.id) === tab &&
    tab.viewportReady === true &&
    !tab.view.webContents.isDestroyed() &&
    browserAutomation?.controlOf(tab.state.id) !== "tot" &&
    /^https?:\/\//i.test(tab.state.url)
  );
}

async function attachFloatingTab(
  floating: NonNullable<NativePreview["floatingWindow"]>,
  tab: NativePreview,
  page: boolean,
) {
  const owner = window;
  if (!owner || owner.isDestroyed() || floating.isDestroyed() || !canFloatTab(tab)) return false;
  if (tab.floatingWindow === floating) return true;
  const guest = tab.view;
  const contents = guest.webContents;
  const previousBounds = guest.getBounds();
  hide(tab);
  floating.attach(guest, () => {
    tab.floatingWindow = undefined;
    tab.state.floatingPage = false;
    if (tab.state.floatingVideo) {
      tab.state.floatingVideo = false;
      tab.state.videoPictureInPicture = false;
    }
    if (!contents.isDestroyed() && !owner.isDestroyed() && tabs.get(tab.state.id) === tab) {
      guest.setVisible(false);
      contents.setAudioMuted(!tab.state.videoPictureInPicture);
      guest.setBounds(previousBounds);
      tab.clip.addChildView(guest);
      void applyViewport(tab).catch(() => {});
    }
    emit();
  });
  tab.floatingWindow = floating;
  tab.state.floatingPage = page;
  if (page) floating.setTitle(tab.state.title);
  else {
    tab.state.floatingVideo = true;
    tab.state.videoPictureInPicture = true;
  }
  browserAutomation?.takeOver(tab.state.id);
  tab.cornerRadius = undefined;
  guest.setBorderRadius(0);
  emit();
  try {
    await applyViewport(tab);
    if (contents.isDestroyed() || floating.isDestroyed() || tab.floatingWindow !== floating)
      return false;
    contents.setAudioMuted(false);
    guest.setVisible(true);
    floating.show(floatingPageCovered);
    if (!page || !floatingPageCovered) contents.focus();
    contents.invalidate();
    return true;
  } catch {
    if (!floating.isDestroyed() && tab.floatingWindow === floating) floating.close();
    return false;
  }
}

function floatingBrowserAction(
  floating: NonNullable<NativePreview["floatingWindow"]>,
  action: FloatingBrowserAction,
) {
  const tab = [...tabs.values()].find((candidate) => candidate.floatingWindow === floating);
  if (!tab || !canFloatTab(tab)) return;
  if (action === "back" || action === "forward") navigateHistory(tab, action);
  else if (action === "reload") tab.view.webContents.reload();
  else {
    Menu.buildFromTemplate(
      [...tabs.values()].filter(canFloatTab).map((target) => ({
        label: target.state.title.slice(0, 100),
        type: "checkbox",
        checked: target === tab,
        click: () => void attachFloatingTab(floating, target, true).catch(() => {}),
      })),
    ).popup({ window: floating.window });
  }
}

async function openFloatingBrowser(tab: NativePreview, ratio: number, page = false) {
  const owner = window;
  if (!owner || owner.isDestroyed() || activeTabId !== tab.state.id || !canFloatTab(tab))
    return false;
  const existing = [...tabs.values()].find((candidate) => candidate.floatingWindow);
  if (page && existing?.state.floatingPage && existing.floatingWindow)
    return attachFloatingTab(existing.floatingWindow, tab, true);
  existing?.floatingWindow?.close();
  const floating = createFloatingBrowser(owner, {
    ratio,
    onAction: page ? (action) => floatingBrowserAction(floating, action) : undefined,
  });
  try {
    return await attachFloatingTab(floating, tab, page);
  } finally {
    if (
      !floating.isDestroyed() &&
      ![...tabs.values()].some((candidate) => candidate.floatingWindow === floating)
    )
      floating.close();
  }
}
async function start() {
  let systemDark = nativeTheme.shouldUseDarkColors;
  const updateBrowserBackgrounds = () => {
    const dark = nativeTheme.shouldUseDarkColors;
    if (dark === systemDark) return;
    systemDark = dark;
    for (const tab of tabs.values()) {
      if (tab.state.colorScheme === "system" && tab.viewportReady)
        void applyBrowserAppearance(tab.view, "system", dark).catch(() => {});
    }
  };
  nativeTheme.on("updated", updateBrowserBackgrounds);
  app.once("will-quit", () => nativeTheme.off("updated", updateBrowserBackgrounds));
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
  let remoteUpdateRunning = false;
  const updateRemote = async (version: string, hostBeforeRelaunch?: HostUpdateView) => {
    let restarting = false;
    remoteUpdateRunning = true;
    try {
      await updateRemoteHost({
        version,
        original: hostBeforeRelaunch,
        transport: hostUpdateTransportForConnection,
        progress: (reason, percent, phase) => {
          updates.setHostUpdate({
            phase: "waiting",
            version,
            reason,
            ...(percent === undefined ? {} : { progress: percent }),
          });
          if (!restarting && phase === "reconnecting") {
            restarting = true;
            updateScreen.install("Restarting your Tot host");
          }
        },
      });
      // The host may now serve a different client. A combined update will load it
      // after app replacement instead of booting a second web document here.
      if (!hostBeforeRelaunch) restoreUpdatedConversation();
      else if (restarting) updateScreen.install("Installing the update");
    } catch (error) {
      if (restarting) resumeAfterInterruptedUpdate();
      throw error;
    } finally {
      remoteUpdateRunning = false;
      updates.setHostUpdate(undefined);
    }
  };
  const updateIntentFile = join(userData, "update-intent.json");
  const appUpdateHandoffFile = join(userData, "app-update-handoff.json");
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
  let preparingAppUpdate = false;
  let announcedAppUpdate: string | undefined;
  const authorizeHostUpdate = async (version: string) => {
    if (!hostingHere) {
      const host = await hostUpdateTransportForConnection();
      if (host.backendVersion !== version || host.appVersion !== version)
        await updateRemote(version, host);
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
    const host = await reportHostUpdate({ localTarget: version }).catch(() => null);
    if (host?.request?.version === version && host.request.phase === "installing")
      announcedAppUpdate = host.request.id;
  };
  const updates = new DesktopUpdates({
    beforeInstall: authorizeHostUpdate,
    beforeRestart: async (version) => {
      await preserveBrowserUpdate(version);
      if (!hostingHere)
        await writeAppUpdateHandoff(appUpdateHandoffFile, version, origin).catch(() => {});
    },
    // A Linux AppImage update is unpacked while Tot still runs, so the restart skips that step.
    ...(app.isPackaged && process.platform === "linux" && process.env.APPIMAGE_EXTRACT_AND_RUN
      ? { prepareInstall: (file: string) => prepareAppImageUpdate(file) }
      : {}),
    afterInstallFailure: async (version) => {
      rmSync(updateCookiesFile, { force: true });
      if (!hostingHere) {
        await rm(appUpdateHandoffFile, { force: true }).catch(() => {});
        if (updateScreen.active) restoreUpdatedConversation();
        return;
      }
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
      if (announcedAppUpdate) {
        const requestId = announcedAppUpdate;
        announcedAppUpdate = undefined;
        await reportHostUpdate({ requestId, phase: "error", error: updates.state.error }).catch(
          () => {},
        );
      }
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
            if (updateScreen.active || reason === hostInstallStages.stopping)
              updateScreen.install(reason);
          });
        } finally {
          hostInstallerRunning = false;
        }
        if (!result.deferred && result.version !== app.getVersion())
          throw new Error("The Tot update did not finish. Retry the update before continuing.");
        return result;
      };
      const finish = async () => {
        restoreUpdatedConversation();
        const intent = await readUpdateIntent(updateIntentFile);
        if (intent) await clearUpdateIntent(updateIntentFile, intent);
      };
      const result = await install();
      cancelHostUpdate();
      cancelHostUpdate = watchLocalHostUpdate({
        initial: result,
        install,
        finish,
        emit: (status) => {
          updates.setHostUpdate(status);
          if (status && updateScreen.active) resumeAfterInterruptedUpdate();
        },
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
      if (updateScreen.active) resumeAfterInterruptedUpdate();
    } finally {
      updatingHost = false;
    }
    return updates.state;
  };
  const channelMenuItems: MenuItem[] = [];
  const channels = runeWorkspace(origin, (busy) => {
    for (const item of channelMenuItems) item.enabled = !busy;
  }, (page) => {
    if (!window || window.isDestroyed() || URL.parse(window.webContents.getURL())?.origin !== origin) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    window.webContents.send("tot:workbench-shortcut", page);
  });
  app.once("before-quit", () => channels.close());
  const changeConnection = async () => {
    if (await chooseConnection(window, { origin })) {
      channels.close();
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
    { role: "viewMenu", id: "view" },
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
  for (const menu of [normalMenu, miniChatMenu]) {
    const view = menu?.getMenuItemById("view")?.submenu;
    if (!view) continue;
    view.insert(
      0,
      new MenuItem({
        label: "Toggle Browser Toolbar",
        accelerator: "CommandOrControl+Shift+L",
        click: (_item, focused) => {
          if (window && focused === window)
            window.webContents.send("tot:workbench-shortcut", "toggle-browser-toolbar");
        },
      }),
    );
    if (app.isPackaged) {
      const item = new MenuItem({
        label: "Project Channels",
        click: () => {
          if (!window || window.isDestroyed() || connectionScreen?.visible) {
            dialog.showErrorBox("Channels could not open", "Reconnect to the Tot host first.");
            return;
          }
          void channels.open();
        },
      });
      channelMenuItems.push(item);
      view.insert(0, item);
    }
    view.insert(app.isPackaged ? 2 : 1, new MenuItem({ type: "separator" }));
  }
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
    await adBlocker
      .install(browserSession, join(directory, "browser-filter-lists.txt.gz"))
      .catch(() => console.warn("Tot could not load the bundled ad-blocking filters."));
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
      backgroundThrottling: false,
    },
  });
  const presentWindow = rememberWindowState(window, windowStateFile, {
    ...initialBounds,
    maximized,
    fullscreen,
  });
  lifecycle.mainWindowOpened();
  window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) {
      enableMiniChatShortcut(false);
      retainBrowserTabsOnShellReload();
    }
  });
  window.webContents.on("render-process-gone", retainBrowserTabsOnShellReload);
  window.webContents.on("before-input-event", interceptWorkbenchTabShortcut);
  window.webContents.on("zoom-changed", () => setImmediate(syncMacWindowControls));
  window.on("leave-full-screen", () => {
    macBrowserButtonsHidden = undefined;
    syncBrowserShield();
  });
  window.on("focus", syncMacToolbarHover);
  window.on("blur", syncMacToolbarHover);
  window.on("show", syncMacToolbarHover);
  window.on("restore", syncMacToolbarHover);
  if (process.platform === "darwin")
    window.on("swipe", (event, direction) => {
      const tab = activeTabId ? tabs.get(activeTabId) : undefined;
      if (!tab || !canUseBrowserHistory(tab) || (direction !== "left" && direction !== "right"))
        return;
      event.preventDefault();
      browserHistoryInput(tab, direction === "left" ? "back" : "forward", "swipe");
    });
  window.on("app-command", (event, action) => {
    if (action !== "browser-backward" && action !== "browser-forward") return;
    const tab = activeTabId ? tabs.get(activeTabId) : undefined;
    if (!tab || !tab.attached) return;
    event.preventDefault();
    browserHistoryInput(tab, action === "browser-backward" ? "back" : "forward", "app-command");
  });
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
      case "conversation-ready":
        // Older host interfaces still send this. The app no longer waits for it.
        return !overlayCaller;
      case "fleet-host-update": {
        if (overlayCaller || hostingHere || remoteUpdateRunning) return;
        const notice = request.notice === null ? null : readHostUpdateNotice(request.notice);
        if (notice !== undefined) observeFleetUpdate(notice);
        return;
      }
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
      case "browser-menu": {
        if (overlayCaller || activeTabId !== request.input?.tabId) return null;
        const tab = current(request.input.tabId);
        return openBrowserMenu(
          window,
          {
            ...tab.state,
            adBlocking: adBlocker.enabled(tab.state.url),
            controlledBy: browserAutomation?.controlOf(tab.state.id),
          },
          request.input,
        );
      }
      case "browser-float-covered":
        if (overlayCaller || typeof request.covered !== "boolean") return;
        floatingPageCovered = request.covered;
        for (const tab of tabs.values()) tab.floatingWindow?.setCovered(floatingPageCovered);
        return;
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
        if (tab.floatingWindow) {
          tab.floatingWindow.close();
          return "closed";
        }
        const canOpen = () =>
          activeTabId === tab.state.id && canFloatTab(tab) && !tab.floatingWindow;
        const floatPage = async () =>
          (await openFloatingBrowser(tab, 1.5, true)) ? "opened" : "blocked";
        if (!canOpen()) return;
        if (request.input.page === true) return floatPage();
        if (tab.state.privateLogin) return;
        return tab.toggleVideoPictureInPicture?.(
          canOpen,
          (ratio) => openFloatingBrowser(tab, ratio),
          request.input.feed === true,
        );
      }
      case "pick": {
        const tab = current(request.input.tabId);
        if (tab.state.privateLogin)
          throw new Error("Close the private sign-in tab before sharing a page.");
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
        return refreshBinding().then(
          () => snapshot(),
          () => ({ ...snapshot(), previewHost: null }),
        );
      case "create":
        return create(request.input);
      case "command":
        return command(request.input);
      case "bounds":
        return bounds(request.input);
      case "workbench-expanded":
        if (overlayCaller || typeof request.expanded !== "boolean")
          throw new Error("Workbench layout requires the main window.");
        if (process.platform === "darwin") {
          macWorkbenchExpanded = request.expanded;
          syncMacWindowControls();
        }
        return;
      case "capture": {
        const tab = current(request.input.tabId);
        if (tab.state.privateLogin)
          throw new Error("Close the private sign-in tab before sharing a page.");
        if (request.input.display !== true) await waitForBrowserCapturePaint(tab.view.webContents);
        const painted = browserCaptureSize(tab.view.webContents);
        const image = await capturePage(tab.view.webContents, () =>
          tabs.get(tab.state.id) === tab && browserCaptureSize(tab.view.webContents) === painted,
          { stayHidden: true },
        );
        const frame = painted ? cropEmulatedPreviewCapture(
          image,
          painted,
          screen.getDisplayMatching((tab.floatingWindow?.window ?? window).getBounds()).scaleFactor,
        ) : image;
        return {
          dataUrl: frame.toDataURL(),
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
        const moved = layoutBrowserPage(
          tab,
          previewBounds(tab.pageBounds, window.getContentSize()),
          tab.toolbarInset,
        );
        void applyViewport(tab, moved).catch(() => {});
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
    for (const tab of closingTabs) {
      if (tab.floatingWindow && !tab.floatingWindow.isDestroyed()) tab.floatingWindow.close();
      closeViewContents(tab.view);
    }
    composerRequested = false;
    closeViewContents(composerView);
    composerView = null;
    annotationQueue.clear();
    window = null;
    macWorkbenchExpanded = undefined;
    macBrowserButtonsHidden = undefined;
    floatingPageCovered = false;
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
      if (desktopWindow.isDestroyed()) return;
      await desktopWindow.loadURL(origin);
      if (!desktopWindow.isDestroyed()) {
        desktopWindow.webContents.backgroundThrottling = true;
        // Like T3's did-finish-load fallback, a loaded page must be shown even
        // when Electron never emits ready-to-show on Linux.
        presentWindow();
      }
    },
    closed: () => desktopWindow.isDestroyed(),
  });
  const updateChecks = backgroundUpdateChecks(async () => {
    if (
      desktopWindow.isDestroyed() ||
      updateScreen.active ||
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
    clearTimeout(monitor);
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
          if (updateScreen.awaitingReceipt) void loadService();
          else watchService();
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
      if (updateScreen.awaitingReceipt) {
        const view = await hostUpdateTransportForConnection().catch(() => null);
        if (
          view &&
          (view.request?.phase !== "completed" ||
            (view.backendVersion === view.request.version &&
              view.appVersion === view.request.version))
        ) {
          const notice = readHostUpdateNotice(view);
          if (notice) observeFleetUpdate(notice);
        }
      }
      if (!desktopWindow.isDestroyed()) {
        updateChecks.ready();
        watchService();
      }
    },
    show: (state) => {
      updateScreen.connection(state);
    },
    hide: () => {
      if (!page.needsLoad) updateScreen.connected();
    },
    closed: () => desktopWindow.isDestroyed(),
  });
  const serviceScreen = createServiceScreen(desktopWindow, {
    origin,
    ready: presentWindow,
    retry: () => {
      updateScreen.retry();
      void loadService(true);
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
  const updateScreen = updateRecovery({
    show: (state) => {
      channels.close();
      serviceScreen.show(state);
      syncComposerOverlay();
    },
    hide: () => {
      serviceScreen.hide();
    },
  });
  const loadService = async (retry = false) => {
    clearTimeout(monitor);
    let pending = retry ? recovery.retry() : recovery.recover();
    while (pending) {
      await pending;
      // A merge of reconnect requests may have joined a document whose load just
      // finished. Recheck the revision before treating that older load as recovery.
      if (desktopWindow.isDestroyed() || !page.needsLoad) return;
      pending = recovery.recover();
    }
  };
  const restoreUpdatedConversation = () => {
    if (desktopWindow.isDestroyed()) return;
    // Invalidate before recovery starts so an initial load and an update reload
    // coalesce into a single navigation on the verified host.
    page.failed();
    updateScreen.restore();
    void loadService();
  };
  const resumeAfterInterruptedUpdate = () => {
    updateScreen.stop();
    void loadService();
  };
  const observeFleetUpdate = watchFleetUpdate({
    waiting: () => {
      if (!updateScreen.active) updateScreen.restore(true);
      void loadService();
    },
    completed: restoreUpdatedConversation,
    interrupted: resumeAfterInterruptedUpdate,
  });
  desktopWindow.on("closed", () => {
    channels.close();
    updateChecks.close();
    clearTimeout(monitor);
    recovery.close();
    updateScreen.stop();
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
        .filter(
          (tab) =>
            !tab.state.privateLogin && tab.view.webContents && !tab.view.webContents.isDestroyed(),
        )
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
    revealPage: (tabId) => {
      const tab = current(tabId);
      tab.state.revealRequestId = randomUUID();
      activate(tabId);
      emit();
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
      if (!tab.attached && !tab.toolbarCovered && !tab.floatingWindow) {
        // A background tab needn't fit into its last visible (possibly much narrower) pane.
        const size = { x: 0, y: 0, ...(viewport ?? AUTOMATION_VIEWPORT) };
        tab.clip.setBounds(size);
        tab.view.setBounds(size);
      }
      await applyViewport(tab);
      emit();
      await waitForBrowserViewport(tab.view.webContents);
      return tab.view.webContents.executeJavaScript("({ width: innerWidth, height: innerHeight })");
    },
    displayScale: (tabId) =>
      screen.getDisplayMatching((tabs.get(tabId)?.floatingWindow?.window ?? desktopWindow).getBounds()).scaleFactor,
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
      updateScreen.install("Installing the update");
      await updateLocalHost(true);
    }
  } else if (
    await consumeAppUpdateHandoff(appUpdateHandoffFile, app.getVersion(), origin).catch(() => false)
  ) {
    updateScreen.restore();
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
      if (browserStorage.status === "protected") {
        await restoreBrowserUpdate(
          getBrowserSession(),
          updateCookiesFile,
          safeStorage,
          app.getVersion(),
        ).catch(() => console.warn("Tot could not restore the browser session after its update."));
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
        try {
          refreshAppImageLauncherIcon(
            process.env.APPIMAGE,
            join(directory, "icon.png"),
            process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"),
          );
        } catch (error) {
          console.warn("Could not refresh the managed Tot launcher icon", error);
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
