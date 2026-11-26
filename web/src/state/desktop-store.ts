import { useCallback, useSyncExternalStore } from "react";

import { desktopBridge, type DesktopBridge, type DesktopSnapshot } from "@/lib/workbench-bridge";
import { closedTabErrorRecovered, desktopCommand } from "../lib/browser/desktop-command.ts";

type DesktopState = { readonly snapshot: DesktopSnapshot | null; readonly error: string | null };

const messageOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "The preview action failed.";

/** One subscription to the desktop shell, shared by every browser tab, label and control. */
let bridge: DesktopBridge | null | undefined;
let state: DesktopState = { snapshot: null, error: null };
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;
let commandRevision = 0;
let errorTabId: string | null = null;
let errorTimeout: ReturnType<typeof setTimeout> | undefined;

const getBridge = () => (bridge === undefined ? (bridge = desktopBridge()) : bridge);

function set(next: Partial<DesktopState>) {
  if ("error" in next) clearTimeout(errorTimeout);
  state = { ...state, ...next };
  for (const listener of Array.from(listeners)) listener();
}

/** A snapshot whose revision is not newer than the one shown is stale; version 1 carries no revision and always applies. */
function accept(next: DesktopSnapshot) {
  const known = state.snapshot;
  if (
    known &&
    next.revision !== undefined &&
    known.revision !== undefined &&
    next.revision <= known.revision
  )
    return;
  const recovered = Boolean(
    state.error &&
    ((errorTabId && !next.tabs.some((tab) => tab.id === errorTabId)) ||
      closedTabErrorRecovered(state.error, errorTabId, next)),
  );
  if (recovered) errorTabId = null;
  set({ snapshot: next, ...(recovered ? { error: null } : {}) });
}

function connect() {
  const current = getBridge();
  if (!current || unsubscribe) return;
  let pushed = false;
  const stop = current.subscribe((next) => {
    pushed = true;
    accept(next);
  });
  unsubscribe = stop;
  current.getState().then(
    (next) => {
      if (!pushed) accept(next);
    },
    (reason) => set({ error: messageOf(reason) }),
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
}

async function run(
  fn: (bridge: DesktopBridge) => Promise<DesktopSnapshot | void>,
  tabId = state.snapshot?.activeTabId ?? null,
) {
  const current = getBridge();
  if (!current) return;
  const revision = ++commandRevision;
  const error = await desktopCommand(current, fn, {
    tabId,
    accept,
    isCurrent: () => revision === commandRevision,
  });
  if (error !== undefined) {
    errorTabId = error ? tabId : null;
    set({ error });
    if (error) errorTimeout = setTimeout(clearDesktopError, 8000);
  }
}

export type DesktopRun = typeof run;
export const runDesktop = run;

export function useDesktop() {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => state.snapshot,
    () => null,
  );
  const error = useSyncExternalStore(
    subscribe,
    () => (!errorTabId || errorTabId === state.snapshot?.activeTabId ? state.error : null),
    () => null,
  );
  return { bridge: getBridge() ?? null, snapshot, error, run: useCallback(run, []) };
}

/** One native tab by id, or undefined when it is gone. */
export function useDesktopTab(tabId: string) {
  return useSyncExternalStore(
    subscribe,
    () => state.snapshot?.tabs.find((tab) => tab.id === tabId),
    () => undefined,
  );
}

export const desktopAvailable = () => getBridge() !== null;
export function clearDesktopError() {
  errorTabId = null;
  if (state.error) set({ error: null });
}
