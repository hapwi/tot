import { useEffect } from "react";
import { desktopBridge } from "@/lib/workbench-bridge";
import { useStableCallback } from "./use-stable-callback";
import {
  workbenchActionKeys,
  workbenchActionShortcut,
  type WorkbenchActionShortcut,
} from "../../../src/shared/workbench-shortcuts.ts";

const mac = () => /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
const actions = new Map<WorkbenchActionShortcut, () => void>();
let disconnect: (() => void) | undefined;

export function workbenchShortcutLabel(action: WorkbenchActionShortcut) {
  const key = workbenchActionKeys[action].toUpperCase();
  return mac() ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
}

export function workbenchShortcutAria(action: WorkbenchActionShortcut) {
  return `${mac() ? "Meta" : "Control"}+Shift+${workbenchActionKeys[action].toUpperCase()}`;
}

function registerShortcuts() {
  const unsubscribe = desktopBridge()?.subscribeWorkbenchShortcut?.((shortcut) => {
    actions.get(shortcut as WorkbenchActionShortcut)?.();
  });
  const keyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const action = workbenchActionShortcut({
      key: event.key,
      primary: mac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey,
      shift: event.shiftKey,
      alt: event.altKey,
    });
    const run = action && actions.get(action);
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) run();
  };
  window.addEventListener("keydown", keyDown, true);
  return () => {
    unsubscribe?.();
    window.removeEventListener("keydown", keyDown, true);
  };
}

export function useWorkbenchShortcut(
  action: WorkbenchActionShortcut,
  enabled: boolean,
  callback: () => void,
) {
  const run = useStableCallback(callback);
  useEffect(() => {
    if (!enabled) return;
    actions.set(action, run);
    disconnect ??= registerShortcuts();
    return () => {
      if (actions.get(action) === run) actions.delete(action);
      if (actions.size === 0) {
        disconnect?.();
        disconnect = undefined;
      }
    };
  }, [action, enabled, run]);
}
