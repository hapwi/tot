import { useEffect, useRef } from "react";
import { useReducedMotion } from "@/hooks/use-media-query";
import { drawMarble, type MarbleMotion } from "@/lib/astral-marble";
import type { CompanionMood } from "@/lib/companion-mood";

const labels = {
  idle: "Idle",
  working: "Working",
  waiting: "Waiting for you",
  settled: "Finished",
};

export function HeaderMotion({ mood, animate }: { mood: CompanionMood; animate: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const motion = useRef<MarbleMotion | null>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (canvas.current) return drawMarble(canvas.current, mood, animate && !reduced, motion);
  }, [animate, mood, reduced]);
  return (
    <span className="tot-astral" data-header-motion={mood} data-motion={animate ? "on" : "off"}>
      <button
        type="button"
        className="tot-astral-trigger"
        aria-label={labels[mood]}
        onClick={(event) => event.currentTarget.focus()}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
      >
        <canvas ref={canvas} className="tot-astral-body" aria-hidden="true" />
      </button>
      <span aria-hidden="true" className="tot-astral-label">
        {labels[mood]}
      </span>
    </span>
  );
}
