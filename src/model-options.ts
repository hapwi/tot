import type { Model, ModelOptionValues } from "../web/src/lib/api.ts";
import type { DiscoveryRecord } from "./shared/settings.ts";
import { isRecord } from "./shared/json.ts";

type AvailableModel = Model & { available?: boolean };
type ModelCatalog = Omit<DiscoveryRecord, "providers"> & {
  providers: (Omit<DiscoveryRecord["providers"][number], "models"> & {
    enabled?: boolean;
    models: AvailableModel[];
  })[];
};

export function modelOptions(
  model: Pick<Model, "options"> | null | undefined,
  requested: unknown = {},
): ModelOptionValues {
  if (!isRecord(requested)) throw new Error("Model options must be an object.");
  const descriptors = model?.options ?? [];
  for (const id of Object.keys(requested))
    if (!descriptors.some((option) => option.id === id))
      throw new Error(`T3 does not advertise model option ${id}.`);
  const result: ModelOptionValues = {};
  for (const option of descriptors) {
    const explicit = Object.hasOwn(requested, option.id);
    const high =
      option.type === "select" && /reason|effort/i.test(option.label + option.id)
        ? option.options.find((choice) => choice.id === "high" || /^high$/i.test(choice.label))?.id
        : undefined;
    const standard =
      option.type === "select" && /service.?tier|speed/i.test(option.label + option.id)
        ? option.options.find((choice) => /^standard$/i.test(choice.label))?.id
        : undefined;
    const fastOff =
      option.type === "boolean" && /fast/i.test(option.label + option.id) ? false : undefined;
    const value = explicit
      ? requested[option.id]
      : (high ??
        standard ??
        fastOff ??
        option.currentValue ??
        (option.type === "select"
          ? option.options.find((choice) => choice.isDefault)?.id
          : undefined));
    if (value === undefined) continue;
    if (option.type === "boolean") {
      if (typeof value !== "boolean")
        throw new Error(`Choose an advertised value for ${option.label}.`);
    } else if (typeof value !== "string" || !option.options.some((choice) => choice.id === value)) {
      throw new Error(`Choose an advertised value for ${option.label}.`);
    }
    result[option.id] = value;
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

export const optionSelections = (options: ModelOptionValues) =>
  Object.entries(options).map(([id, value]) => ({ id, value }));

/** Normalize public route aliases to the current T3 wire schema. */
export function normalizeModelSelection(
  selection: unknown,
  catalog: ModelCatalog | null | undefined,
) {
  if (!isRecord(selection)) throw new Error("modelSelection must be an object.");
  const names = ["instanceId", "providerInstanceId", "provider"]
    .map((key) => selection[key])
    .filter((value) => value !== undefined);
  const models = ["model", "modelId"]
    .map((key) => selection[key])
    .filter((value) => value !== undefined);
  const exactName = (value: unknown): value is string =>
    typeof value === "string" && Boolean(value.trim()) && value === value.trim();
  if (
    !names.length ||
    !models.length ||
    !names.every(exactName) ||
    !models.every(exactName) ||
    new Set(names).size !== 1 ||
    new Set(models).size !== 1
  )
    throw new Error(
      "Provide one unambiguous provider instance and model ID from orchestrator_capabilities.",
    );
  const allowed = new Set([
    "instanceId",
    "providerInstanceId",
    "provider",
    "model",
    "modelId",
    "options",
  ]);
  if (Object.keys(selection).some((key) => !allowed.has(key)))
    throw new Error("modelSelection contains an unsupported field.");
  const provider = catalog?.providers.find((item) => item.providerInstanceId === names[0]);
  const model = provider?.models.find((item) => item.id === models[0]);
  if (!provider || !model || provider.enabled === false || model.available === false)
    throw new Error("The requested provider/model is not currently advertised as available.");
  let options = selection.options ?? {};
  if (Array.isArray(options)) {
    const entries = options.map((entry: unknown) => {
      if (
        !isRecord(entry) ||
        typeof entry.id !== "string" ||
        !Object.hasOwn(entry, "value") ||
        Object.keys(entry).some((key) => !["id", "value"].includes(key))
      )
        throw new Error("Model options require unique {id,value} selections.");
      return [entry.id, entry.value] as const;
    });
    if (new Set(entries.map(([id]) => id)).size !== entries.length)
      throw new Error("Model options require unique {id,value} selections.");
    options = Object.fromEntries(entries);
  }
  return {
    instanceId: names[0],
    model: models[0],
    options: optionSelections(modelOptions(model, options)),
  };
}
