import { type ModelCatalog, normalizeModelSelection, optionSelections } from "../model-options.ts";
import { isRecord } from "../shared/json.ts";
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
  // A correction often names both the rejected model and its replacement.
  const lower = ` ${text.toLowerCase()} `.replace(
    /\b(?:don['’]?t|do not|never)\s+(?:use|ask|keep)\s+[\w.-]+/g,
    " ",
  );
  const namedModels = providers.flatMap((provider) =>
    (provider.models ?? [])
      .filter((model) => {
        const label = escape(model.slug.replace(/^gpt-/i, "")).replaceAll("-", "[ -]");
        return new RegExp(`\\b(?:use|using|switch to|with)\\s+(?:gpt[ -])?${label}\\b`, "i").test(
          lower,
        );
      })
      .map((model) => ({ instanceId: provider.instanceId, model: model.slug })),
  );
  if (namedModels.length === 1) return namedModels[0]!;
  if (namedModels.length > 1) return null;
  const familyRequest = lower.match(
    /\b(?:ask|have|use|keep|let|with|why did you stop)\s+(opus|sonnet|haiku)\b/,
  )?.[1];
  const asked = providers.filter((provider) => {
    const driver = provider.driver ?? provider.instanceId;
    if (familyRequest && driver === "claudeAgent") return true;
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
  const models =
    familyRequest && (provider.driver ?? provider.instanceId) === "claudeAgent"
      ? provider.models!.filter((model) =>
          new RegExp(`\\b${familyRequest}\\b`, "i").test(model.slug + " " + (model.name ?? "")),
        )
      : provider.models!;
  if (!models.length)
    throw new Error(`The requested ${familyRequest} model is unavailable on this provider.`);
  const named = models.find((model) =>
    [model.slug, model.name].filter(Boolean).some((label) => lower.includes(label!.toLowerCase())),
  );
  const model = named ?? models.find((item) => item.isDefault) ?? models[0]!;
  return { instanceId: provider.instanceId, model: model.slug };
}

type WorkerProviders = ReadonlyArray<ModelCatalog["providers"][number] & { canRunChildTask?: boolean }>;

export function workerModelPreference(value: unknown, providers: WorkerProviders) {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error("Choose a worker model or Follow Tot.");
  const selection = normalizeModelSelection(
    { instanceId: value.providerId, model: value.modelId, options: value.options },
    { providers: providers.filter((p) => p.canRunChildTask !== false) },
  );
  return {
    providerId: selection.instanceId,
    modelId: selection.model,
    options: Object.fromEntries(selection.options.map(({ id, value }) => [id, value])),
  };
}

/** A default for this project takes precedence over the shared project-work default. */
export function savedProjectModel(
  store: Store,
  providers: WorkerProviders,
  projectId = "__workspace__",
) {
  const preferenceModel = store.get("preferences")?.workerModel;
  const fact = store
    .statement(
      `SELECT scope, value FROM memory_facts WHERE scope IN (?, '__workspace__') AND category='preference'
     AND status='current' AND key IN ('project-work.default-model','project-work.model')
     ORDER BY (scope=?) DESC, updated_at DESC, key ASC LIMIT 1`,
    )
    .get(projectId, projectId);
  // An explicit Settings choice (including Follow Tot) supersedes an old
  // workspace memory. Project-specific preferences still take priority.
  if (preferenceModel !== undefined && (!fact || fact.scope === "__workspace__")) {
    if (!preferenceModel) return null;
    try {
      const saved = workerModelPreference(preferenceModel, providers)!;
      return {
        instanceId: saved.providerId,
        model: saved.modelId,
        options: optionSelections(saved.options),
      };
    } catch {
      throw new Error("The saved worker model or its options are unavailable. Choose another worker model in Settings → Providers.");
    }
  }
  if (!fact) return null;
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const preference = normalize(String(fact.value)).replace(/^use (?:the )?/, "") + " ";
  const matches = providers.flatMap((provider) =>
    provider.models.flatMap((model) => {
      const names = [model.id, model.label ?? ""].map(normalize).filter(Boolean);
      const length = Math.max(
        0,
        ...names.filter((name) => preference.startsWith(name + " ")).map((name) => name.length),
      );
      return length ? [{ provider, model, length }] : [];
    }),
  );
  const longest = Math.max(0, ...matches.map((match) => match.length));
  const candidates = matches.filter((match) => match.length === longest);
  const previous = store.get("selection");
  const chosen =
    candidates.find(({ provider }) => provider.providerInstanceId === previous?.providerId) ??
    (candidates.length === 1 ? candidates[0] : undefined);
  if (!chosen)
    throw new Error(
      "The saved project-work model could not be matched to one provider in this worker’s catalog. Check the saved model and available providers.",
    );
  const options =
    chosen.provider.providerInstanceId === previous?.providerId
      ? Object.entries(previous.options ?? {})
          .filter(([id, value]) =>
            chosen.model.options?.some(
              (option) =>
                option.id === id &&
                (option.type === "boolean"
                  ? typeof value === "boolean"
                  : option.options.some((choice) => choice.id === value)),
            ),
          )
          .map(([id, value]) => ({ id, value }))
      : [];
  return { instanceId: chosen.provider.providerInstanceId, model: chosen.model.id, options };
}

/** Resolve a one-off request, then project and workspace defaults, then the lead. */
export function defaultWorkerSelection(
  store: Store,
  request: string,
  providers: WorkerProviders,
  projectId = "__workspace__",
) {
  const requested = request.trim() ? requestedModelSelection(store, request) : null;
  if (requested) return { ...requested, options: [] };
  const project = savedProjectModel(store, providers, projectId);
  if (project) return project;
  const saved = store.get("chat-selection") ?? store.get("selection");
  if (!saved?.providerId || !saved.modelId) return null;
  const model = providers
    .find((provider) => provider.providerInstanceId === saved.providerId)
    ?.models.find((item) => item.id === saved.modelId);
  return {
    instanceId: saved.providerId,
    model: saved.modelId,
    options: Object.entries(saved.options ?? {})
      .filter(
        ([id, value]) =>
          !model ||
          model.options?.some(
            (option) =>
              option.id === id &&
              (option.type === "boolean"
                ? typeof value === "boolean"
                : option.options.some((choice) => choice.id === value)),
          ),
      )
      .map(([id, value]) => ({ id, value })),
  };
}
