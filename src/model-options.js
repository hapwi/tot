// Keep the app's choices in the live T3 catalog's vocabulary.
export function modelOptions(model, requested = {}) {
  if (!requested || typeof requested !== 'object' || Array.isArray(requested)) throw new Error('Model options must be an object.');
  const descriptors = model?.options ?? [];
  for (const id of Object.keys(requested)) if (!descriptors.some(option => option.id === id)) throw new Error(`T3 does not advertise model option ${id}.`);
  const result = {};
  for (const option of descriptors) {
    const explicit = Object.hasOwn(requested, option.id);
    const high = option.type === 'select' && /reason|effort/i.test(option.label + option.id) ? option.options.find(choice => choice.id === 'high' || /^high$/i.test(choice.label))?.id : undefined;
    const standard = option.type === 'select' && /service.?tier|speed/i.test(option.label + option.id) ? option.options.find(choice => /^standard$/i.test(choice.label))?.id : undefined;
    const fastOff = option.type === 'boolean' && /fast/i.test(option.label + option.id) ? false : undefined;
    const value = explicit ? requested[option.id] : high ?? standard ?? fastOff ?? option.currentValue ?? (option.type === 'select' ? option.options.find(choice => choice.isDefault)?.id : undefined);
    if (value === undefined) continue; // No published default is an unknown, not false.
    if (option.type === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string' || !option.options.some(choice => choice.id === value)) {
      throw new Error(`Choose an advertised value for ${option.label}.`);
    }
    result[option.id] = value;
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

export const optionSelections = options => Object.entries(options).map(([id, value]) => ({ id, value }));
