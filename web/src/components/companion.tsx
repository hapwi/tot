import { useState, type CSSProperties } from "react";

import { cn } from "@/lib/utils";
import type { Appearance, CompanionColor } from "@/lib/api";
import { companionArt, companionColors } from "@/lib/companion";
import { defaultAppearance, defaultColor } from "../../../src/shared/companion.ts";
import { usePreferences } from "@/components/preferences";

type CompanionProps = {
  className?: string;
  /** Overrides for previews (e.g. appearance choices in settings). */
  appearance?: Appearance;
  color?: CompanionColor;
  motion?: boolean;
  /** "working" makes Tot lean in and look at its work; pass it only while real T3 work is active. */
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
  const art = companionArt[appearance ?? prefs.appearance] ?? companionArt[defaultAppearance];
  const palette = companionColors[color ?? prefs.color] ?? companionColors[defaultColor];
  const { face } = art;
  const moving = !reducedMotion && (motion ?? animate);
  // A random start point keeps several companions on screen from blinking in unison.
  const [phase] = useState(() => `${-(Math.random() * 23).toFixed(2)}s`);
  return (
    <span
      className={cn("tot-companion size-10", className)}
      data-motion={moving ? "on" : "off"}
      data-mood={mood}
      style={{ "--tot-phase": phase } as CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {shadow && <span className="tot-companion-shadow" />}
      <span className="tot-companion-pose block size-full">
        <span className="tot-companion-body block size-full">
          <img
            src={art.src}
            alt=""
            draggable={false}
            decoding="async"
            style={{ filter: palette.filter }}
          />
          <span
            className="tot-face"
            style={
              {
                "--fx": face.x,
                "--eye": face.eye,
                "--mouth": face.mouth,
                "--gap": face.gap,
                "--ew": face.w,
                "--eh": face.h,
                "--mw": face.mouthW,
              } as CSSProperties
            }
          >
            <span className="tot-eyes">
              <span className="tot-eye" />
              <span className="tot-eye" />
            </span>
            <svg
              className="tot-mouth"
              viewBox="0 0 20 8"
              fill="none"
              aria-hidden="true"
              style={{ width: "calc(var(--mw) * 1%)", height: "auto", aspectRatio: "20 / 8" }}
            >
              <path
                d="M2 2 Q10 7.6 18 2"
                stroke="#0b1340"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </svg>
          </span>
        </span>
      </span>
    </span>
  );
}
