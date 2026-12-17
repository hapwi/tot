import { createHash } from "node:crypto";
import type { McpTool, McpResult } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";
import { harnessTiming } from "./harness-performance.ts";
import { compactCatalog } from "./compact-catalog.ts";

// Provider and model catalogs are large and rarely change inside one coordinator run. A repeat
// call that returns exactly what this run already received answers with a small marker instead.
// Native and regular-T3 catalogs use separate scopes, so one never stands in for the other.
export const CATALOG_TOOL = "orchestrator_capabilities";

const freshProperty = {
  type: "boolean",
  description: "Refresh or restore a catalog lost from context. Keeps the same search filter.",
};

/** Declares the recovery flag so schema validation accepts it; it is stripped before the call. */
export function withFreshCatalog(tool: McpTool): McpTool {
  if (tool.name !== CATALOG_TOOL) return tool;
  const properties = isRecord(tool.inputSchema?.properties) ? tool.inputSchema.properties : {};
  return {
    ...tool,
    description:
      "List delegation providers, modes and model options. Large catalogs show a short list; search finds any model. Inherited settings need no lookup. Repeats return an unchanged marker; fresh:true refreshes or restores lost context.",
    inputSchema: {
      type: "object",
      ...tool.inputSchema,
      properties: {
        ...properties,
        search: properties.search ?? {
          type: "string",
          maxLength: 200,
          description: "Find models by name or ID.",
        },
        fresh: freshProperty,
      },
    },
  };
}

type CatalogFlight = { latest: boolean; promise: Promise<McpResult> };

export class CatalogMemory {
  private seen = new Map<string, string>();
  private cached = new Map<string, { result: McpResult; expires: number }>();
  private pending = new Map<string, CatalogFlight>();
  private expiry?: NodeJS.Timeout;
  private ttlMs: number;
  private now: () => number;
  constructor(ttlMs = 10_000, now = Date.now) {
    this.ttlMs = ttlMs;
    this.now = now;
  }

  // Drop full catalogs even if the next request never arrives. Keep only
  // the small per-run digests needed to recognize an unchanged response.
  private scheduleExpiry() {
    if (this.expiry || !this.cached.size) return;
    this.expiry = setTimeout(() => {
      this.expiry = undefined;
      const now = this.now();
      for (const [key, entry] of this.cached) {
        if (entry.expires <= now) this.cached.delete(key);
      }
      this.scheduleExpiry();
    }, this.ttlMs).unref();
  }

  /** Cache only successful catalog reads, scoped to credentials, run and exact query. */
  async read(
    scope: string,
    runId: string,
    args: Record<string, unknown>,
    fresh: boolean,
    load: () => Promise<McpResult>,
  ) {
    const key = JSON.stringify([scope, runId, args]);
    const cached = this.cached.get(key);
    let result: McpResult;
    if (!fresh && cached && this.now() < cached.expires) result = cached.result;
    else {
      let flight = fresh ? undefined : this.pending.get(key);
      if (!flight) {
        // An explicit refresh must not join an older observation or let it overwrite fresh data.
        const previous = this.pending.get(key);
        if (previous) previous.latest = false;
        if (fresh) this.cached.delete(key);
        const next: CatalogFlight = {
          latest: true,
          promise: Promise.resolve()
            .then(() => harnessTiming("catalog_fetch", load))
            .then(
              (raw) => {
                const loaded = compactCatalog(raw, args);
                if (next.latest) {
                  this.cached.delete(key);
                  if (!loaded.isError && this.ttlMs > 0) {
                    this.cached.set(key, { result: loaded, expires: this.now() + this.ttlMs });
                    if (this.cached.size > 32) this.cached.delete(this.cached.keys().next().value!);
                    this.scheduleExpiry();
                  }
                }
                return loaded;
              },
              (error) => {
                if (next.latest) this.cached.delete(key);
                throw error;
              },
            )
            .finally(() => {
              if (this.pending.get(key) === next) this.pending.delete(key);
            }),
        };
        this.pending.set(key, next);
        flight = next;
      }
      result = await flight.promise;
      if (!flight.latest) return result;
    }
    return this.settle(scope, runId, args, fresh, result);
  }

  /** Removes the recovery flag from the arguments forwarded to T3. */
  takeFresh(args: Record<string, unknown>) {
    const fresh = args.fresh === true;
    delete args.fresh;
    return fresh;
  }

  /**
   * Returns the result unchanged unless this run already received the identical result for the
   * same scope and arguments. A new run, any change, an error result or fresh:true returns it whole.
   */
  settle<T extends { isError?: boolean; structuredContent?: unknown; content?: unknown }>(
    scope: string,
    runId: string,
    args: Record<string, unknown>,
    fresh: boolean,
    result: T,
  ): T | { structuredContent: Record<string, unknown>; content: { type: "text"; text: string }[] } {
    const key = createHash("sha256")
      .update(JSON.stringify([scope, runId, args]))
      .digest("hex");
    if (result.isError) {
      this.seen.delete(key);
      return result;
    }
    const digest = createHash("sha256")
      .update(JSON.stringify([result.structuredContent ?? null, result.content ?? null]))
      .digest("hex")
      .slice(0, 16);
    const unchanged = !fresh && this.seen.get(key) === digest;
    this.seen.delete(key);
    this.seen.set(key, digest);
    if (this.seen.size > 32) this.seen.delete(this.seen.keys().next().value!);
    if (!unchanged) return result;
    const marker = {
      unchanged: true,
      digest,
      note: "Reuse this query's catalog. fresh:true restores it after context loss; search finds omitted models.",
    };
    return { structuredContent: marker, content: [{ type: "text", text: JSON.stringify(marker) }] };
  }
}
