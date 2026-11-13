// The composer can float over a native browser page only from a native view stacked above it. That
// view loads this app with `?tot-composer-overlay=1` and renders the composer alone; the main window
// stops mounting its own, so exactly one composer writes the durable draft at a time.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { machineStorageKey } from "@/lib/machines";
import { hasCapability } from "@/lib/workbench-bridge";
import { useDesktop } from "@/state/desktop-store";
import { useNativeOverlaySurface, useOverlayOpen } from "@/hooks/use-desktop-preview";
import { REPLY_EVENT } from "@/lib/chat/reply-context";

export const isComposerOverlay = () =>
  typeof location !== "undefined" &&
  (new URLSearchParams(location.search).has("tot-composer-overlay") ||
    document.documentElement.hasAttribute("data-tot-composer-overlay"));

/** Transparent room inside the native view around the composer: its shadow and the bottom gap. */
export const OVERLAY_PAD = { side: 12, top: 8, bottom: 16 } as const;
/** Matches the docked composer's 46rem limit. */
const COMPOSER_MAX_WIDTH = 736;
const SIDE_MARGIN = 24;
/** The work-area tab strip and browser toolbar stay uncovered however tall the composer grows. */
const CHROME_RESERVE = 112;
/** If the overlay never answers a hand-back, the window takes the composer back anyway. */
const RELEASE_TIMEOUT_MS = 600;
/** A claim the overlay never shows falls back to the docked composer; the next claim tries again.
 *  A new view must load the app first; a connected one only has to mount the composer. */
const START_TIMEOUT_MS = 5000;
const ACK_TIMEOUT_MS = 1500;
/** Bounds for a popup that the host never confirms; the popup then opens where it is. */
const EXPAND_TIMEOUT_MS = 500;
const RESIZE_TIMEOUT_MS = 150;

/** Each claim of the composer has its own lease, so no answer to an earlier claim, and no height
 *  from before a reload or hand-back, can count as the overlay showing the current one. */
type StateMessage = {
  type: "state";
  lease: string;
  active: boolean;
  width: number;
  maxHeight: number;
};
/** Main window → overlay. A state is the host's hello on connect and is always answered. */
type HostMessage =
  | StateMessage
  | { type: "attach"; files: File[] }
  | { type: "insert"; text: string; replace: boolean }
  | { type: "focus" }
  | { type: "bounds"; seq: number; height: number }
  | { type: "task"; reference: unknown }
  | { type: "reply"; record: unknown }
  | { type: "opened"; id: string; error?: string };
/** What the overlay has rendered for a lease. `seq` names its latest popup expansion request. */
type StatusMessage = {
  type: "status";
  lease: string;
  active: boolean;
  height: number;
  expanded: boolean;
  seq: number;
};
/** Overlay → main window. Ready is the overlay's hello: on load, reload and reconnect. */
/** What the overlay asks the main window to open in the work area, which only it can do. */
export type OverlayOpen =
  | { kind: "work"; workId: string }
  | { kind: "preview"; id: string }
  | { kind: "changes"; projectId: string; threadId: string }
  | { kind: "browser"; url: string }
  | { kind: "thread"; threadId: string; environmentId?: string }
  | { kind: "activity"; workId: string };
export type OverlayOpenRequest = {
  target: OverlayOpen;
  complete: (error?: string) => void;
};
type GuestMessage =
  | { type: "ready" }
  | StatusMessage
  | { type: "open"; target: OverlayOpen; id?: string };
/** Raised in the main window for each open the overlay hands over. */
export const OVERLAY_OPEN_EVENT = "tot-overlay-open";

type Peer = Omit<StatusMessage, "type"> & { connected: boolean };
const NO_PEER: Peer = {
  connected: false,
  lease: "",
  active: false,
  height: 0,
  expanded: false,
  seq: 0,
};
const newLease = () => Math.random().toString(36).slice(2);

type Rect = { x: number; y: number; width: number; height: number };
const HIDDEN: Rect = { x: 0, y: 0, width: 0, height: 0 };

const openChannel = () =>
  typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel(machineStorageKey("tot:composer-overlay:v2"));

function composerLayout(area: Rect) {
  const width = Math.max(0, Math.min(COMPOSER_MAX_WIDTH, area.width - 2 * SIDE_MARGIN));
  const maxHeight = Math.max(
    0,
    area.height - CHROME_RESERVE - OVERLAY_PAD.top - OVERLAY_PAD.bottom,
  );
  return { width, maxHeight };
}

/** Compact: just around the composer, centred on the work area's bottom edge. Expanded: the whole
 *  work area, so an open menu is not clipped; the composer keeps the same place on screen. */
function overlayBounds(area: Rect, width: number, height: number, expanded: boolean): Rect {
  if (expanded) return area;
  const outer = width + 2 * OVERLAY_PAD.side;
  const tall = Math.min(height, area.height);
  return {
    x: Math.round(area.x + (area.width - outer) / 2),
    y: area.y + area.height - tall,
    width: outer,
    height: tall,
  };
}

function measureArea(element: HTMLElement): Rect {
  const rect = element.getBoundingClientRect();
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

/**
 * Main window side. While `wanted` and the shell supports it, the composer moves into the native
 * overlay above `areaId`. `domComposer` says whether this window may mount its own composer.
 */
export function useComposerOverlayHost(
  wanted: boolean,
  areaId: string,
  attachRef: RefObject<((files: File[]) => void) | null>,
) {
  const { bridge, snapshot } = useDesktop();
  const capable = Boolean(bridge?.setComposerOverlay) && hasCapability(snapshot, "composerOverlay");
  const want = wanted && capable;
  const [claim, setClaim] = useState({ want: false, lease: "" });
  if (claim.want !== want) setClaim({ want, lease: want ? newLease() : claim.lease });
  const [failedLease, setFailedLease] = useState<string | null>(null);
  const active = want && failedLease !== claim.lease;
  const [owner, setOwner] = useState<"dom" | "native">("dom");
  const [peer, setPeer] = useState(NO_PEER);
  const [area, setArea] = useState<Rect | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const latest = useRef<StateMessage>({
    type: "state",
    lease: "",
    active: false,
    width: 0,
    maxHeight: 0,
  });
  const acked = useRef(0);
  // This hook lives in the shell, so watching for overlays only while the composer floats keeps every
  // Settings or menu open from re-rendering the whole shell during its opening animation.
  const menuOpen = useOverlayOpen(active);
  const activeNow = useRef(active);
  useLayoutEffect(() => {
    activeNow.current = active;
  }, [active]);

  useEffect(() => {
    if (!capable) return;
    const port = openChannel();
    if (!port) return;
    channel.current = port;
    port.onmessage = (event: MessageEvent<GuestMessage>) => {
      const message = event.data;
      if (message.type === "ready") {
        // A loaded or reloaded overlay has no composer until it answers the current state.
        acked.current = 0;
        setPeer({ ...NO_PEER, connected: true });
        port.postMessage(latest.current);
      } else if (message.type === "status") {
        const { type: _type, ...status } = message;
        setPeer({ ...status, connected: true });
        // A release answering a stale state must not hand back a composer this window still wants floating.
        if (!message.active && !activeNow.current) setOwner("dom");
      } else if (message.type === "open")
        window.dispatchEvent(
          new CustomEvent<OverlayOpenRequest>(OVERLAY_OPEN_EVENT, {
            detail: {
              target: message.target,
              complete: (error) => {
                if (message.id)
                  port.postMessage({
                    type: "opened",
                    id: message.id,
                    ...(error && { error }),
                  } satisfies HostMessage);
              },
            },
          }),
        );
    };
    // An overlay still open from before this window (re)loaded answers, and drops any composer.
    port.postMessage(latest.current);
    return () => {
      port.close();
      channel.current = null;
    };
  }, [capable]);

  // Claim only after this window's composer has unmounted and saved its draft.
  useEffect(() => {
    // A post-commit handoff is required: the DOM composer must unmount and save its draft first.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    if (active && owner === "dom") setOwner("native");
  }, [active, owner]);
  // Hand back: the overlay unmounts its composer (saving the draft), then this window remounts.
  useEffect(() => {
    if (active || owner !== "native") return;
    latest.current = { ...latest.current, active: false };
    channel.current?.postMessage(latest.current);
    const timer = setTimeout(() => setOwner("dom"), RELEASE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [active, owner]);

  useEffect(() => {
    if (!active) return;
    const element = document.getElementById(areaId);
    if (!element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setArea((previous) => {
        const next = measureArea(element);
        return previous &&
          previous.x === next.x &&
          previous.y === next.y &&
          previous.width === next.width &&
          previous.height === next.height
          ? previous
          : next;
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("resize", schedule);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [active, areaId]);

  const native = owner === "native" && active;
  const overlaySurface = useNativeOverlaySurface(native);
  const lease = claim.lease;
  // Shown only once the overlay has rendered the composer for this claim.
  const shown = native && peer.lease === lease && peer.active && peer.height > 0;
  useEffect(() => {
    if (!native || shown) return;
    const timer = setTimeout(
      () => setFailedLease(lease),
      peer.connected ? ACK_TIMEOUT_MS : START_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [native, shown, lease, peer.connected]);
  const { width, maxHeight } = area ? composerLayout(area) : { width: 0, maxHeight: 0 };
  // Every claim is sent, even with unchanged dimensions, so a quick hand-back and reclaim mounts again.
  useEffect(() => {
    if (!native || !width) return;
    latest.current = { type: "state", lease, active: true, width, maxHeight };
    channel.current?.postMessage(latest.current);
  }, [native, lease, width, maxHeight]);

  // Shown once the overlay has painted the composer; hidden under this window's own menus. The first
  // request, even hidden, has the shell create and load the overlay; none is made before it is wanted,
  // except to hide a view that answered from before this window loaded.
  // Keyboard focus moves to the overlay only on an explicit request, never on a resize.
  const sent = useRef("");
  const placement = useRef<{ key: string; ready: Promise<boolean> } | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const focusHandled = useRef(0);
  useEffect(() => {
    if (!active) focusHandled.current = focusRequest;
    if (!bridge?.setComposerOverlay || (!native && !sent.current && !peer.connected)) return;
    const visible = Boolean(native && area && width && shown && !menuOpen);
    const bounds =
      visible && area ? overlayBounds(area, width, peer.height, peer.expanded) : HIDDEN;
    const focus = visible && focusRequest !== focusHandled.current;
    const key = `${visible}:${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`;
    // A popup waits for its room: confirm once the shell has applied the bounds that include it.
    const seq = peer.expanded ? peer.seq : 0;
    const reveal = menuOpen ? overlaySurface.current?.ticket() : undefined;
    const confirm = () => {
      if (!visible) reveal?.();
      if (seq <= acked.current) return;
      acked.current = seq;
      channel.current?.postMessage({
        type: "bounds",
        seq,
        height: bounds.height,
      } satisfies HostMessage);
    };
    if (sent.current === key && !focus) {
      if (placement.current?.key === key)
        void placement.current.ready.then((applied) => {
          if (applied) confirm();
        });
      else confirm();
      return;
    }
    sent.current = key;
    if (focus) {
      focusHandled.current = focusRequest;
      channel.current?.postMessage({ type: "focus" } satisfies HostMessage);
    }
    const ready = bridge.setComposerOverlay({ visible, bounds, ...(focus && { focus }) }).then(
      () => {
        confirm();
        return true;
      },
      () => {
        if (sent.current === key) sent.current = "";
        // The view could not be shown or placed: give this claim back to the docked composer.
        if (visible) setFailedLease(lease);
        return false;
      },
    );
    placement.current = { key, ready };
  }, [
    bridge,
    active,
    native,
    shown,
    peer,
    area,
    width,
    menuOpen,
    focusRequest,
    lease,
    overlaySurface,
  ]);
  useEffect(
    () => () => {
      if (!sent.current) return;
      sent.current = "";
      void bridge?.setComposerOverlay?.({ visible: false, bounds: HIDDEN }).catch(() => {});
    },
    [bridge],
  );

  // Screenshots and other attachments reach whichever composer is mounted.
  useEffect(() => {
    if (!native) return;
    const forward = (files: File[]) => channel.current?.postMessage({ type: "attach", files });
    attachRef.current = forward;
    return () => {
      if (attachRef.current === forward) attachRef.current = null;
    };
  }, [native, attachRef]);
  // So does a task attached from this window, such as an outcome's Reply, while no composer is here.
  useEffect(() => {
    if (!native) return;
    const forward = (event: Event) =>
      channel.current?.postMessage({
        type: "task",
        reference: (event as CustomEvent).detail,
      } satisfies HostMessage);
    window.addEventListener("tot-task-reference", forward);
    const reply = (event: Event) =>
      channel.current?.postMessage({
        type: "reply",
        record: (event as CustomEvent).detail,
      } satisfies HostMessage);
    window.addEventListener(REPLY_EVENT, reply);
    return () => {
      window.removeEventListener("tot-task-reference", forward);
      window.removeEventListener(REPLY_EVENT, reply);
    };
  }, [native]);

  return {
    /** The composer floats in the overlay; the work area need not reserve space for it. */
    floating: active,
    /** This window may mount its own composer. */
    domComposer: owner === "dom" && !active,
    native,
    insert: (text: string, replace: boolean) =>
      channel.current?.postMessage({ type: "insert", text, replace } satisfies HostMessage),
    /** Keyboard focus to the floating composer, once it is showing. */
    focus: () => setFocusRequest((value) => value + 1),
  };
}

/** Popups of the overlay's composer. The native view is only as tall as the composer until the host
 *  expands it, so a popup that laid out first would be squeezed, then jump. */
const popups = {
  active: false,
  holds: 0,
  seq: 0,
  acked: 0,
  height: 0,
  changed: new Set<() => void>(),
  confirmed: new Set<() => void>(),
};
const notify = (listeners: Set<() => void>) => listeners.forEach((listener) => listener());

function confirmed(seq: number) {
  return new Promise<number>((resolve) => {
    const done = () => {
      popups.confirmed.delete(check);
      clearTimeout(timer);
      resolve(popups.height);
    };
    const check = () => {
      if (popups.acked >= seq || !popups.active) done();
    };
    const timer = setTimeout(done, EXPAND_TIMEOUT_MS);
    popups.confirmed.add(check);
    check();
  });
}

/** Waits for the viewport to take the new bounds, then for one frame at that size. */
async function settled(height: number) {
  if (height > 0 && Math.abs(window.innerHeight - height) > 1)
    await new Promise<void>((resolve) => {
      const done = () => {
        window.removeEventListener("resize", done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, RESIZE_TIMEOUT_MS);
      window.addEventListener("resize", done);
    });
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

/**
 * Before opening a popup in the floating composer: keeps the native view expanded until `release`
 * and resolves `ready` once the expanded bounds are applied. Null where the popup can open at once.
 * The view stays expanded after release while the popup's closing animation still runs.
 */
export function holdComposerPopup(): { ready: Promise<void>; release: () => void } | null {
  if (!popups.active) return null;
  const seq = ++popups.seq;
  popups.holds++;
  let held = true;
  notify(popups.changed);
  return {
    ready: confirmed(seq).then(settled),
    release: () => {
      if (!held) return;
      held = false;
      popups.holds--;
      notify(popups.changed);
    },
  };
}

/** Overlay side: follows the main window's hand-offs and reports what it has rendered. */
export function useComposerOverlayGuest({
  dock,
  onAttach,
  onInsert,
  onFocus,
}: {
  dock: RefObject<HTMLDivElement | null>;
  onAttach: (files: File[]) => void;
  onInsert: (text: string, replace: boolean) => void;
  onFocus: () => void;
}) {
  const [state, setState] = useState({ lease: "", active: false, width: 0, maxHeight: 0 });
  const channel = useRef<BroadcastChannel | null>(null);
  const openings = useRef(
    new Map<
      string,
      {
        resolve: () => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    >(),
  );
  const handlers = useRef({ onAttach, onInsert, onFocus });
  useLayoutEffect(() => {
    handlers.current = { onAttach, onInsert, onFocus };
  }, [onAttach, onInsert, onFocus]);
  const menuOpen = useOverlayOpen();
  const expansionSurface = useNativeOverlaySurface(state.active);
  const report = useRef(() => {});
  useLayoutEffect(() => {
    report.current = () => {
      const element = dock.current;
      channel.current?.postMessage({
        type: "status",
        lease: state.lease,
        active: state.active,
        height: state.active && element ? Math.ceil(element.getBoundingClientRect().height) : 0,
        expanded: menuOpen || popups.holds > 0,
        seq: popups.seq,
      } satisfies GuestMessage);
    };
  }, [dock, state.lease, state.active, menuOpen]);

  useEffect(() => {
    if (!menuOpen || !state.active) return;
    const reveal = expansionSurface.current?.ticket() ?? (() => {});
    const seq = ++popups.seq;
    report.current();
    void confirmed(seq).then(settled).then(reveal);
  }, [menuOpen, state.active, expansionSurface]);

  useEffect(() => {
    const port = openChannel();
    if (!port) return;
    channel.current = port;
    port.onmessage = (event: MessageEvent<HostMessage>) => {
      const message = event.data;
      // Always a new object, so even an unchanged state is answered once rendered.
      if (message.type === "state")
        setState({
          lease: message.lease,
          active: message.active,
          width: message.width,
          maxHeight: message.maxHeight,
        });
      else if (message.type === "attach") handlers.current.onAttach(message.files);
      else if (message.type === "insert") handlers.current.onInsert(message.text, message.replace);
      // The shell has already given the overlay keyboard focus; place it in the composer.
      else if (message.type === "focus") handlers.current.onFocus();
      // The overlay's composer listens for attached tasks in its own document.
      else if (message.type === "task")
        window.dispatchEvent(new CustomEvent("tot-task-reference", { detail: message.reference }));
      else if (message.type === "reply") {
        window.dispatchEvent(new CustomEvent(REPLY_EVENT, { detail: message.record }));
        handlers.current.onFocus();
      } else if (message.type === "opened") {
        const pending = openings.current.get(message.id);
        if (!pending) return;
        openings.current.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error));
        else pending.resolve();
      } else if (message.type === "bounds") {
        popups.acked = Math.max(popups.acked, message.seq);
        popups.height = message.height;
        notify(popups.confirmed);
      }
    };
    port.postMessage({ type: "ready" } satisfies GuestMessage);
    return () => {
      port.close();
      channel.current = null;
      for (const pending of openings.current.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("The composer connection closed. Try opening the result again."));
      }
      openings.current.clear();
    };
  }, []);

  // Runs after the composer has mounted, or unmounted and saved its draft.
  useEffect(() => report.current(), [state, menuOpen]);

  // Only the main window has the work area, so the overlay's navigation is a request to it.
  const [navigation] = useState(() => {
    const open = (target: OverlayOpen) =>
      channel.current?.postMessage({ type: "open", target } satisfies GuestMessage);
    const confirmedOpen = (target: OverlayOpen) =>
      new Promise<void>((resolve, reject) => {
        if (!channel.current) {
          reject(new Error("The work area is not connected. Try opening the result again."));
          return;
        }
        const id = newLease();
        const timer = setTimeout(() => {
          openings.current.delete(id);
          reject(new Error("The work area did not confirm opening. Try again."));
        }, 30_000);
        openings.current.set(id, { resolve, reject, timer });
        channel.current.postMessage({ type: "open", id, target } satisfies GuestMessage);
      });
    return {
      work: (workId: string) => open({ kind: "work", workId }),
      preview: (id: string) => confirmedOpen({ kind: "preview", id }),
      changes: (projectId: string, threadId: string) =>
        open({ kind: "changes", projectId, threadId }),
      browser: (url: string) => confirmedOpen({ kind: "browser", url }),
      thread: (threadId: string, environmentId?: string) =>
        open({ kind: "thread", threadId, environmentId }),
      activity: (workId: string) => open({ kind: "activity", workId }),
      refine: () => {},
    };
  });

  useEffect(() => {
    popups.active = state.active;
    notify(popups.confirmed);
    const changed = () => report.current();
    popups.changed.add(changed);
    return () => {
      popups.changed.delete(changed);
    };
  }, [state.active]);

  useEffect(() => {
    const element = dock.current;
    if (!state.active || !element) return;
    const observer = new ResizeObserver(() => report.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, [state.active, dock]);

  return { ...state, navigation };
}
