// Keep the app's choices in the live T3 catalog's vocabulary.
export function modelOptions(model, requested = {}) {
  if (!requested || typeof requested !== 'object' || Array.isArray(requested)) throw new Error('Model options must be an object.');
  const descriptors = model?.options ?? [];
  for (const id of Object.keys(requested)) if (!descriptors.some((option: { id: string; })                  => option.id === id)) throw new Error(`T3 does not advertise model option ${id}.`);
  const result = {};
  for (const option of descriptors) {
    const explicit = Object.hasOwn(requested, option.id);
    const high = option.type === 'select' && /reason|effort/i.test(option.label + option.id) ? option.options.find((choice: { id: string; label: string; })                                 => choice.id === 'high' || /^high$/i.test(choice.label))?.id : undefined;
    const standard = option.type === 'select' && /service.?tier|speed/i.test(option.label + option.id) ? option.options.find((choice: { label: string; })                     => /^standard$/i.test(choice.label))?.id : undefined;
    const fastOff = option.type === 'boolean' && /fast/i.test(option.label + option.id) ? false : undefined;
    const value = explicit ? requested[option.id] : high ?? standard ?? fastOff ?? option.currentValue ?? (option.type === 'select' ? option.options.find((choice) => choice.isDefault)?.id : undefined);
    if (value === undefined) continue; // No published default is an unknown, not false.
    if (option.type === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string' || !option.options.some((choice: { id: string; })                  => choice.id === value)) {
      throw new Error(`Choose an advertised value for ${option.label}.`);
    }
    result[option.id] = value;
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

export const optionSelections = (options: { [s: string]: unknown; }|ArrayLike<unknown>)                                               => Object.entries(options).map(([id, value]) => ({ id, value }));

/** Normalize the public route aliases to T3's wire schema, against its current catalog. */
export function normalizeModelSelection(selection, catalog) {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw new Error('modelSelection must be an object.');
  const names = ['instanceId', 'providerInstanceId', 'provider'].map(key => selection[key]).filter(value => value !== undefined);
  const models = ['model', 'modelId'].map(key => selection[key]).filter(value => value !== undefined);
  if (!names.length || !models.length || [...names, ...models].some(value => typeof value !== 'string' || !value.trim() || value !== value.trim())
    || new Set(names).size !== 1 || new Set(models).size !== 1) throw new Error('Provide one unambiguous provider instance and model ID from orchestrator_capabilities.');
  const allowed = new Set(['instanceId', 'providerInstanceId', 'provider', 'model', 'modelId', 'options']);
  if (Object.keys(selection).some(key => !allowed.has(key))) throw new Error('modelSelection contains an unsupported field.');
  const provider = catalog?.providers?.find((item) => item.providerInstanceId === names[0]);
  const model = provider?.models?.find((item) => item.id === models[0]);
  if (!provider || !model || provider.enabled === false || model.available === false) throw new Error('The requested provider/model is not currently advertised as available.');
  let options = selection.options ?? {};
  if (Array.isArray(options)) {
    if (options.some(option => !option || typeof option.id !== 'string' || !Object.hasOwn(option, 'value') || Object.keys(option).some(key => !['id', 'value'].includes(key)))
      || new Set(options.map(option => option.id)).size !== options.length) throw new Error('Model options require unique {id,value} selections.');
    options = Object.fromEntries(options.map(option => [option.id, option.value]));
  }
  return { instanceId: names[0], model: models[0], options: optionSelections(modelOptions(model, options)) };
}
