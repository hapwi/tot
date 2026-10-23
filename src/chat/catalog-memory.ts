import { createHash } from "node:crypto";
import type { McpTool } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";

// Provider and model catalogs are large and rarely change inside one coordinator run. A repeat
// call that returns exactly what this run already received answers with a small marker instead.
// Native and regular-T3 catalogs use separate scopes, so one never stands in for the other.
export const CATALOG_TOOL = "orchestrator_capabilities";

const freshProperty = {
  type: "boolean",
  description:
    "Return the complete catalog even when this run already received identical data. Set it after context was compacted or reset, or when the earlier catalog is no longer visible.",
};

/** Declares the recovery flag so schema validation accepts it; it is stripped before the call. */
export function withFreshCatalog(tool: McpTool): McpTool {
  if (tool.name !== CATALOG_TOOL) return tool;
  const properties = isRecord(tool.inputSchema?.properties) ? tool.inputSchema.properties : {};
  return {
    ...tool,
    description:
      `${tool.description ?? ""} Within one run an identical repeat returns an unchanged marker; pass fresh:true to receive the full catalog again after context loss.`.trim(),
    inputSchema: { type: "object", ...tool.inputSchema, properties: { ...properties, fresh: freshProperty } },
  };
}

export class CatalogMemory {
  private runId = "";
  private seen = new Map<string, string>();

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
    if (this.runId !== runId) {
      this.runId = runId;
      this.seen.clear();
    }
    const key = createHash("sha256").update(JSON.stringify([scope, args])).digest("hex");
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
      note: "This run already received this exact catalog. Reuse it; call again with fresh:true for the full catalog if it is no longer in context.",
    };
    return { structuredContent: marker, content: [{ type: "text", text: JSON.stringify(marker) }] };
  }
}
