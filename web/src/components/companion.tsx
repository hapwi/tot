import { useState, type CSSProperties } from "react";

import { cn } from "@/lib/utils";
import type { Appearance, CompanionColor } from "@/lib/api";
import { companionArt } from "@/lib/companion";
import { usePreferences } from "@/components/preferences";

type CompanionProps = {
  className?: string;
  /** Overrides for previews (e.g. appearance choices in settings). */
  appearance?: Appearance;
  color?: CompanionColor;
  motion?: boolean;
  /** "working" gathers Tot into drifting dots; pass it only while real T3 work is active. */
  mood?: "idle" | "working";
  shadow?: boolean;
  label?: string;
};

export function Companion({
  className,
  appearance,
  color,
  motion,
  mood = "idle",
  shadow = false,
  label,
}: CompanionProps) {
  const { prefs, animate, reducedMotion } = usePreferences();
  const art = companionArt[appearance ?? prefs.appearance] ?? companionArt.orbit;
  const moving = !reducedMotion && (motion ?? animate);
  // A random start point keeps several companions on screen from hopping in unison.
  const [phase] = useState(() => `${-(Math.random() * 23).toFixed(2)}s`);
  return (
    <span
      className={cn("tot-companion size-10", className)}
      data-color={color ?? prefs.color}
      data-motion={moving ? "on" : "off"}
      data-mood={mood}
      style={{ "--tot-phase": phase } as CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {shadow && <span className="tot-companion-shadow" />}
      <span className="tot-companion-pose size-full">
        <span className="tot-companion-body block size-full">
          <img src={art.src} alt="" draggable={false} decoding="async" />
        </span>
      </span>
      {moving && (
        <span className="tot-companion-dots">
          <span className="tot-companion-dot" />
          <span className="tot-companion-dot" />
          <span className="tot-companion-dot" />
        </span>
      )}
    </span>
  );
}
