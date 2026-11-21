import {
  drawMarble,
  type MarbleMotion,
  type MarbleRaster,
} from "../../../web/src/lib/astral-marble";
import type { CompanionMood } from "../../../web/src/lib/companion-mood";
import { createOrbRaster } from "./orb-raster";

const phase: { current: MarbleMotion | null } = { current: null };
const smallCanvas = document.querySelector("canvas")!;
let canvas = smallCanvas;
let raster: MarbleRaster | undefined;
let attemptedHighDefinition = false;
let mood: CompanionMood = "idle";
let moving = false;
let stop: (() => void) | undefined;

function draw() {
  stop?.();
  // SwiftUI owns visibility and animation preferences. WebKit's document can be
  // reported hidden while the toolbar still needs its initial frame.
  stop = drawMarble(canvas, mood, moving, phase, raster ? Infinity : 80, raster);
}

export function update(nextMood: CompanionMood, nextMoving: boolean, highDefinition = false) {
  mood = nextMood;
  moving = nextMoving;
  if (highDefinition && !attemptedHighDefinition) {
    attemptedHighDefinition = true;
    const next = document.createElement("canvas");
    raster = createOrbRaster(next);
    if (raster) {
      next.addEventListener(
        "webglcontextlost",
        () => {
          next.replaceWith(smallCanvas);
          canvas = smallCanvas;
          raster = undefined;
          draw();
        },
        { once: true },
      );
      canvas.replaceWith(next);
      canvas = next;
    }
  }
  draw();
}

draw();
