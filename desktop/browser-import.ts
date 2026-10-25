import { setImmediate } from "node:timers/promises";
import {
  CookieReadError,
  type CookieReadResult,
  type ImportedCookie,
} from "./browser-cookie-readers.ts";
import type { DiscoveredSource, SourceProfile } from "./browser-import-sources.ts";
import { SourceCheckUnavailable } from "./browser-import-sources.ts";
import type {
  CookieImportCounts,
  CookieImportState,
  StorageCapability,
} from "./browser-login-types.ts";

type CookieTarget = { set(cookie: ImportedCookie): Promise<void>; flushStore(): Promise<void> };
type ImportDependencies = {
  discover(): Promise<DiscoveredSource[]>;
  read(
    source: DiscoveredSource,
    profile: SourceProfile,
    signal: AbortSignal,
  ): Promise<CookieReadResult>;
  running(source: DiscoveredSource): Promise<boolean>;
  storage(): StorageCapability;
  target(): CookieTarget;
  confirm(sourceName: string, profileName: string): Promise<boolean>;
};
const counts = (): CookieImportCounts => ({
  imported: 0,
  skipped: 0,
  failed: 0,
  persisted: true,
  warnings: [],
});

/** Only counts and fixed reason tokens cross the desktop bridge. */
export class BrowserCookieImport {
  state: CookieImportState = { status: "idle" };
  #active: { id: string; abort: AbortController } | undefined;
  readonly dependencies: ImportDependencies;
  constructor(dependencies: ImportDependencies) {
    this.dependencies = dependencies;
  }

  cancel(operationId: string) {
    if (this.#active?.id === operationId) this.#active.abort.abort();
    return this.state;
  }

  start(sourceId: string, profileId: string, operationId: string): CookieImportState {
    if (this.#active) return this.state;
    if (
      typeof sourceId !== "string" ||
      typeof profileId !== "string" ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(operationId)
    )
      throw new Error("Invalid browser import request.");
    if (this.state.status !== "idle" && this.state.operationId === operationId) return this.state;
    const active = { id: operationId, abort: new AbortController() };
    this.#active = active;
    this.state = { status: "reading", operationId };
    void this.#import(sourceId, profileId, active).finally(() => {
      if (this.#active === active) this.#active = undefined;
    });
    return this.state;
  }

  async #import(
    sourceId: string,
    profileId: string,
    active: { id: string; abort: AbortController },
  ) {
    const result = counts();
    const operationId = active.id;
    const signal = active.abort.signal;
    let target: CookieTarget | undefined;
    try {
      if (this.dependencies.storage().status !== "protected")
        throw new CookieReadError("storageUnavailable");
      const sources = await this.dependencies.discover();
      signal.throwIfAborted();
      const source = sources.find((s) => s.id === sourceId);
      const profile = source?.profiles.find((p) => p.id === profileId);
      if (!source || !profile) throw new CookieReadError("invalidSource");
      if (source.unavailable) throw new CookieReadError(source.unavailable);
      if (!(await this.dependencies.confirm(source.name, profile.name))) active.abort.abort();
      signal.throwIfAborted();
      if (await this.dependencies.running(source)) throw new CookieReadError("browserRunning");
      const read = await this.dependencies.read(source, profile, signal);
      signal.throwIfAborted();
      if (await this.dependencies.running(source)) throw new CookieReadError("browserRunning");
      if (this.dependencies.storage().status !== "protected")
        throw new CookieReadError("storageUnavailable");
      result.skipped = read.skipped;
      result.warnings = read.warnings ?? [];
      if (!read.cookies.length && result.warnings.length)
        throw new CookieReadError(result.warnings[0]);
      target = this.dependencies.target();
      for (let i = 0; i < read.cookies.length; i++) {
        if (signal.aborted) {
          result.skipped += read.cookies.length - i;
          break;
        }
        this.state = { status: "writing", operationId, processed: i, total: read.cookies.length };
        try {
          await target.set(read.cookies[i]);
          result.imported++;
          result.persisted = false;
        } catch {
          result.failed++;
        }
        if (i % 100 === 0) await setImmediate();
      }
      if (result.imported) {
        await target.flushStore();
        result.persisted = true;
      }
      this.state = result.failed
        ? { status: "failed", operationId, reason: "writeFailed", result }
        : { status: signal.aborted ? "cancelled" : "complete", operationId, result };
    } catch (e) {
      if (result.imported && !result.persisted && target) {
        try {
          await target.flushStore();
          result.persisted = true;
        } catch {}
      }
      this.state = signal.aborted
        ? { status: "cancelled", operationId, result }
        : {
            status: "failed",
            operationId,
            reason:
              e instanceof CookieReadError
                ? e.reason
                : e instanceof SourceCheckUnavailable
                  ? "sourceCheckUnavailable"
                  : target
                    ? "writeFailed"
                    : "readFailed",
            result,
          };
    }
  }
}
