// Whether the user is in Tot right now, across its documents. The main window and the floating
// composer overlay are separate documents in one app window: focus moving between them blurs one
// and focuses the other, which is not the user leaving.
import { machineStorageKey } from "./machines.ts";

type PresenceMessage =
  | { type: "presence"; id: string; focused: boolean }
  | { type: "hello"; id: string };

const self = Math.random().toString(36).slice(2);
const peers = new Map<string, boolean>();
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

const local = () =>
  typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();

/** True while any Tot document in this app has focus and is visible. */
export const present = () => local() || [...peers.values()].some(Boolean);

function announce() {
  channel?.postMessage({ type: "presence", id: self, focused: local() } satisfies PresenceMessage);
  for (const listener of listeners) listener();
}

function start() {
  if (channel || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel(machineStorageKey("tot:presence:v1"));
  channel.onmessage = (event: MessageEvent<PresenceMessage>) => {
    const message = event.data;
    if (message.type === "hello") announce();
    else {
      peers.set(message.id, message.focused);
      for (const listener of listeners) listener();
    }
  };
  document.addEventListener("visibilitychange", announce);
  window.addEventListener("focus", announce);
  window.addEventListener("blur", announce);
  // A closing document is no longer where the user is.
  window.addEventListener("pagehide", () =>
    channel?.postMessage({ type: "presence", id: self, focused: false } satisfies PresenceMessage),
  );
  channel.postMessage({ type: "hello", id: self } satisfies PresenceMessage);
  announce();
}

/** Calls `listener` whenever this or another Tot document gains or loses focus. */
export function subscribePresence(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
