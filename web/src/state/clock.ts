import { useCallback, useSyncExternalStore } from "react";

type Clock = {
  now: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | undefined;
};
const clocks = new Map<number, Clock>();

function clockFor(intervalMs: number) {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = { now: Date.now(), listeners: new Set(), timer: undefined };
    clocks.set(intervalMs, clock);
  }
  return clock;
}

function subscribe(clock: Clock, intervalMs: number, listener: () => void) {
  clock.listeners.add(listener);
  if (clock.listeners.size === 1) {
    clock.now = Date.now();
    clock.timer = setInterval(() => {
      clock.now = Date.now();
      for (const notify of Array.from(clock.listeners)) notify();
    }, intervalMs);
  }
  return () => {
    clock.listeners.delete(listener);
    if (!clock.listeners.size) {
      clearInterval(clock.timer);
      clock.timer = undefined;
    }
  };
}

/** The current time, shared by every subscriber of the same interval. With no subscriber there is no timer. */
export function useNow(intervalMs = 1000) {
  const clock = clockFor(intervalMs);
  const read = useCallback(() => {
    if (!clock.listeners.size && Date.now() - clock.now >= intervalMs) clock.now = Date.now();
    return clock.now;
  }, [clock, intervalMs]);
  const listen = useCallback(
    (listener: () => void) => subscribe(clock, intervalMs, listener),
    [clock, intervalMs],
  );
  return useSyncExternalStore(listen, read, read);
}
