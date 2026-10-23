import type { Store } from "../store.ts";

type Session = { id: string; backend?: string };

/** Stops outlive the provider turn. Only a newer genuine user input releases this gate. */
export function automationPaused(store: Store, session: Session | null | undefined) {
  return Boolean(
    session?.backend === "tot-t3" && store.get(`chat-automation:${session.id}`)?.paused,
  );
}

export function observeAutomationControl(
  store: Store,
  session: Session,
  at: string,
  paused: boolean,
) {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return;
  const key = `chat-automation:${session.id}` as const;
  const previous = store.get(key);
  // Reconnect snapshots replay messages before turn items. Event time, not arrival order,
  // keeps historical stops from pausing a newer request. Stop wins equal timestamps.
  if (previous && (Date.parse(previous.at) > time || (Date.parse(previous.at) === time && !paused)))
    return;
  if (previous?.at === at && previous.paused === paused) return;
  store.set(key, { at, paused });
}
