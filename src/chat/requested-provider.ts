import type { Store } from "../store.ts";

type CatalogProvider = {
  instanceId: string;
  driver?: string;
  displayName?: string;
  enabled?: boolean;
  models?: { slug: string; name?: string; isDefault?: boolean }[];
};

// What people call each provider when they ask for it.
const ALIASES: Record<string, string[]> = {
  codex: ["codex", "openai", "chatgpt"],
  claudeAgent: ["claude", "claude code", "anthropic"],
  grok: ["grok", "xai"],
  cursor: ["cursor"],
  opencode: ["opencode"],
  antigravity: ["antigravity", "gemini"],
  muse: ["muse"],
  pi: ["pi agent"],
};
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The provider (and model, when named) the user asked a project worker to use, such as "ask Claude
 * to fix the UI" or "have Grok 4.7 try it". Null unless exactly one enabled provider is asked for.
 */
export function requestedModelSelection(store: Pick<Store, "get">, text: string) {
  const catalog = store.get<{ providers?: CatalogProvider[] }>("chat-catalog");
  const providers = (catalog?.providers ?? []).filter(
    (provider) => provider.enabled && provider.models?.length,
  );
  const lower = ` ${text.toLowerCase()} `;
  const asked = providers.filter((provider) => {
    const names = [
      ...(ALIASES[provider.driver ?? provider.instanceId] ?? []),
      provider.displayName?.toLowerCase() ?? "",
    ].filter(Boolean);
    return names.some((name) =>
      new RegExp(
        `\\b(?:ask|as|use|using|with|via|have|get|let|try|switch to|run (?:it|this) (?:on|in|with)|in|on|by)\\s+(?:the\\s+)?${escape(name)}\\b|\\b${escape(name)}\\s+(?:to|should|can|could|for)\\b`,
      ).test(lower),
    );
  });
  if (asked.length !== 1) return null;
  const provider = asked[0]!;
  const models = provider.models!;
  const named = models.find((model) =>
    [model.slug, model.name].filter(Boolean).some((label) => lower.includes(label!.toLowerCase())),
  );
  const model = named ?? models.find((item) => item.isDefault) ?? models[0]!;
  return { instanceId: provider.instanceId, model: model.slug };
}
