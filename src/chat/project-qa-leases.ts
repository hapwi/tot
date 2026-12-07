import { watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type QaLeaseDependency = {
  host: string;
  deviceId: string;
  cacheKey: string;
};

export type QaLeaseSource = {
  supports(host: string): boolean;
  available(dependency: QaLeaseDependency): Promise<boolean>;
  watch(host: string, changed: () => void, disconnected: () => void): (() => void) | undefined;
};

export function qaLeaseDependency(value: QaLeaseDependency): QaLeaseDependency {
  if (!value || typeof value.host !== "string" || !/^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(value.host) ||
      typeof value.deviceId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.deviceId) ||
      typeof value.cacheKey !== "string" || !/^[0-9a-f]{24}$/i.test(value.cacheKey))
    throw new Error("Choose the exact QA host, simulator UDID and build cache key.");
  return { host: value.host, deviceId: value.deviceId.toUpperCase(), cacheKey: value.cacheKey.toLowerCase() };
}

/** The QA runner owns the leases. Observing their absence never claims or removes one. */
export function localQaLeases(
  root = process.platform === "darwin" ? join(homedir(), "Library/Caches/dev.tot.native-qa/leases") : undefined,
): QaLeaseSource {
  const supports = (host: string) => root !== undefined && host === "local";
  return {
    supports,
    async available(dependency) {
      if (!supports(dependency.host) || root === undefined) return false;
      // An unavailable lease directory is not a release from the runner.
      const before = await lstat(root);
      if (!before.isDirectory()) return false;
      const missing = await Promise.all(
        [`device-${dependency.deviceId}`, `build-${dependency.cacheKey}`].map(key =>
          lstat(join(root, key)).then(() => false, (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return true;
            throw error;
          }),
        ),
      );
      if (!missing.every(Boolean)) return false;
      const after = await lstat(root);
      return after.isDirectory() && before.dev === after.dev && before.ino === after.ino;
    },
    watch(host, changed, disconnected) {
      if (!supports(host) || root === undefined) return;
      const watcher = watch(root, { persistent: false }, changed);
      watcher.once("close", disconnected);
      watcher.once("error", () => watcher.close());
      return () => {
        watcher.off("close", disconnected);
        watcher.close();
      };
    },
  };
}
