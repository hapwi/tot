import type { Appearance, CompanionColor } from "@/lib/api";

// Saved appearance IDs are stable; artwork filenames may change.

export const companionArt: Record<Appearance, { label: string; src: string }> = {
  orbit: { label: "Knot", src: "/assets/tot-knot-face.webp" },
  pebble: { label: "Pebble", src: "/assets/tot-pebble-face.webp" },
  bloom: { label: "Loop", src: "/assets/tot-loop-face.webp" },
};

export const companionColors: Record<
  CompanionColor,
  { label: string; hex: string; filter: string }
> = {
  blue: { label: "Cobalt", hex: "#315fdc", filter: "none" },
  violet: { label: "Violet", hex: "#8057c9", filter: "hue-rotate(33deg) saturate(.78)" },
  green: { label: "Green", hex: "#27836e", filter: "hue-rotate(270deg) saturate(.6)" },
  rose: { label: "Rose", hex: "#c24e7b", filter: "hue-rotate(100deg) saturate(.68)" },
};

export const appearances = Object.keys(companionArt) as Appearance[];
export const colors = Object.keys(companionColors) as CompanionColor[];
