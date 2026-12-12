import type { ChatOutput5 as Projection } from "../shared/chat-contracts.ts";

// Keep raw content on the host. The downloadable report has the same numeric
// allowlist as the desktop view, even when providers add new metadata.
export function contextUsage(p: Projection) {
  const active = p.thread.activeProviderThreadId ??
    (p.providerThreads.length === 1 ? p.providerThreads[0]?.id : null);
  const snapshot = p.providerThreads.find(t => t.id === active)?.contextUsage;
  const turns = p.providerTurns.filter(t => t.providerThreadId === active && t.tokenUsage)
    .sort((a, b) => a.ordinal - b.ordinal)
    .map(t => {
      const u = t.tokenUsage!;
      return { ordinal: t.ordinal, used: u.usedTokens, limit: u.maxTokens ?? null,
        input: u.inputTokens ?? null, cached: u.cachedInputTokens ?? null,
        output: u.outputTokens ?? null, reasoning: u.reasoningOutputTokens ?? null,
        updated: u.updatedAt };
    });
  const latest = turns.at(-1);
  const used = latest?.used ?? snapshot?.usedTokens ?? null;
  const limit = latest?.limit ?? snapshot?.maxTokens ?? null;
  const input = latest ? latest.input : snapshot?.inputTokens ?? null;
  const cached = latest ? latest.cached : snapshot?.cachedInputTokens ?? null;
  const thinking = latest ? latest.reasoning : snapshot?.reasoningOutputTokens ?? null;

  // Estimate only the visible transcript since the latest completed compaction.
  // Never infer a provider's hidden prompts or charge a tool call twice.
  const items = p.turnItems.filter(i => i.providerThreadId === active);
  const compact = items.filter(i => i.type === "compaction" && i.status === "completed")
    .map(i => i.completedAt ?? i.updatedAt).filter((at): at is string => typeof at === "string").sort().at(-1);
  const retained = (at: unknown) => typeof at === "string" && (typeof compact !== "string" || at > compact) && (!latest || at <= latest.updated);
  const sizes = new Map<string, number>();
  function count(label: string, value: unknown) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (text) sizes.set(label, (sizes.get(label) ?? 0) + text.length);
  }
  const nodes = new Set(p.providerTurns.filter(t => t.providerThreadId === active).map(t => t.nodeId));
  for (const m of p.messages) {
    if (!retained(m.createdAt) || (p.providerThreads.length > 1 && (!m.nodeId || !nodes.has(m.nodeId)))) continue;
    count(m.role === "system" ? "System" : "Messages", m.text);
    count("Project context", m.context?.totProjectContext);
  }
  for (const item of items) {
    if (!retained(item.startedAt ?? item.updatedAt)) continue;
    switch (item.type) {
      case "command_execution": count("Shell", item.input); count("Shell", item.output); break;
      case "file_change": count("Files", item.diffStr ?? item.newStr); break;
      case "dynamic_tool": count("Tools", item.input); count("Tools", item.output); break;
    }
  }
  const categories: { label: string; tokens: number; estimated: boolean }[] = [];
  if (used !== null) {
    const reported = Math.min(used, thinking ?? 0);
    if (reported) categories.push({ label: "Thinking", tokens: reported, estimated: false });
    const chars = [...sizes.values()].reduce((a,b) => a+b, 0);
    const scale = Math.min(0.25, (used - reported) / Math.max(1, chars));
    let left = used - reported;
    for (const [label, size] of sizes) {
      const tokens = Math.floor(size * scale);
      if (tokens) categories.push({ label, tokens, estimated: true });
      left -= tokens;
    }
    if (left > 0) categories.push({ label: "Unattributed", tokens: left, estimated: true });
    categories.sort((a,b) => b.tokens - a.tokens);
  }
  return { used, limit, input, cached, categories, turns };
}
