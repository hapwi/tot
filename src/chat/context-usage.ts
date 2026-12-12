import { codexContext } from "./codex-context.ts";
import type { ChatOutput5 as Projection } from "../shared/chat-contracts.ts";

// Keep raw content on the host. The downloadable report has the same numeric
// allowlist as the desktop view, even when providers add new metadata.
function activeProvider(p: Projection) {
  const active = p.thread.activeProviderThreadId ??
    (p.providerThreads.length === 1 ? p.providerThreads[0]?.id : null);
  return p.providerThreads.find(t => t.id === active);
}

export function contextUsage(p: Projection) {
  const provider = activeProvider(p);
  const active = provider?.id;
  const snapshot = provider?.contextUsage;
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
  const compaction = items.filter(i => i.type === "compaction")
    .filter(i => i.status === "completed" && (!latest || (i.completedAt ?? i.updatedAt) <= latest.updated))
    .sort((a,b) => (a.completedAt ?? a.updatedAt).localeCompare(b.completedAt ?? b.updatedAt)).at(-1);
  const compact = compaction?.completedAt ?? compaction?.updatedAt;
  const retained = (at: unknown) => typeof at === "string" && (typeof compact !== "string" || at > compact) && (!latest || at <= latest.updated);
  const sizes = new Map<string, number>();
  function count(label: string, value: unknown) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (text) sizes.set(label, (sizes.get(label) ?? 0) + text.length);
  }
  count("Summary", compaction?.summary);
  const messages = new Set<string>();
  const nodes = new Set(p.providerTurns.filter(t => t.providerThreadId === active).map(t => t.nodeId));
  for (const m of p.messages) {
    if (!retained(m.createdAt) || (p.providerThreads.length > 1 && (!m.nodeId || !nodes.has(m.nodeId)))) continue;
    messages.add(m.id);
    count(m.role === "system" ? "System" : "Messages", m.text);
    count("Project context", m.context?.totProjectContext);
  }
  for (const item of items) {
    if (!retained(item.startedAt ?? item.updatedAt)) continue;
    switch (item.type) {
      case "user_message":
      case "assistant_message":
        if (!messages.has(item.messageId)) {
          messages.add(item.messageId);
          count("Messages", item.text);
          if (item.type === "user_message") count("Project context", item.context?.totProjectContext);
        }
        break;
      case "handoff": count("Summary", item.summary); break;
      case "proposed_plan": count("Messages", item.markdown); break;
      case "subagent": count("Tools", item.prompt); count("Tools", item.result); break;
      case "web_search": count("Tools", item.patterns); count("Tools", item.results); break;
      case "command_execution": count("Shell", item.input); count("Shell", item.output); break;
      case "file_change": count("Files", item.diffStr ?? item.newStr); break;
      case "dynamic_tool": count("Tools", item.input); count("Tools", item.output); break;
    }
  }
  return { used, limit, input, cached, categories: breakdown(used, sizes, thinking), turns };
}

function breakdown(used: number | null, sizes: Map<string, number>, thinking: number | null, estimated = false) {
  const categories: { label: string; tokens: number; estimated: boolean }[] = [];
  if (used !== null) {
    const reported = Math.min(used, thinking ?? 0);
    if (reported) categories.push({ label: "Thinking", tokens: reported, estimated });
    const chars = [...sizes.values()].reduce((a,b) => a+b, 0);
    // Round cumulative boundaries so rounding cannot create a spurious remainder.
    const budget = Math.min(Math.round(chars / 4), used - reported);
    let left = used - reported;
    let through = 0;
    for (const [label, size] of sizes) {
      const start = through;
      through += size;
      const tokens = Math.round(through * budget / chars) - Math.round(start * budget / chars);
      if (tokens) categories.push({ label, tokens, estimated: true });
      left -= tokens;
    }
    if (left > 0) categories.push({ label: "Unattributed", tokens: left, estimated: true });
    categories.sort((a,b) => b.tokens - a.tokens);
  }
  return categories;
}

// Only a full, authorized Context request reads the native session. The
// composer meter stays on the small projection path.
export async function contextReport(p: Projection, home?: string) {
  const report = contextUsage(p);
  const provider = activeProvider(p);
  const ref = provider?.nativeThreadRef;
  const latest = report.turns.at(-1);
  if (provider?.driver === "codex" && ref?.driver === "codex" && ref.strength === "strong" &&
      ref.nativeId && latest && latest.input !== null && latest.output !== null) {
    const native = await codexContext(ref.nativeId, latest, home);
    if (native) report.categories = breakdown(report.used, native.sizes, native.thinking, true);
  }
  return report;
}
