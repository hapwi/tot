import type { ServiceScreenState } from "./types.ts";

type Screen = Omit<ServiceScreenState, "origin" | "canOpenTailscale" | "error"> & {
  error?: string;
};

const conversationDetail = "Restoring your conversation";
const hostDetail = "Waiting for the updated host";

/** A verified host, an open document and a usable conversation are separate milestones. */
export function updateRecovery({
  show,
  hide,
  schedule = (expire) => {
    const timer = setTimeout(expire, 45_000);
    return () => clearTimeout(timer);
  },
}: {
  show: (state: Screen) => void;
  hide: () => void;
  schedule?: (expire: () => void) => () => void;
}) {
  let phase: "installing" | "restoring" | null = null;
  let pageReady = false;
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
    if (pageReady && chatReady) {
      stop();
      hide();
    } else if (expired) {
      show({
        checking: false,
        updateRecovery: pageReady ? "conversation" : "host",
        canOpenApp: pageReady,
        error: pageReady ? undefined : error,
      });
    } else {
      show({ checking: true, updating: true, detail: pageReady ? conversationDetail : hostDetail });
    }
  }

  function startTimeout() {
    cancelTimeout?.();
    expired = false;
    cancelTimeout = schedule(() => {
      expired = true;
      render();
    });
  }

  return {
    get active() {
      return phase !== null;
    },
    install(detail: string) {
      stop();
      phase = "installing";
      show({ checking: true, updating: true, detail });
    },
    restore() {
      phase = "restoring";
      pageReady = chatReady = false;
      error = undefined;
      startTimeout();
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
      pageReady = true;
      render();
    },
    retry() {
      if (phase !== "restoring") return { reload: false };
      const reload = pageReady;
      if (reload) pageReady = chatReady = false;
      startTimeout();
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
