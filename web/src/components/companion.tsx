import { useEffect, useRef } from "react";
import { usePreferences } from "@/components/preferences";
import { drawMarble, type MarbleMotion } from "@/lib/astral-marble";
import type { CompanionMood } from "@/lib/companion-mood";
import { cn } from "@/lib/utils";

export function Companion({
  className,
  mood = "idle",
  motion,
  label,
}: {
  className?: string;
  mood?: CompanionMood;
  motion?: boolean;
  label?: string;
}) {
  const { animate } = usePreferences();
  const canvas = useRef<HTMLCanvasElement>(null);
  const phase = useRef<MarbleMotion | null>(null);
  useEffect(() => {
    if (canvas.current) return drawMarble(canvas.current, mood, animate && motion !== false, phase);
  }, [animate, mood, motion]);
  const size = cn("size-10 shrink-0", className);
  // A long transcript can reuse one cached image for every inactive turn.
  if (mood === "idle")
    return (
      <img className={size} src="/assets/tot-marble.png" alt={label ?? ""} draggable={false} />
    );
  return (
    <canvas
      ref={canvas}
      className={size}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
