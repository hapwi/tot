import { setImmediate } from "node:timers/promises";
import { getPublicSuffix } from "tldts";
import {
  CookieReadError,
  type CookieReadResult,
  type ImportedCookie,
} from "./browser-cookie-readers.ts";
import type { DiscoveredSource, SourceProfile } from "./browser-import-sources.ts";
import { SourceCheckUnavailable } from "./browser-import-sources.ts";
import {
  browserImportHost,
  type CookieImportCounts,
  type CookieImportState,
  type StorageCapability,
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
  confirm(sourceName: string, profileName: string, site?: string): Promise<boolean>;
};
const counts = (): CookieImportCounts => ({
  imported: 0,
  skipped: 0,
  failed: 0,
  persisted: true,
  warnings: [],
});

// Chromium rejects these outright; the source browser may still hold them.
// oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
const INVALID_COOKIE_TEXT = /[\x00-\x08\x0a-\x1f\x7f;]/;

/**
 * Fit a cookie read from any browser to the rules Chromium enforces on write, or return null when
 * Chromium would reject it. Firefox-family browsers (Firefox, Zen) keep SameSite=None cookies
 * without Secure, which Chromium refuses; those fall back to the browser default, as Chromium
 * itself treats a cookie without a valid SameSite. Prefixed cookies keep their guarantees.
 */
export function prepareImportedCookie(cookie: ImportedCookie): ImportedCookie | null {
  if (INVALID_COOKIE_TEXT.test(cookie.name) || INVALID_COOKIE_TEXT.test(cookie.value)) return null;
  if (!cookie.name && cookie.value.includes("=")) return null;
  const name = cookie.name.toLowerCase();
  if (name.startsWith("__secure-") && !cookie.secure) return null;
  if (name.startsWith("__host-") && (!cookie.secure || cookie.domain || cookie.path !== "/"))
    return null;
  return cookie.sameSite === "no_restriction" && !cookie.secure
    ? { ...cookie, sameSite: "unspecified" }
    : cookie;
}

const cookieHost = (cookie: ImportedCookie) =>
  (cookie.domain ?? new URL(cookie.url).hostname).replace(/^\./, "").toLowerCase();
function accessibleBy(cookie: ImportedCookie, site: string) {
  const host = cookieHost(cookie);
  if (!cookie.domain) return site === host;
  if (getPublicSuffix(host, { allowPrivateDomains: true }) === host) return false;
  return site === host || site.endsWith(`.${host}`);
}
const overlaps = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/**
 * Prepare a whole source jar. Firefox-family browsers can hold a Secure cookie and a non-Secure
 * cookie with the same name on overlapping domains; Chromium refuses to let the non-Secure one
 * shadow the Secure one, so only the Secure copy is imported.
 */
export function prepareImportedCookies(cookies: readonly ImportedCookie[]) {
  const secure = new Map<string, string[]>();
  for (const cookie of cookies)
    if (cookie.secure)
      secure.set(cookie.name, [...(secure.get(cookie.name) ?? []), cookieHost(cookie)]);
  const prepared: ImportedCookie[] = [];
  let skipped = 0;
  for (const cookie of cookies) {
    const fitted = prepareImportedCookie(cookie);
    const shadowed =
      fitted &&
      !fitted.secure &&
      secure.get(fitted.name)?.some((host) => overlaps(host, cookieHost(fitted)));
    if (!fitted || shadowed) skipped++;
    else prepared.push(fitted);
  }
  return { cookies: prepared, skipped };
}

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

  startSite(sourceId: string, profileId: string, operationId: string, input: string) {
    const site = browserImportHost(input);
    if (!site) throw new Error("Enter a valid HTTPS website.");
    return this.#start(sourceId, profileId, operationId, site);
  }

  start(sourceId: string, profileId: string, operationId: string): CookieImportState {
    return this.#start(sourceId, profileId, operationId);
  }

  #start(
    sourceId: string,
    profileId: string,
    operationId: string,
    site?: string,
  ): CookieImportState {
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
    void this.#import(sourceId, profileId, active, site).finally(() => {
      if (this.#active === active) this.#active = undefined;
    });
    return this.state;
  }

  async #import(
    sourceId: string,
    profileId: string,
    active: { id: string; abort: AbortController },
    site?: string,
  ) {
    const result = counts();
    if (site) result.site = site;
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
      if (!(await this.dependencies.confirm(source.name, profile.name, site))) active.abort.abort();
      signal.throwIfAborted();
      if (await this.dependencies.running(source)) throw new CookieReadError("browserRunning");
      const read = await this.dependencies.read(source, profile, signal);
      signal.throwIfAborted();
      if (await this.dependencies.running(source)) throw new CookieReadError("browserRunning");
      if (this.dependencies.storage().status !== "protected")
        throw new CookieReadError("storageUnavailable");
      const selected = site
        ? read.cookies.filter((cookie) => accessibleBy(cookie, site))
        : read.cookies;
      const prepared = prepareImportedCookies(selected);
      result.skipped = (site ? 0 : read.skipped) + prepared.skipped;
      result.warnings = read.warnings ?? [];
      if (!prepared.cookies.length && result.warnings.length && (!site || !read.cookies.length))
        throw new CookieReadError(result.warnings[0]);
      target = this.dependencies.target();
      for (let i = 0; i < prepared.cookies.length; i++) {
        if (signal.aborted) {
          result.skipped += prepared.cookies.length - i;
          break;
        }
        this.state = {
          status: "writing",
          operationId,
          processed: i,
          total: prepared.cookies.length,
        };
        try {
          await target.set(prepared.cookies[i]!);
          result.imported++;
          result.persisted = false;
        } catch {
          // As in T3, one cookie the store refuses never fails the cookies around it.
          result.failed++;
        }
        if (i % 100 === 0) await setImmediate();
      }
      if (result.imported) {
        await target.flushStore();
        result.persisted = true;
      }
      // The import succeeds when cookies were saved; a few refused ones are reported, not fatal.
      this.state =
        result.failed && !result.imported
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
