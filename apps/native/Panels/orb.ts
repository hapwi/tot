import { drawMarble, type MarbleMotion } from "../../../web/src/lib/astral-marble";
import type { CompanionMood } from "../../../web/src/lib/companion-mood";

const phase: { current: MarbleMotion | null } = { current: null };
let mood: CompanionMood = "idle",
  moving = false,
  visible = true;
let stop: (() => void) | undefined;
const canvas = document.querySelector("canvas")!;
function render() {
  stop?.();
  stop = undefined;
  if (visible && !document.hidden) stop = drawMarble(canvas, mood, moving, phase, 80);
}
export function update(next: CompanionMood, animate: boolean) {
  mood = next;
  moving = animate;
  render();
  return stop !== undefined;
}
document.addEventListener("visibilitychange", render);
new IntersectionObserver(([entry]) => {
  visible = !!entry?.isIntersecting;
  render();
}).observe(canvas);
