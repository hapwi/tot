import type { McpResult, McpTool } from "../shared/worker-mcp.ts";
import { isRecord } from "../shared/json.ts";

// Adapted from T3's OrchestratorMcpService (MIT; backend/LICENSE).
// This is model-facing presentation only: backend discovery and dispatch retain the full catalog.
const fullCatalog = new Set(["codex", "claudeAgent", "muse", "grok"]);
const limit = 8;

export function backendCatalogArgs(args: Record<string, unknown>, tool?: McpTool) {
  const { search: _search, fresh: _fresh, ...backend } = args;
  if (
    isRecord(tool?.inputSchema?.properties) &&
    tool.inputSchema.properties.search &&
    typeof args.search === "string"
  )
    backend.search = args.search;
  return backend;
}

export function compactCatalog(result: McpResult, args: Record<string, unknown>): McpResult {
  const value = result.structuredContent;
  if (result.isError || !isRecord(value) || !Array.isArray(value.providers)) return result;
  const terms =
    typeof args.search === "string"
      ? args.search.toLowerCase().trim().split(/\s+/).filter(Boolean)
      : [];
  const providers = value.providers.map((provider: unknown) => {
    if (!isRecord(provider) || !Array.isArray(provider.models)) return provider;
    const visible = provider.models.filter(isRecord);
    const matches = terms.length
      ? visible.filter((model) =>
          terms.every((term) =>
            `${provider.providerInstanceId} ${provider.driverKind} ${provider.displayName ?? ""} ${model.id} ${model.label ?? ""}`
              .toLowerCase()
              .includes(term),
          ),
        )
      : visible;
    // A short ID can also be a prefix of dozens of variants. Keep the exact hit visible.
    if (terms.length) {
      const exact = (model: Record<string, unknown>) =>
        Number(String(model.id).toLowerCase() === terms.join(" "));
      matches.sort((a, b) => exact(b) - exact(a));
    }
    const listed =
      terms.length || !fullCatalog.has(String(provider.driverKind))
        ? matches.filter(
            (model, index) =>
              index < limit ||
              (!terms.length &&
                (model.isCustom === true ||
                  model.isFavorite === true ||
                  (provider.providerInstanceId === value.inheritedProviderInstanceId &&
                    model.id === value.inheritedModel))),
          )
        : matches;
    return {
      ...provider,
      models: listed.map((model) => ({
        ...model,
        ...(Array.isArray(model.options)
          ? {
              options: model.options.map((option) => {
                if (!isRecord(option) || typeof option.id !== "string") return option;
                // A connected newer backend may already use the concise format.
                if (Array.isArray(option.values)) return option;
                if (option.type !== "boolean" && !Array.isArray(option.options)) return option;
                const choices = Array.isArray(option.options)
                  ? option.options.filter(isRecord)
                  : [];
                const current =
                  option.currentValue ?? choices.find((choice) => choice.isDefault === true)?.id;
                return {
                  id: option.id,
                  values:
                    option.type === "boolean" ? [false, true] : choices.map((choice) => choice.id),
                  ...(current === undefined ? {} : { default: current }),
                };
              }),
            }
          : {}),
      })),
      ...(matches.length > listed.length
        ? {
            omittedModels:
              (typeof provider.omittedModels === "number" ? provider.omittedModels : 0) +
              matches.length -
              listed.length,
          }
        : {}),
    };
  });
  const compact: Record<string, unknown> = { ...value, providers };
  if (isRecord(value.features)) {
    // These are server capabilities. Tot exposes its own assignment and routine routes.
    const { batchThreadCreation: _batch, maxBatchThreads: _limit, scheduledTasks: _schedules, ...features } = value.features;
    compact.features = features;
  }
  return {
    ...result,
    structuredContent: compact,
    content: [
      { type: "text", text: JSON.stringify(compact) },
      ...(result.content ?? []).filter((item) => item.type !== "text"),
    ],
  };
}
