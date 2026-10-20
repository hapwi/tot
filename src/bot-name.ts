import type { Store } from "./store.ts";

export function validBotName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    value.length >= 1 &&
    value.length <= 32 &&
    !Array.from(value).some((char) => {
      const code = char.codePointAt(0)!;
      return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
    })
  );
}
export function botName(store: Pick<Store, "get">) {
  const name = store.get("preferences")?.nickname;
  return validBotName(name) ? name : "Tot";
}
