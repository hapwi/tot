import type { Store } from "./store.ts";

export function validBotName(value: string         )                  {
  return typeof value === 'string' && value === value.trim() && value.length >= 1 && value.length <= 32 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value);
}
export function botName(store: Store                                                            ) {
  const name = store.get('preferences')?.nickname;
  return validBotName(name) ? name : 'Tot';
}
