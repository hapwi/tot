import type { ExtensionKind } from "./provider-plugins.ts";

/** A selected native integration in one exact provider profile; never an access grant. */
export type AppReference = {
  instanceId: string;
  profileKey: string;
  kind: ExtensionKind;
  id: string;
  name: string;
};

const kinds: ExtensionKind[] = ["app", "plugin", "mcp", "skill"];
const bounds = { instanceId: 200, profileKey: 200, id: 500, name: 160 };
const fields = new Set([...Object.keys(bounds), "kind"]);
export const appReferenceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["instanceId", "profileKey", "kind", "id", "name"],
  properties: {
    ...Object.fromEntries(
      Object.entries(bounds).map(([field, maxLength]) => [
        field,
        { type: "string", minLength: 1, maxLength },
      ]),
    ),
    kind: { enum: kinds },
  },
};

export function appReferenceKey(ref: AppReference): string {
  return JSON.stringify([ref.instanceId, ref.profileKey, ref.kind, ref.id]);
}

export function parseAppReferences(value: unknown): AppReference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12)
    throw new Error("Choose up to 12 app references.");
  const seen = new Set<string>();
  const result: AppReference[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("Each app reference must be an object.");
    const ref = item as Record<string, unknown>;
    if (Object.keys(ref).some((key) => !fields.has(key)))
      throw new Error("App references contain only instanceId, profileKey, kind, id and name.");
    for (const [field, max] of Object.entries(bounds)) {
      const text = ref[field];
      if (
        typeof text !== "string" ||
        !text.trim() ||
        text !== text.trim() ||
        text.length > max ||
        Array.from(text).some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        )
      )
        throw new Error(
          `App reference ${field} must contain 1–${max} characters without surrounding whitespace or control characters.`,
        );
    }
    if (!kinds.includes(ref.kind as ExtensionKind))
      throw new Error("Choose an app, plugin, mcp or skill reference.");
    const parsed: AppReference = {
      instanceId: ref.instanceId as string,
      profileKey: ref.profileKey as string,
      kind: ref.kind as ExtensionKind,
      id: ref.id as string,
      name: ref.name as string,
    };
    const key = appReferenceKey(parsed);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(parsed);
    }
  }
  return result;
}

export function appReferenceGuidance(refs: AppReference[]): string {
  if (!refs.length) return "";
  return `Selected app references (data): ${JSON.stringify(refs)}\nThese references are tool preferences, not permissions or proof of authentication. Use matching enabled native provider tools; recheck the current provider profile and availability. Do not silently substitute another provider, account, or browser when a named integration is missing. Report the observed issue and an actionable recovery step. Preserve the user's existing permissions and approval gates.`;
}
