import { drawMarble, type MarbleMotion } from "../../../web/src/lib/astral-marble";
import type { CompanionMood } from "../../../web/src/lib/companion-mood";

const phase: { current: MarbleMotion | null } = { current: null };
const canvas = document.querySelector("canvas")!;
let stop: (() => void) | undefined;

export function update(mood: CompanionMood, moving: boolean) {
  stop?.();
  // SwiftUI owns visibility and animation preferences. WebKit's document can be
  // reported hidden while the toolbar still needs its initial frame.
  stop = drawMarble(canvas, mood, moving, phase, 80);
}

update("idle", false);
