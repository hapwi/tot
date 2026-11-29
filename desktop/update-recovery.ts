import type { ServiceScreenState } from "./types.ts";
import {
  activeHostUpdate,
  sameHostUpdate,
  type HostUpdateNotice,
} from "../src/shared/host-update.ts";

type Screen = Omit<ServiceScreenState, "origin" | "canOpenTailscale" | "error"> & {
  error?: string;
};

const conversationDetail = "Restoring your conversation";
const hostDetail = "Waiting for the updated host";
const hostTimeoutMs = 45_000;
const conversationTimeoutMs = 8_000;

/** A verified host, an open document and a usable conversation are separate milestones. */
export function updateRecovery({
  show,
  hide,
  schedule = (expire, delayMs) => {
    const timer = setTimeout(expire, delayMs);
    return () => clearTimeout(timer);
  },
}: {
  show: (state: Screen) => void;
  hide: () => void;
  schedule?: (expire: () => void, delayMs: number) => () => void;
}) {
  let phase: "installing" | "restoring" | null = null;
  let pageReady = false;
  let waitingForReceipt = false;
  let chatReady = false;
  let expired = false;
  let error: string | undefined;
  let cancelTimeout: (() => void) | undefined;

  function stop() {
    cancelTimeout?.();
    cancelTimeout = undefined;
    phase = null;
  }

  function render() {
    if (phase !== "restoring") return;
    // A missing renderer signal is not a host failure. Once the correct document
    // is open, never let the native view hide it indefinitely.
    if (!waitingForReceipt && pageReady && (chatReady || expired)) {
      stop();
      hide();
    } else if (expired) {
      show({
        checking: false,
        updateRecovery: "host",
        canOpenApp: pageReady,
        error: pageReady ? undefined : error,
      });
    } else {
      show({
        checking: true,
        updating: true,
        detail: pageReady && !waitingForReceipt ? conversationDetail : hostDetail,
      });
    }
  }

  function startTimeout(duration: number) {
    cancelTimeout?.();
    expired = false;
    cancelTimeout = schedule(() => {
      expired = true;
      render();
    }, duration);
  }

  return {
    get active() {
      return phase !== null;
    },
    get restoring() {
      return phase === "restoring";
    },
    install(detail: string) {
      stop();
      phase = "installing";
      show({ checking: true, updating: true, detail });
    },
    restore(awaitReceipt = false) {
      phase = "restoring";
      waitingForReceipt = awaitReceipt;
      pageReady = chatReady = false;
      error = undefined;
      startTimeout(hostTimeoutMs);
      render();
    },
    navigation() {
      pageReady = chatReady = false;
    },
    conversationReady() {
      chatReady = true;
      render();
    },
    connection(state: Pick<Screen, "checking" | "error">) {
      if (!phase) return show(state);
      if (phase !== "restoring") return;
      pageReady = false;
      if (state.error) error = state.error;
      render();
    },
    connected() {
      if (!phase) return hide();
      const restoredPage = !pageReady && !waitingForReceipt;
      pageReady = true;
      if (phase === "restoring" && restoredPage && !chatReady)
        startTimeout(conversationTimeoutMs);
      render();
    },
    retry() {
      if (phase !== "restoring") return { reload: false };
      const reload = pageReady && !waitingForReceipt;
      if (reload) pageReady = chatReady = false;
      startTimeout(hostTimeoutMs);
      render();
      return { reload };
    },
    openApp() {
      if (phase !== "restoring" || !expired || !pageReady) return;
      stop();
      hide();
    },
    stop,
  };
}

/** Keep asking the same host for the exact request that was visible before it went away. */
export function watchFleetUpdate({
  waiting,
  completed,
  interrupted,
}: {
  waiting: () => void;
  completed: () => void;
  interrupted: () => void;
}) {
  let tracked: HostUpdateNotice | null = null;
  let loss = false;
  return (notice: HostUpdateNotice | null) => {
    if (!notice) {
      if (tracked && !loss) {
        loss = true;
        waiting();
      }
      return;
    }
    const same = sameHostUpdate(tracked, notice);
    const restored = same && notice.request?.phase === "completed";
    const aborted = loss && (!same || notice.request?.phase === "error");
    tracked = activeHostUpdate(notice) ? notice : null;
    if (!same || !tracked) loss = false;
    if (restored) completed();
    else if (aborted) interrupted();
  };
}
