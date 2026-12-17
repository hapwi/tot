import { isRecord } from "../shared/json.ts";
import type { ModelOption, ModelOptionChoice, Selection } from "../../native-viewers/src/lib/api.ts";
import type { Model } from "./generated/v2/Model.ts";
export type Capabilities = { optionDescriptors: ModelOption[] };
export type ModelSource = string | Record<string, unknown> | null;
export type CoordinatorModel = {
  id: string;
  model: string;
  discoveryId?: string;
  label: string;
  hidden?: boolean;
  isCustom: boolean;
  capabilities: Capabilities | null;
  inputModalities: string[];
  provenance: {
    inventory: ModelSource;
    name: ModelSource;
    capabilities: string;
    fallbackModel?: string | null;
  };
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  serviceTiers?: { id: string; name: string }[];
};
export type CoordinatorCatalog = {
  profileId: string;
  accountFingerprint: string;
  models: (CoordinatorModel & {
    supportedReasoningEfforts: { reasoningEffort: string }[];
    serviceTiers: { id: string; name: string }[];
  })[];
  authenticated: boolean;
  accountType: string | null;
  rawModelCount: number;
  acceptance: string;
  checkedAt: string;
  hash?: string;
};
// Focused MIT T3 adaptation. Provenance: vendor/t3-runtime/SOURCE.json.
const text = (value: unknown): value is string =>
  typeof value === "string" && Boolean(value.trim());
const option = (value: unknown): value is ModelOptionChoice =>
  isRecord(value) &&
  text(value.id) &&
  text(value.label) &&
  (value.description === undefined || text(value.description)) &&
  (value.isDefault === undefined || typeof value.isDefault === "boolean");
function capabilities(value: unknown): Capabilities | null {
  if (!isRecord(value)) return null;
  const descriptors = value.optionDescriptors === undefined ? [] : value.optionDescriptors;
  if (
    !Array.isArray(descriptors) ||
    !descriptors.every(
      (d) =>
        isRecord(d) &&
        text(d.id) &&
        text(d.label) &&
        (d.description === undefined || text(d.description)) &&
        (d.type === "boolean"
          ? d.currentValue === undefined || typeof d.currentValue === "boolean"
          : d.type === "select" &&
            Array.isArray(d.options) &&
            d.options.every(option) &&
            (d.currentValue === undefined || text(d.currentValue)) &&
            (d.promptInjectedValues === undefined ||
              (Array.isArray(d.promptInjectedValues) && d.promptInjectedValues.every(text)))),
    )
  )
    return null;
  const parsed = descriptors as ModelOption[];
  return {
    optionDescriptors: parsed.map((d): ModelOption => {
      const common = {
        id: d.id.trim(),
        label: d.label.trim(),
        ...(d.description ? { description: d.description.trim() } : {}),
      };
      if (d.type === "boolean")
        return {
          ...common,
          type: "boolean",
          ...(d.currentValue === undefined ? {} : { currentValue: d.currentValue }),
        };
      return {
        ...common,
        type: "select",
        ...(d.currentValue === undefined ? {} : { currentValue: d.currentValue?.trim() }),
        options: d.options.map((o) => ({
          id: o.id.trim(),
          label: o.label.trim(),
          ...(o.description ? { description: o.description.trim() } : {}),
          ...(o.isDefault === undefined ? {} : { isDefault: o.isDefault }),
        })),
        ...(d.promptInjectedValues
          ? { promptInjectedValues: d.promptInjectedValues.map((value) => value.trim()) }
          : {}),
      };
    }),
  };
}
function rawCapabilities(model: Model): Capabilities {
  const family = model.model.startsWith("openai.gpt-") ? model.model.slice(7) : model.model;
  const defaultEffort = family === "gpt-6-astra" ? "medium" : model.defaultReasoningEffort;
  const effortLabels: Record<string, string> = {
    none: "None",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra High",
    max: "Max",
    ultra: "Ultra",
  };
  const efforts = model.supportedReasoningEfforts.map(({ reasoningEffort: id }) => ({
    id,
    label: effortLabels[id] ?? id,
    ...(id === defaultEffort ? { isDefault: true } : {}),
  }));
  const tiers = model.serviceTiers?.length
    ? model.serviceTiers
    : (model.additionalSpeedTiers ?? []).map((id: string) => ({
        id,
        name: id === "fast" ? "Fast" : id,
        description: "",
      }));
  const defaultTier = tiers.some((t) => t.id === model.defaultServiceTier)
    ? model.defaultServiceTier
    : "default";
  return {
    optionDescriptors: [
      ...(efforts.length
        ? [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select" as const,
              options: efforts,
              ...(efforts.find((e) => e.isDefault) ? { currentValue: defaultEffort } : {}),
            },
          ]
        : []),
      ...(tiers.length
        ? [
            {
              id: "serviceTier",
              label: "Service Tier",
              type: "select" as const,
              options: [
                {
                  id: "default",
                  label: "Standard",
                  ...(defaultTier === "default" ? { isDefault: true } : {}),
                },
                ...tiers.map((t) => ({
                  id: t.id,
                  label: t.name,
                  ...((t.id === "ultrafast" ? "Even faster, more expensive" : t.description)
                    ? {
                        description:
                          t.id === "ultrafast" ? "Even faster, more expensive" : t.description,
                      }
                    : {}),
                  ...(t.id === defaultTier ? { isDefault: true } : {}),
                })),
              ],
              currentValue: defaultTier,
            },
          ]
        : []),
    ],
  };
}
// T3 trims custom provider-owned IDs and never expands aliases.
export function configuredEntries(settings: unknown) {
  const seen = new Set();
  return (Array.isArray(settings) ? settings : []).flatMap((raw) => {
    const entry = typeof raw === "string" ? { slug: raw } : isRecord(raw) ? raw : {};
    const slug = typeof entry?.slug === "string" ? entry.slug.trim() : "";
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [
      {
        slug,
        name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : slug,
        capabilities: capabilities(entry.capabilities),
      },
    ];
  });
}
export function coordinatorModels(raw: Model[], customSettings: unknown, source: ModelSource) {
  const custom = configuredEntries(customSettings);
  const names = new Map(custom.filter((e) => e.name !== e.slug).map((e) => [e.slug, e.name]));
  const models: CoordinatorModel[] = raw.map((model) => ({
    id: model.model,
    model: model.model,
    discoveryId: model.id,
    label:
      names.get(model.model) ??
      model.displayName
        .replace(/^gpt/i, "GPT")
        .replace(/-([a-z])/g, (_, c: string) => "-" + c.toUpperCase()),
    hidden: model.hidden,
    isCustom: false,
    capabilities: rawCapabilities(model),
    inputModalities: model.inputModalities,
    provenance: {
      inventory: "native-model-list",
      name: names.has(model.model) ? source : "native-model-list",
      capabilities: "native-model-list",
    },
  }));
  // Preserve the provider's order: T3 borrows the first built-in's capabilities.
  const fallback = models.find((m) => m.capabilities);
  const seen = new Set(models.map((m) => m.id));
  for (const entry of custom) {
    if (seen.has(entry.slug)) continue;
    seen.add(entry.slug);
    models.push({
      id: entry.slug,
      model: entry.slug,
      label: entry.name,
      isCustom: true,
      capabilities: entry.capabilities ?? fallback?.capabilities ?? null,
      provenance: {
        inventory: source,
        name: source,
        capabilities: entry.capabilities
          ? "explicit-custom-settings"
          : fallback
            ? "first-built-in-fallback"
            : "unknown",
        fallbackModel: entry.capabilities ? null : (fallback?.id ?? null),
      },
      inputModalities: [],
    });
  }
  return models.map((model) => {
    const descriptors = model.capabilities?.optionDescriptors ?? [];
    const tiers =
      descriptors.find(
        (d): d is Extract<ModelOption, { type: "select" }> =>
          d.id === "serviceTier" && d.type === "select",
      )?.options ?? [];
    return {
      ...model,
      supportedReasoningEfforts: (
        descriptors.find(
          (d): d is Extract<ModelOption, { type: "select" }> =>
            d.id === "reasoningEffort" && d.type === "select",
        )?.options ?? []
      ).map((o) => ({ reasoningEffort: o.id })),
      // Standard is a protocol value, independent of additional paid tiers.
      serviceTiers: [
        { id: "default", name: "Standard" },
        ...tiers
          .filter((t: { id: string }) => t.id !== "default")
          .map((t) => ({ id: t.id, name: t.label })),
      ],
    };
  });
}
export function selectionOptions(
  selection:
    | Pick<Selection, "options">
    | { options?: { id: string; value: string | boolean }[] }
    | null,
) {
  const values = (
    Array.isArray(selection?.options)
      ? selection.options
      : Object.entries(selection?.options ?? {}).map(([id, value]) => ({ id, value }))
  ).flatMap(({ id, value }) =>
    typeof id === "string" &&
    id.trim() &&
    (typeof value === "boolean" || (typeof value === "string" && value.trim()))
      ? [{ id: id.trim(), value: typeof value === "string" ? value.trim() : value }]
      : [],
  );
  const value = (id: string) => values.find((o) => o.id === id)?.value;
  const string = (id: string) => {
    const entry = value(id);
    return typeof entry === "string" ? entry : undefined;
  };
  return {
    effort: string("reasoningEffort"),
    serviceTier: string("serviceTier") ?? (value("fastMode") === true ? "fast" : undefined),
  };
}
export function validateOptions(
  catalog: CoordinatorCatalog,
  input: { modelId: string; effort?: string; serviceTier: string },
) {
  const model = catalog.models.find((m) => m.id === input.modelId);
  if (
    !model ||
    (input.effort !== undefined &&
      !model.supportedReasoningEfforts.some((e) => e.reasoningEffort === input.effort)) ||
    !model.serviceTiers.some((t) => t.id === input.serviceTier)
  )
    throw new Error(
      "These exact options are not configured in this coordinator profile. Raw discovery is only suggestions; refresh the configured custom models. No login or model change is implied.",
    );
  return model;
}
export function selectionEvidence(
  catalog: CoordinatorCatalog,
  input: { modelId: string; effort?: string; serviceTier: string },
) {
  const model = validateOptions(catalog, input);
  return {
    profileId: catalog.profileId,
    accountFingerprint: catalog.accountFingerprint,
    modelId: model.id,
    effort: input.effort,
    serviceTier: input.serviceTier,
    provenance: model.provenance,
  };
}
