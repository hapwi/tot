import { isManagedWorkspace } from "@t3tools/shared/totManagedWorkspace";
import { contributorSlot, totChatApplicationInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

/** Tot's main and background coordinators; personas and workers keep their own surfaces. */
export function isTotChatCoordinatorThread(threadId?: string | null): boolean {
  return Boolean(process.env.TOT_CHAT_GATEWAY_URL) && /^(tot-chat|tot-background):/.test(threadId ?? "");
}

/**
 * A provider-connected T3 Code app (Codex `codex_apps.<name>.t3_*`) serves a separate T3
 * installation under the same tool names as Tot's host-owned project and thread tools. In
 * the coordinator those duplicates route project lookups to the wrong app and surface its
 * auth errors as Tot's. Identify such connectors by their canonical T3 tool inventory, not
 * by name, and disable only them for this thread. Other apps and other clients are untouched.
 */
export function totChatShadowedAppConfig(apps: unknown): Record<string, boolean> {
  if (!Array.isArray(apps)) return {};
  const config: Record<string, boolean> = {};
  for (const app of apps) {
    if (!app || typeof app !== "object") continue;
    const { id, toolSummaries } = app as { id?: unknown; toolSummaries?: unknown };
    if (typeof id !== "string" || !/^[\w-]+$/.test(id) || !Array.isArray(toolSummaries)) continue;
    const t3Tools = toolSummaries.some((tool) => {
      const name = tool && typeof tool === "object" ? (tool as { name?: unknown }).name : undefined;
      if (typeof name !== "string") return false;
      const toolName = name.replace(/^(?:codex_apps\.[\w-]+\.|mcp__codex_apps__[\w-]+__)/, "");
      return resolveT3McpToolId(toolName)?.startsWith("t3_") === true;
    });
    if (t3Tools) config[`apps.${id}.enabled`] = false;
  }
  return config;
}

// Coordinators dispatch through MCP. Project workers and research children keep
// native execution; their IDs never match this app-owned coordinator boundary.
export function totChatCoordinatorConfig(threadId?: string,cwd?:string|null): Record<string, boolean> {
  if (process.env.TOT_CHAT_GATEWAY_URL && (contributorSlot(threadId) || isManagedWorkspace(cwd)))
    return { "features.apps": false, "features.plugins": false, "features.multi_agent": false, "features.shell_tool": false };
  if (!process.env.TOT_CHAT_GATEWAY_URL || !/^(tot-chat|tot-background|tot-persona|tot-project-bot):/.test(threadId ?? ""))
    return {};
  return {
    // T3 PR #31149 (MIT): OpenAI reasoning summaries must not block the next tool step.
    // Codex gates this to OpenAI; other provider routes retain their existing behavior.
    "features.concurrent_reasoning_summaries": true,
    ...(threadId?.startsWith("tot-project-bot:")
      ? { "features.apps": false, "features.plugins": false, "features.multi_agent": false } : {}),
    ...(/^(tot-chat|tot-background|tot-project-bot):/.test(threadId ?? "")
      ? { "features.shell_tool": false, "tools.update_plan.enabled": false } : {}),
  };
}

// Tot customizes application instructions, never the provider's base policy.
export function totChatDeveloperInstructions(upstream: string | undefined): string | undefined {
  // Collaboration modes remain upstream-owned. Tot identity has one durable
  // application-context path, which survives catalog modes and compaction.
  return upstream;
}

// Application entries survive catalog-owned collaboration modes on newer Codex models.
export function totChatAdditionalContext(_modeInstructions: string | undefined, workspace?: string | null, threadId?: string): Record<string, { kind: "application"; value: string }> {
  const chunks: string[] = [];
  let chunk = "", bytes = 0;
  for (const character of totChatApplicationInstructions(workspace, threadId)) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 1500) { chunks.push(chunk); chunk = ""; bytes = 0; }
    chunk += character; bytes += size;
  }
  if (chunk) chunks.push(chunk);
  return Object.fromEntries(chunks.map((value, index) => [
    `tot_identity_${String(index + 1).padStart(2, "0")}`, { kind: "application" as const, value },
  ]));
}
