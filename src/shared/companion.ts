// One source of truth for the companion's saved choices. The server validates against it, the web
// app renders from it, and test/companion-contract.test.ts keeps the classic first-paint script and
// stylesheet from drifting. Saved IDs are stable; artwork filenames and labels may change.

export const appearances = ["pebble", "bloom", "drop"] as const;
export type Appearance = (typeof appearances)[number];
export const defaultAppearance: Appearance = "pebble";

/** Face-free body renders in public/assets, keyed by saved appearance. Pebble is also the app logo. */
export const companionBodies: Record<Appearance, string> = {
  pebble: "tot-pebble-body-v2",
  bloom: "tot-loop-body-v2",
  drop: "tot-drop-body-v1",
};

/**
 * Every colour recolours the same blue render with a CSS filter, so the artwork keeps its gloss and
 * shading. `accent` drives the UI accent; `filter` is also applied by canvas consumers.
 */
export const companionPalette = {
  blue: { label: "Cobalt", accent: "#315fdc", filter: "none" },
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
