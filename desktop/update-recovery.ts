import type { ServiceScreenState } from "./types.ts";
import {
  activeHostUpdate,
  sameHostUpdate,
  type HostUpdateNotice,
} from "../src/shared/host-update.ts";

type Screen = Omit<ServiceScreenState, "origin" | "canOpenTailscale" | "error"> & {
  error?: string;
};

const hostDetail = "Waiting for the updated host";
const hostTimeoutMs = 45_000;

/** Only the verified host and its loaded page gate native recovery. Chat restores inside the page. */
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
  let waitingForReceipt = false;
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
    if (expired) {
      show({
        checking: false,
        updateRecovery: "host",
        error,
      });
    } else {
      show({
        checking: true,
        updating: true,
        detail: hostDetail,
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
    get awaitingReceipt() {
      return phase === "restoring" && waitingForReceipt;
    },
    install(detail: string) {
      stop();
      phase = "installing";
      show({ checking: true, updating: true, detail });
    },
    restore(awaitReceipt = false) {
      phase = "restoring";
      waitingForReceipt = awaitReceipt;
      error = undefined;
      startTimeout(hostTimeoutMs);
      render();
    },
    connection(state: Pick<Screen, "checking" | "error">) {
      if (!phase) return show(state);
      if (phase !== "restoring") return;
      if (state.error) error = state.error;
      render();
    },
    connected() {
      if (phase === "installing" || (phase === "restoring" && waitingForReceipt)) return;
      stop();
      hide();
    },
    retry() {
      if (phase !== "restoring") return;
      startTimeout(hostTimeoutMs);
      render();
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
