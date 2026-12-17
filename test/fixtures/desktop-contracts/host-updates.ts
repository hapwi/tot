import type { HostInstallResult, HostUpdateStatus } from "../../../src/shared/host-update.ts";

/** Delay before another attempt while the current native turn is still running. */
export const BUSY_HOST_RETRY_MS = 5000;

/** Retry only a deferred, owned local-host update. Never interrupt a native run to make it idle. */
export function watchLocalHostUpdate({
  initial,
  install,
  emit,
  finish = async () => {},
  schedule = (retry) => {
    const timer = setTimeout(retry, BUSY_HOST_RETRY_MS);
    return () => clearTimeout(timer);
  },
}: {
  initial: HostInstallResult;
  install: () => Promise<HostInstallResult>;
  emit: (status: HostUpdateStatus | undefined) => void;
  finish?: () => Promise<void>;
  schedule?: (retry: () => Promise<void>) => () => void;
}) {
  let closed = false;
  let cancel = () => {};
  const waiting = (result: HostInstallResult) => {
    if (closed) return;
    if (!result.deferred) {
      void finish().then(
        () => {
          if (!closed) emit(undefined);
        },
        (error) => {
          if (!closed)
            emit({
              phase: "error",
              version: result.version,
              reason:
                error instanceof Error
                  ? error.message.split("\n")[0].slice(0, 300)
                  : "The updated Tot interface could not reconnect.",
            });
        },
      );
      return;
    }
    emit({ phase: "waiting", ...result.deferred });
    cancel = schedule(async () => {
      if (closed) return;
      try {
        const next = await install();
        if (next.origin !== initial.origin)
          throw new Error("The local host address changed. Reopen Tot to confirm its connection.");
        waiting(next);
      } catch {
        if (!closed)
          emit({
            phase: "error",
            version: result.deferred!.version,
            reason: "The local host update did not finish. Reopen Tot to retry and see details.",
          });
      }
    });
  };
  waiting(initial);
  return () => {
    closed = true;
    cancel();
  };
}
