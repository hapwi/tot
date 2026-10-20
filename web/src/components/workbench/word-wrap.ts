import { useSyncExternalStore } from "react";

const storageKey = "tot:code-word-wrap:v1";
const listeners = new Set<() => void>();
const read = () => {
  try {
    return localStorage.getItem(storageKey) !== "false";
  } catch {
    return true;
  }
};
let enabled = read();

function emit() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== storageKey && event.key !== null) return;
  enabled = read();
  emit();
}

function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

function setWordWrap(value: boolean) {
  enabled = value;
  try {
    localStorage.setItem(storageKey, String(value));
  } catch {
    /* Keep the preference for this session when storage is unavailable. */
  }
  emit();
}

export function useWordWrap() {
  return [
    useSyncExternalStore(
      subscribe,
      () => enabled,
      () => true,
    ),
    setWordWrap,
  ] as const;
}
