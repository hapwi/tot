import { isRecord } from "../shared/json.ts";
import { ContextSizes } from "./context-details.ts";
import { codexContext } from "./codex-context.ts";
import type { ChatOutput5 as Projection } from "../shared/chat-contracts.ts";

// Keep raw content on the host. The downloadable report has the same numeric
// allowlist as the desktop view, even when providers add new metadata.
function activeProvider(p: Projection) {
  const active = p.thread.activeProviderThreadId ??
    (p.providerThreads.length === 1 ? p.providerThreads[0]?.id : null);
  return p.providerThreads.find(t => t.id === active);
}

export function contextUsage(p: Projection, meterOnly = false) {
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

  if (meterOnly) return { used, limit, input, cached, categories: [], turns };
  // Estimate only the visible transcript since the latest completed compaction.
  // Never infer a provider's hidden prompts or charge a tool call twice.
  const items = p.turnItems.filter(i => i.providerThreadId === active);
  let compact: string | undefined;
  let summary: unknown;
  for (const item of items) {
    if (item.type !== "compaction" || item.status !== "completed") continue;
    const end = typeof item.completedAt === "string" ? item.completedAt : item.updatedAt;
    if (typeof end !== "string" || (latest && end > latest.updated) || (compact && compact >= end)) continue;
    compact = end;
    summary = item.summary;
  }
  const retained = (at: unknown) => typeof at === "string" && (typeof compact !== "string" || at > compact) && (!latest || at <= latest.updated);
  const report = new ContextSizes();
  const count = report.add.bind(report);
  count("Summary", "Compacted history", summary);
  const messages = new Set<string>();
  const nodes = new Set(p.providerTurns.filter(t => t.providerThreadId === active).map(t => t.nodeId));
  for (const m of p.messages) {
    if (!retained(m.createdAt) || (p.providerThreads.length > 1 && (!m.nodeId || !nodes.has(m.nodeId)))) continue;
    messages.add(m.id);
    count(m.role === "system" ? "System" : "Messages", m.role === "assistant" ? "Assistant" : m.role === "user" ? "User" : "System instructions", m.text);
    count("Project context", "Workspace context", m.context?.totProjectContext);
  }
  for (const item of items) {
    if (!retained(item.startedAt ?? item.updatedAt)) continue;
    switch (item.type) {
      case "user_message":
      case "assistant_message":
        if (typeof item.messageId !== "string" || !messages.has(item.messageId)) {
          if (typeof item.messageId === "string") messages.add(item.messageId);
          count("Messages", item.type === "user_message" ? "User" : "Assistant", item.text);
          if (item.type === "user_message" && isRecord(item.context))
            count("Project context", "Workspace context", item.context.totProjectContext);
        }
        break;
      case "handoff": count("Summary", "Compacted history", item.summary); break;
      case "proposed_plan": count("Messages", "Plans", item.markdown); break;
      case "subagent": count("Tools", "Agents", item.prompt); count("Tools", "Agents", item.result, 0); break;
      case "web_search": count("Tools", "Web searches", item.patterns); count("Tools", "Web searches", item.results, 0); break;
      case "file_search": count("Files", "File searches", item.pattern); count("Files", "File searches", item.results, 0); break;
      case "command_execution": count("Shell", "Commands", item.input); count("Shell", "Commands", item.output, 0); break;
      case "file_change": count("Files", "Changes", item.diffStr ?? item.newStr); break;
      case "dynamic_tool": count("Tools", "Tool calls", item.input); count("Tools", "Tool calls", item.output, 0); break;
    }
  }
  return { used, limit, input, cached, categories: breakdown(used, report, thinking), turns };
}

function breakdown(used: number | null, report: ContextSizes, thinking: number | null, estimated = false) {
  const { sizes, details } = report;
  type Part = { label: string; tokens: number; count: number };
  const categories: { label: string; tokens: number; estimated: boolean; details?: Part[] }[] = [];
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
      if (tokens) {
        let offset = 0;
        const parts = [...(details.get(label)?.values() ?? [])]
          .sort((a, b) => b.chars - a.chars)
          .map(part => {
            const before = Math.round(tokens * offset / size);
            offset += part.chars;
            return { label: part.label, count: part.count, tokens: Math.round(tokens * offset / size) - before };
          });
        categories.push({ label, tokens, estimated: true, details: parts });
      }
      left -= tokens;
    }
    if (left > 0) categories.push({ label: "Unattributed", tokens: left, estimated: true });
    categories.sort((a,b) => b.tokens - a.tokens);
  }
  return categories;
}

type ProviderProfiles = {
  contextHome(instanceId: string): Promise<string | undefined>;
};

// Resolve only the active instance on full requests. Never guess another
// account's home when the profile is missing, private or ambiguous.
export async function contextReport(p: Projection, profiles: ProviderProfiles) {
  const report = contextUsage(p);
  const provider = activeProvider(p);
  const ref = provider?.nativeThreadRef;
  const latest = report.turns.at(-1);
  if (provider?.driver !== "codex" || ref?.driver !== "codex" || ref.strength !== "strong" ||
      !ref.nativeId || !latest || latest.input === null || latest.output === null ||
      !provider.providerInstanceId || (provider.appThreadId && provider.appThreadId !== p.thread.id)) return report;
  const home = await profiles.contextHome(provider.providerInstanceId).catch(() => undefined);
  if (!home) return report;
  const turn = p.providerTurns.find(t => t.providerThreadId === provider.id && t.ordinal === latest.ordinal);
  const turnRef = turn?.nativeTurnRef;
  const turnId = turnRef?.driver === "codex" && turnRef.strength === "strong" ? turnRef.nativeId : null;
  const native = await codexContext(ref.nativeId, latest, home, turnId);
  if (native) report.categories = breakdown(report.used, native.report, native.thinking, true);
  return report;
}
