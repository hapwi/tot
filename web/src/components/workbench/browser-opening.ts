import { machineStorageKey } from "../../lib/machines.ts";
import { previewHostIdentity } from "../../../../desktop/preview-host.ts";
import {
  hasCapability,
  type DesktopBridge,
  type DesktopSnapshot,
} from "../../lib/workbench-bridge.ts";

type Creation =
  | { kind: "creating"; promise: Promise<string> }
  | { kind: "created"; tabId: string }
  | { kind: "failed"; message: string };
export type PendingBrowser = {
  surfaceId: string;
  projectId: string | null;
  manual: boolean;
  cancelled: boolean;
  navigation: string | null;
  bound: boolean;
  address: string;
  intent: string | null;
  restored?: boolean;
  creation?: Creation;
};
const pending = new Map<string, PendingBrowser>();
let creationQueue: Promise<void> = Promise.resolve();
const storageKey = (key: string) => machineStorageKey(`tot:browser-opening:v1:${key}`);

export function pendingBrowser(
  key: string,
  surfaceId: string,
  projectId: string | null,
): PendingBrowser {
  let value = pending.get(key);
  if (!value) {
    value = {
      surfaceId,
      projectId,
      manual: false,
      cancelled: false,
      navigation: null,
      bound: false,
      address: "",
      intent: null,
    };
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey(key)) ?? "null");
      if (saved) {
        value.restored = true;
        value.projectId = typeof saved.projectId === "string" ? saved.projectId : null;
        value.manual = Boolean(saved.manual);
        value.address = typeof saved.address === "string" ? saved.address : "";
        value.navigation = typeof saved.navigation === "string" ? saved.navigation : null;
        if (typeof saved.tabId === "string")
          value.creation = { kind: "created", tabId: saved.tabId };
        else if (saved.attempted)
          value.creation = {
            kind: "failed",
            message: "This opening was interrupted. Close this tab and open Browser again.",
          };
      }
    } catch {}
    pending.set(key, value);
  }
  return value;
}
export function savePendingBrowser(key: string, value: PendingBrowser) {
  try {
    sessionStorage.setItem(
      storageKey(key),
      JSON.stringify({
        projectId: value.projectId,
        manual: value.manual,
        address: value.address,
        navigation: value.navigation,
        attempted: Boolean(value.creation),
        tabId: value.creation?.kind === "created" ? value.creation.tabId : null,
      }),
    );
  } catch {}
}

export async function createPendingBrowser(
  key: string,
  value: PendingBrowser,
  api: DesktopBridge,
  snapshot: DesktopSnapshot | null,
  identity: string,
): Promise<string> {
  if (value.cancelled) throw new Error("This browser opening has closed.");
  if (value.creation?.kind === "created") {
    if (value.restored) {
      const current = await api.getState();
      if (
        !current.tabs.some(
          (tab) =>
            tab.id === (value.creation?.kind === "created" ? value.creation.tabId : null) &&
            tab.creationKey === key,
        )
      )
        throw new Error(
          "This interrupted opening cannot be matched to a native tab. Close it and open Browser again.",
        );
    }
    return value.creation.tabId;
  }
  if (value.creation?.kind === "creating") return value.creation.promise;
  if (value.creation?.kind === "failed") throw new Error(value.creation.message);
  const selected = identity.split(":").every(Boolean)
    ? identity
    : previewHostIdentity(snapshot?.previewHost);
  let retryable = true;
  const promise = creationQueue
    .then(async () => {
      let before = await api.getState();
      const expected = before.version === 2 ? selected : null;
      if (value.cancelled) throw new Error("This browser opening has closed.");
      // The renderer's last desktop snapshot can predate a host update. Verify against the
      // selected conversation, and give the host a fresh attempt if it is still reconnecting.
      if (expected && !before.previewHost) before = await api.getState();
      if (value.cancelled) throw new Error("This browser opening has closed.");
      if (expected && !before.previewHost)
        throw new Error("Tot is reconnecting. Try opening this tab again.");
      if (expected && previewHostIdentity(before.previewHost) !== expected)
        throw new Error(
          "The desktop connection changed. Open Browser again in the current project.",
        );
      const identified = hasCapability(before, "idempotentCreate");
      retryable = identified;
      const next = await api.createPreview({
        url: "about:blank",
        projectId: value.projectId,
        activate: false,
        ...(identified ? { creationKey: key } : {}),
        ...(expected ? { expectedHost: expected } : {}),
      });
      const made =
        next.tabs.find((tab) => tab.creationKey === key) ??
        next.tabs.find(
          (tab) =>
            !before.tabs.some((old) => old.id === tab.id) &&
            tab.origin !== "tot" &&
            tab.origin !== "popup" &&
            tab.projectId === value.projectId &&
            tab.url === "about:blank",
        );
      if (!made)
        throw new Error(
          "The desktop did not identify the new tab. Close this opening and try Browser again.",
        );
      if (expected && previewHostIdentity(next.previewHost) !== expected)
        value.cancelled = true;
      if (value.cancelled) {
        await api.command({ type: "close", tabId: made.id });
        throw new Error("This browser opening has closed.");
      }
      value.creation = { kind: "created", tabId: made.id };
      savePendingBrowser(key, value);
      return made.id;
    })
    .catch((reason) => {
      if (!value.cancelled) {
        value.creation = retryable
          ? undefined
          : {
              kind: "failed",
              message: reason instanceof Error ? reason.message : "The browser opening failed.",
            };
        savePendingBrowser(key, value);
      }
      throw reason;
    });
  creationQueue = promise.then(
    () => undefined,
    () => undefined,
  );
  value.creation = { kind: "creating", promise };
  savePendingBrowser(key, value);
  return promise;
}

/** Pending pages can own a hidden blank native tab while manual address input wins a discovery race. */
export function closePendingBrowsers(surfaceIds: Set<string>, api: DesktopBridge | null) {
  for (const [key, value] of pending) {
    if (surfaceIds.has(value.surfaceId) || value.cancelled) continue;
    value.cancelled = true;
    if (!value.bound && value.creation?.kind === "created")
      void api?.command({ type: "close", tabId: value.creation.tabId }).catch(() => {});
    try {
      sessionStorage.removeItem(storageKey(key));
    } catch {}
    pending.delete(key);
  }
}
