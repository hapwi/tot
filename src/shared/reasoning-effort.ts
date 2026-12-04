type EffortChoice = { id: string; label?: string | null; isDefault?: boolean | null };
type AdvertisedOption = {
  id: string;
  label?: string | null;
  type?: string;
  currentValue?: string | boolean | null;
  options?: EffortChoice[] | null;
};
type AdvertisedModel = { options?: AdvertisedOption[] | null } | null | undefined;
type OptionList = unknown;

const effortId = (id: string, label?: string | null) =>
  /thought[_ -]?level|thinking[_ -]?level|reason|effort/i.test(`${id} ${label ?? ""}`);

/** The model's advertised reasoning-effort select, when it has one. */
export const effortOption = (model: AdvertisedModel) =>
  model?.options?.find(
    (option): option is AdvertisedOption & { options: EffortChoice[] } =>
      option.type === "select" &&
      Array.isArray(option.options) &&
      effortId(option.id, option.label),
  ) ?? null;

const entries = (options: OptionList): [string, unknown][] =>
  Array.isArray(options)
    ? options.flatMap((entry: unknown) =>
        entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
          ? [[(entry as { id: string }).id, (entry as { value?: unknown }).value]]
          : [],
      )
    : options && typeof options === "object"
      ? Object.entries(options)
      : [];

/** The reasoning effort recorded in a model selection's options, or null when none was recorded. */
export function recordedEffort(options: OptionList, model?: AdvertisedModel): string | null {
  const advertised = effortOption(model);
  const found = entries(options).find(([id]) => (advertised ? id === advertised.id : effortId(id)));
  return typeof found?.[1] === "string" && found[1] ? found[1] : null;
}

/**
 * What a worker's reasoning is known to be. Absent when the model has no effort setting and none
 * was recorded; `effort: null` means the model supports effort but the launch never recorded one.
 */
export function workerReasoning(options: OptionList, model?: AdvertisedModel) {
  const effort = recordedEffort(options, model);
  const advertised = effortOption(model);
  if (effort)
    return {
      effort,
      label: advertised?.options.find((choice) => choice.id === effort)?.label ?? effort,
    };
  return advertised ? { effort: null, label: "Effort unknown" } : undefined;
}
export type WorkerReasoning = NonNullable<ReturnType<typeof workerReasoning>>;

/** An omitted option leaves effort to the provider. The catalog alone cannot confirm what it ran. */
export function selectedEffortLabel(options: OptionList, model: AdvertisedModel) {
  const reasoning = workerReasoning(options, model);
  if (reasoning?.effort) return reasoning.label;
  if (effortOption(model)?.options.length) return "Not recorded";
}

export function withEffortChoice(options: OptionList, id: string, value: string) {
  return [
    ...entries(options).flatMap(([key, current]) =>
      key !== id && (typeof current === "boolean" || typeof current === "string")
        ? [{ id: key, value: current }]
        : [],
    ),
    { id, value },
  ];
}

/**
 * A launch's options with an effort that is known before it runs: an explicit effort stays as
 * chosen; otherwise use the saved choice, High, or the provider default, in that order when
 * supported. Models without an advertised effort setting are unchanged.
 */
export function withResolvedEffort(
  options: OptionList,
  model: AdvertisedModel,
  saved?: OptionList,
): { id: string; value: string | boolean }[] {
  const list = entries(options) as [string, string | boolean][];
  const advertised = effortOption(model);
  const result = list.map(([id, value]) => ({ id, value }));
  if (!advertised || list.some(([id]) => id === advertised.id)) return result;
  const supported = (value: unknown): value is string =>
    typeof value === "string" && advertised.options.some((choice) => choice.id === value);
  const savedEffort = entries(saved).find(([id]) => id === advertised.id)?.[1];
  const value = supported(savedEffort)
    ? savedEffort
    : (advertised.options.find(
        (choice) => choice.id === "high" || /^high$/i.test(choice.label ?? ""),
      )?.id ??
      (supported(advertised.currentValue)
        ? advertised.currentValue
        : advertised.options.find((choice) => choice.isDefault)?.id));
  return value ? [...result, { id: advertised.id, value }] : result;
}
