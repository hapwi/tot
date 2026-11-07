import { totChatApplicationInstructions } from "@t3tools/provider-core/server/runtimeInstructions";

// Coordinators dispatch through MCP. Project workers and research children keep
// native execution; their IDs never match this app-owned coordinator boundary.
export function totChatCoordinatorConfig(threadId?: string): Record<string, boolean> {
  if (!process.env.TOT_CHAT_GATEWAY_URL || !/^(tot-chat|tot-background|tot-persona):/.test(threadId ?? ""))
    return {};
  return {
    // T3 PR #31149 (MIT): OpenAI reasoning summaries must not block the next tool step.
    // Codex gates this to OpenAI; other provider routes retain their existing behavior.
    "features.concurrent_reasoning_summaries": true,
    ...(/^(tot-chat|tot-background):/.test(threadId ?? "")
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
