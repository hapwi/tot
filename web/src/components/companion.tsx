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
    const element = canvas.current;
    if (!element) return;
    let stop: (() => void) | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      stop?.();
      stop = entry?.isIntersecting
        ? drawMarble(element, mood, animate && motion !== false, phase)
        : undefined;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop?.();
    };
  }, [animate, mood, motion]);
  const size = cn("size-10 shrink-0", className);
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
