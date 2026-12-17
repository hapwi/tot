import { drawMarble, type MarbleMotion } from "../../../native-viewers/src/lib/astral-marble";
import type { CompanionMood } from "../../../native-viewers/src/lib/companion-mood";

// Match the full-size native posters from astral-marble's 80px first frame.
const phase: { current: MarbleMotion | null } = {
  current: { spin: 0, swirl: 0, rise: 0, shell: 0, clock: 0, mood: "idle", fronts: [] },
};
const canvas = document.querySelector("canvas")!;
let stop: (() => void) | undefined;

export function update(mood: CompanionMood, moving: boolean) {
  stop?.();
  // SwiftUI owns visibility and animation preferences. WebKit's document can be
  // reported hidden while the toolbar still needs its initial frame.
  stop = drawMarble(canvas, mood, moving, phase, 80);
}

update("idle", false);
