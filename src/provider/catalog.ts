// Focused MIT T3 adaptation. Provenance: vendor/t3-runtime/SOURCE.json.
const text = (value: string)         => typeof value === 'string' && Boolean(value.trim());
const option = (value) => value && text(value.id) && text(value.label) && (value.description === undefined || text(value.description)) && (value.isDefault === undefined || typeof value.isDefault === 'boolean');
function capabilities(value: { optionDescriptors: undefined; }                                   ) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const descriptors = value.optionDescriptors === undefined ? [] : value.optionDescriptors;
  if (!Array.isArray(descriptors) || !descriptors.every(d => d && text(d.id) && text(d.label)
    && (d.description === undefined || text(d.description))
    && (d.type === 'boolean' ? d.currentValue === undefined || typeof d.currentValue === 'boolean'
      : d.type === 'select' && Array.isArray(d.options) && d.options.every(option)
        && (d.currentValue === undefined || text(d.currentValue))
        && (d.promptInjectedValues === undefined || Array.isArray(d.promptInjectedValues) && d.promptInjectedValues.every(text))))) return null;
  return { optionDescriptors: descriptors.map(d => ({ id: d.id.trim(), label: d.label.trim(), type: d.type,
    ...(d.description ? { description: d.description.trim() } : {}),
    ...(d.currentValue === undefined ? {} : { currentValue: typeof d.currentValue === 'string' ? d.currentValue.trim() : d.currentValue }),
    ...(d.type === 'select' ? { options: d.options.map((o: { id: string; label: string; description: string; isDefault: undefined; })                                                                            => ({ id: o.id.trim(), label: o.label.trim(), ...(o.description ? { description: o.description.trim() } : {}), ...(o.isDefault === undefined ? {} : { isDefault: o.isDefault }) })), ...(d.promptInjectedValues ? { promptInjectedValues: d.promptInjectedValues.map((s: string)         => s.trim()) } : {}) } : {}) })) };
}
function rawCapabilities(model) {
  const family = model.model.startsWith('openai.gpt-') ? model.model.slice(7) : model.model;
  const defaultEffort = family === 'gpt-6-astra' ? 'medium' : model.defaultReasoningEffort;
  const efforts = model.supportedReasoningEfforts.map(({ reasoningEffort: id }) => ({ id, label: ({ none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max', ultra: 'Ultra' })[id] ?? id, ...(id === defaultEffort ? { isDefault: true } : {}) }));
  const tiers = model.serviceTiers?.length ? model.serviceTiers : (model.additionalSpeedTiers ?? []).map((id: string)         => ({ id, name: id === 'fast' ? 'Fast' : id, description: '' }));
  const defaultTier = tiers.some((t) => t.id === model.defaultServiceTier) ? model.defaultServiceTier : 'default';
  return { optionDescriptors: [
    ...(efforts.length ? [{ id: 'reasoningEffort', label: 'Reasoning', type: 'select', options: efforts, ...(efforts.find((e) => e.isDefault) ? { currentValue: defaultEffort } : {}) }] : []),
    ...(tiers.length ? [{ id: 'serviceTier', label: 'Service Tier', type: 'select', options: [{ id: 'default', label: 'Standard', ...(defaultTier === 'default' ? { isDefault: true } : {}) }, ...tiers.map((t) => ({ id: t.id, label: t.name, ...((t.id === 'ultrafast' ? 'Even faster, more expensive' : t.description) ? { description: t.id === 'ultrafast' ? 'Even faster, more expensive' : t.description } : {}), ...(t.id === defaultTier ? { isDefault: true } : {}) }))], currentValue: defaultTier }] : []),
  ] };
}
// T3 trims custom provider-owned IDs and never expands aliases.
export function configuredEntries(settings) {
  const seen = new Set();
  return (Array.isArray(settings) ? settings : []).flatMap(raw => {
    const entry = typeof raw === 'string' ? { slug: raw } : raw;
    const slug = typeof entry?.slug === 'string' ? entry.slug.trim() : '';
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [{ slug, name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : slug, capabilities: capabilities(entry.capabilities) }];
  });
}
export function coordinatorModels(raw, customSettings, source) {
  const custom = configuredEntries(customSettings);
  const names = new Map(custom.filter(e => e.name !== e.slug).map(e => [e.slug, e.name]));
  const models = raw.map((model) => ({ id: model.model, model: model.model, discoveryId: model.id,
    label: names.get(model.model) ?? model.displayName.replace(/^gpt/i, 'GPT').replace(/-([a-z])/g, (_, c: string        ) => '-' + c.toUpperCase()),
    hidden: model.hidden, isCustom: false, capabilities: rawCapabilities(model), inputModalities: model.inputModalities,
    provenance: { inventory: 'native-model-list', name: names.has(model.model) ? source : 'native-model-list', capabilities: 'native-model-list' } }));
  // Preserve the provider's order: T3 borrows the first built-in's capabilities.
  const fallback = models.find((m) => m.capabilities);
  const seen = new Set(models.map((m) => m.id));
  for (const entry of custom) {
    if (seen.has(entry.slug)) continue;
    seen.add(entry.slug);
    models.push({ id: entry.slug, model: entry.slug, label: entry.name, isCustom: true,
      capabilities: entry.capabilities ?? fallback?.capabilities ?? null,
      provenance: { inventory: source, name: source, capabilities: entry.capabilities ? 'explicit-custom-settings' : fallback ? 'first-built-in-fallback' : 'unknown', fallbackModel: entry.capabilities ? null : fallback?.id ?? null },
      inputModalities: [] });
  }
  return models.map((model: { capabilities: { optionDescriptors: never[]; }; })                                                     => {
    const descriptors = model.capabilities?.optionDescriptors ?? [];
    const tiers = descriptors.find((d: { id: string; type: string; })                                => d.id === 'serviceTier' && d.type === 'select')?.options ?? [];
    return { ...model,
      supportedReasoningEfforts: (descriptors.find((d: { id: string; type: string; })                                => d.id === 'reasoningEffort' && d.type === 'select')?.options ?? []).map((o) => ({ reasoningEffort: o.id })),
      // Standard is a protocol value, independent of additional paid tiers.
      serviceTiers: [{ id: 'default', name: 'Standard' }, ...tiers.filter((t: { id: string; })                  => t.id !== 'default').map((t) => ({ id: t.id, name: t.label }))] };
  });
}
export function selectionOptions(selection) {
  const values = (Array.isArray(selection?.options) ? selection.options : Object.entries(selection?.options ?? {}).map(([id, value]) => ({ id, value })))
    .flatMap(({ id, value }) => typeof id === 'string' && id.trim() && (typeof value === 'boolean' || typeof value === 'string' && value.trim()) ? [{ id: id.trim(), value: typeof value === 'string' ? value.trim() : value }] : []);
  const value = (id: string)         => values.find((o) => o.id === id)?.value;
  const string = (id: string)         => typeof value(id) === 'string' ? value(id) : undefined;
  return { effort: string('reasoningEffort'), serviceTier: string('serviceTier') ?? (value('fastMode') === true ? 'fast' : undefined) };
}
export function validateOptions(catalog, input) {
  const model = catalog.models.find((m) => m.id === input.modelId);
  if (!model || (input.effort !== undefined && !model.supportedReasoningEfforts.some((e) => e.reasoningEffort === input.effort)) || !model.serviceTiers.some((t) => t.id === input.serviceTier)) throw new Error('These exact options are not configured in this coordinator profile. Raw discovery is only suggestions; refresh the configured custom models. No login or model change is implied.');
  return model;
}
export function selectionEvidence(catalog, input) {
  const model = validateOptions(catalog, input);
  return { profileId: catalog.profileId, accountFingerprint: catalog.accountFingerprint, modelId: model.id, effort: input.effort, serviceTier: input.serviceTier, provenance: model.provenance };
}
