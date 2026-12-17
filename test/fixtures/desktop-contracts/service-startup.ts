import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { serviceOrigin } from "../../../src/desktop-support/guards.ts";

const exec = promisify(execFile);
const unit = "tot-local.service";
const help = `Inspect the existing user service with systemctl --user status ${unit} and journalctl --user -u ${unit}. Run vp run desktop:install from the complete built Tot checkout to provision its durable user service. Keep that checkout, frontend build and Node 24+ runtime available. Dependencies are not installed automatically; no replacement server was launched.`;

/** A recovered service reconnects the existing page; only a failed document needs another load. */
export function servicePage({
  connect,
  load,
  closed,
}: {
  connect: () => Promise<void>;
  load: () => Promise<void>;
  closed: () => boolean;
}) {
  let revision = 0;
  let loadedRevision = -1;
  let pending: Promise<void> | null = null;
  const ready = () => {
    if (pending) return pending;
    pending = (async () => {
      await connect();
      while (!closed() && loadedRevision !== revision) {
        const loadingRevision = revision;
        await load();
        loadedRevision = loadingRevision;
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
  return {
    ready,
    get needsLoad() {
      return loadedRevision !== revision;
    },
    // An updated client needs a fresh document. Wait for any earlier navigation before loading it;
    // overlapping Electron loadURL calls abort one another and can falsely fail a successful update.
    reload() {
      revision++;
      return ready();
    },
    failed() {
      revision++;
    },
  };
}

/** One reconnect loop per window. A retry wakes its wait, never starts another connection. */
export function serviceRecovery({
  ready,
  show,
  hide,
  closed,
  retryMs = 5000,
}: {
  ready: () => Promise<void>;
  show: (state: { checking: boolean; error?: string }) => void;
  hide: () => void;
  closed: () => boolean;
  retryMs?: number;
}) {
  let pending: Promise<void> | null = null;
  let stopped = false;
  let wake: (() => void) | undefined;
  const recover = () => {
    if (pending || stopped || closed()) return pending;
    pending = (async () => {
      while (!stopped && !closed()) {
        show({ checking: true });
        try {
          await ready();
          if (!stopped && !closed()) hide();
          return;
        } catch (error) {
          if (stopped || closed()) return;
          show({ checking: false, error: error instanceof Error ? error.message : String(error) });
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              wake = undefined;
              resolve();
            };
            const timer = setTimeout(done, retryMs);
            wake = done;
          });
        }
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
  return {
    recover,
    retry() {
      wake?.();
      return recover();
    },
    close() {
      stopped = true;
      wake?.();
    },
  };
}

type ServiceOptions = {
  manageLocal?: boolean;
  startLocal?: () => Promise<void>;
  canStartLocal?: () => boolean;
  origin?: string;
  fetchService?: typeof fetch;
  run?: (
    command: string,
    args: string[],
    options: { timeout: number; signal: AbortSignal; maxBuffer: number },
  ) => Promise<unknown>;
  platform?: string;
  timeoutMs?: number;
  probeMs?: number;
  retryMs?: number;
};
export function serviceConnection({
  manageLocal = true,
  origin,
  fetchService = fetch,
  run = exec,
  platform = process.platform,
  timeoutMs = 20000,
  probeMs = 1000,
  retryMs = 300,
  startLocal,
  canStartLocal = () => true,
}: ServiceOptions = {}) {
  origin = serviceOrigin(origin ?? "");
  const local =
    manageLocal && (platform === "linux" || Boolean(startLocal)) && origin.startsWith("http:");
  const guidance = local
    ? help
    : "Connect this device to the existing private Tailscale network and check that the Linux Tot service is running. Confirm the exact HTTPS address using Connection settings. This client never starts a remote service or creates another conversation database.";
  const lifetime = new AbortController();
  let pending: Promise<void> | null = null;

  async function probe(timeout = probeMs) {
    lifetime.signal.throwIfAborted();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(Math.max(1, timeout))]);
    let response;
    try {
      response = await fetchService(`${origin}/api/workbench/capabilities?view=readiness`, {
        signal,
        redirect: "error",
      });
    } catch (error) {
      lifetime.signal.throwIfAborted();
      return error instanceof Error &&
        typeof error.cause === "object" &&
        error.cause !== null &&
        "code" in error.cause &&
        error.cause.code === "ECONNREFUSED"
        ? "absent"
        : "waiting";
    }
    if (response.status >= 500) {
      await response.body?.cancel();
      return "waiting";
    }
    let capability;
    try {
      capability = await response.json();
    } catch {
      lifetime.signal.throwIfAborted();
      if (signal.aborted) return "waiting";
    }
    // Older hosts ignore the view and return the full workbench inventory.
    const ready =
      (capability?.service === "tot-workbench" && capability.ready === true) ||
      (capability?.preview === "desktop-only" && Array.isArray(capability.authorizedProjectIds));
    if (!response.ok || !ready) {
      throw new Error(`The response at ${origin} is not a ready Tot workbench. ${guidance}`);
    }
    return "ready";
  }

  async function connect() {
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(1, Math.min(probeMs, deadline - Date.now()));
    let requested = false;
    let startFailure: { cause: unknown } | undefined;
    while (Date.now() < deadline) {
      const state = await probe(remaining());
      if (state === "ready") return;
      // An explicitly installed host has an idempotent start operation. Do not make
      // cold-start recovery depend on a particular fetch error shape or timeout.
      if (!requested && local && canStartLocal() && (state === "absent" || Boolean(startLocal))) {
        requested = true;
        try {
          if (startLocal) await startLocal();
          else
            await run("systemctl", ["--user", "start", "--no-block", unit], {
              timeout: Math.max(1, deadline - Date.now()),
              signal: lifetime.signal,
              maxBuffer: 16384,
            });
        } catch (cause) {
          lifetime.signal.throwIfAborted();
          startFailure = { cause };
        }
      }
      await delay(Math.min(retryMs, Math.max(1, deadline - Date.now())), undefined, {
        signal: lifetime.signal,
      });
    }
    if (startFailure)
      throw new Error(
        `Could not start ${unit} for ${origin}. Check that the unit exists, is not masked, and the user service manager is available. ${help}`,
        startFailure,
      );
    throw new Error(
      `Tot did not become ready at ${origin} within ${Math.ceil(timeoutMs / 1000)} seconds. ${guidance}`,
    );
  }

  return {
    probe,
    connect() {
      pending ??= connect().finally(() => {
        pending = null;
      });
      return pending;
    },
    close() {
      lifetime.abort();
    },
  };
}
