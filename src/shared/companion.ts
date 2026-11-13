// One source of truth for the companion's saved choices. The server validates against it, the web
// app renders from it, and test/companion-contract.test.ts keeps the classic first-paint script and
// stylesheet from drifting. Saved IDs are stable; artwork filenames and labels may change.

export const appearances = [
  "seed",
  "cushion",
  "sprout",
  "comet",
  "fold",
  "bean",
  "pebble",
  "bloom",
  "drop",
] as const;
export type Appearance = (typeof appearances)[number];
export const defaultAppearance: Appearance = "pebble";

/** Face-free body renders in public/assets, keyed by saved appearance. Pebble is also the app logo. */
export const companionBodies: Record<Appearance, string> = {
  pebble: "tot-pebble-body-v2.webp",
  bloom: "tot-loop-body-v2.webp",
  drop: "tot-drop-body-v2.webp",
  seed: "tot-seed-body-v3.png",
  cushion: "tot-cushion-body-v3.png",
  sprout: "tot-sprout-body-v3.png",
  comet: "tot-comet-body-v3.png",
  fold: "tot-fold-body-v3.png",
  bean: "tot-bean-body-v3.png",
};

/**
 * Every colour recolours the same blue render with a CSS filter, so the artwork keeps its gloss and
 * shading. `accent` drives the UI accent; `filter` is also applied by canvas consumers.
 */
export const companionPalette = {
  blue: { label: "Cobalt", accent: "#1b4ed8", filter: "none" },
  sky: {
    label: "Sky",
    accent: "#1f7ad9",
    filter: "hue-rotate(-18deg) saturate(.85) brightness(1.15)",
  },
  teal: {
    label: "Teal",
    accent: "#127f80",
    filter: "hue-rotate(-52deg) saturate(.78) brightness(1.04)",
  },
  green: {
    label: "Green",
    accent: "#27836e",
    filter: "hue-rotate(270deg) saturate(.6)",
  },
  violet: {
    label: "Violet",
    accent: "#8057c9",
    filter: "hue-rotate(33deg) saturate(.78)",
  },
  plum: {
    label: "Plum",
    accent: "#a145a6",
    filter: "hue-rotate(68deg) saturate(.7)",
  },
  rose: {
    label: "Rose",
    accent: "#c24e7b",
    filter: "hue-rotate(100deg) saturate(.68)",
  },
  coral: {
    label: "Coral",
    accent: "#c94636",
    filter: "hue-rotate(132deg) saturate(.78) brightness(1.08)",
  },
  orange: {
    label: "Orange",
    accent: "#c4501a",
    filter: "hue-rotate(152deg) saturate(.86) brightness(1.12)",
  },
  amber: {
    label: "Amber",
    accent: "#a76b0a",
    filter: "hue-rotate(172deg) saturate(.92) brightness(1.22)",
  },
  silver: {
    label: "Silver",
    accent: "#6b7280",
    filter: "saturate(.05) brightness(1.4)",
  },
  graphite: {
    label: "Graphite",
    accent: "#4b5260",
    filter: "saturate(.08) brightness(.82)",
  },
} as const;
export type CompanionColor = keyof typeof companionPalette;
export const companionColors = Object.keys(companionPalette) as CompanionColor[];
export const defaultColor: CompanionColor = "blue";

/** Appearance IDs saved by earlier versions that now resolve to a current one. */
const retiredAppearances: Record<string, Appearance> = { orbit: "pebble" };

export function parseAppearance(value: unknown): Appearance | undefined {
  if (typeof value !== "string") return undefined;
  if ((appearances as readonly string[]).includes(value)) return value as Appearance;
  return Object.hasOwn(retiredAppearances, value) ? retiredAppearances[value] : undefined;
}

export function parseColor(value: unknown): CompanionColor | undefined {
  return typeof value === "string" && Object.hasOwn(companionPalette, value)
    ? (value as CompanionColor)
    : undefined;
}

export const normalizeAppearance = (value: unknown): Appearance =>
  parseAppearance(value) ?? defaultAppearance;
export const normalizeColor = (value: unknown): CompanionColor => parseColor(value) ?? defaultColor;

/** The appearance and colour IDs a host accepts for saving. A host advertises its own list. */
export type CompanionChoices = { appearances: Appearance[]; colors: CompanionColor[] };

/** What this build accepts, and so what its host advertises in the state projection. */
export const companionChoices: CompanionChoices = {
  appearances: [...appearances],
  colors: [...companionColors],
};

/** What a host that predates advertising (0.5.0-alpha.4 and earlier) accepts. */
export const legacyCompanionChoices: CompanionChoices = {
  appearances: ["pebble", "bloom"],
  colors: ["blue", "violet", "green", "rose"],
};

/**
 * Reads a host's advertised choices. A missing or malformed list means an older host, so that list
 * falls back to what the oldest supported host accepts; unknown IDs are ignored.
 */
export function resolveCompanionChoices(advertised: unknown): CompanionChoices {
  const read = (key: "appearances" | "colors", known: readonly string[], fallback: string[]) => {
    const list = (advertised as Record<string, unknown> | null | undefined)?.[key];
    const advertisedIds = new Set(Array.isArray(list) ? list : []);
    const accepted = known.filter((id) => advertisedIds.has(id));
    return accepted.length ? accepted : fallback;
  };
  return {
    appearances: read(
      "appearances",
      appearances,
      legacyCompanionChoices.appearances,
    ) as Appearance[],
    colors: read("colors", companionColors, legacyCompanionChoices.colors) as CompanionColor[],
  };
}

/**
 * The companion choice a preferences save stores. A value the request omits keeps the saved one (or
 * the default when that is a retired ID); a value the request sends must be a current choice.
 * Returns undefined for an invalid request.
 */
export function resolveCompanionSave(
  stored: { appearance?: unknown; color?: unknown } | null | undefined,
  input: { appearance?: unknown; color?: unknown },
): { appearance: Appearance; color: CompanionColor } | undefined {
  const appearance =
    input.appearance === undefined
      ? (parseAppearance(stored?.appearance) ?? defaultAppearance)
      : parseAppearance(input.appearance);
  const color =
    input.color === undefined
      ? (parseColor(stored?.color) ?? defaultColor)
      : parseColor(input.color);
  return appearance && color ? { appearance, color } : undefined;
}
