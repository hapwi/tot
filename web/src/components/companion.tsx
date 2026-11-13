import { useState, type CSSProperties } from "react";

import { cn } from "@/lib/utils";
import type { Appearance, CompanionColor } from "@/lib/api";
import { companionArt, companionColors, companionFaces, devLook } from "@/lib/companion";
import { defaultAppearance, defaultColor } from "../../../src/shared/companion.ts";
import { usePreferences } from "@/components/preferences";
import type { CompanionMood } from "@/lib/companion-mood";

type CompanionProps = {
  className?: string;
  /** Overrides for previews (e.g. appearance choices in settings). An explicit color skips the dev look. */
  appearance?: Appearance;
  color?: CompanionColor;
  motion?: boolean;
  /**
   * Real state only: "working" while Tot or its tasks are executing, "waiting" while a decision
   * needs the user, "settled" briefly when an outcome lands. See useCompanionMood.
   */
  mood?: CompanionMood;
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
  const art = deriveCompanionArt(appearance, prefs);
  const tone = deriveCompanionTone(color, prefs);
  const dev = deriveCompanionDev(color);
  const filter = dev ? dev.filter : companionColors[tone].filter;
  const flatInk = deriveCompanionFlatInk(dev, tone);
  const faceTone = art.flat
    ? { eye: flatInk, mouth: flatInk, glow: "none" }
    : dev
      ? undefined
      : companionFaces[tone];
  const eyeStyle = faceTone && { background: faceTone.eye, boxShadow: faceTone.glow };
  const { face } = art;
  const moving = !reducedMotion && (motion ?? animate);
  // A random start point keeps several companions on screen from blinking in unison.
  const [phase] = useState(() => `${-(Math.random() * 23).toFixed(2)}s`);
  return (
    <span
      className={cn("tot-companion size-10", className)}
      data-motion={moving ? "on" : "off"}
      data-mood={mood}
      data-art={art.flat ? "flat" : "classic"}
      style={{ "--tot-phase": phase } as CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {shadow && <span className="tot-companion-shadow" />}
      <span className="tot-companion-pose block size-full">
        <span className="tot-companion-body block size-full">
          <img src={art.src} alt="" draggable={false} decoding="async" style={{ filter }} />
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
              <span className="tot-eye" style={eyeStyle} />
              <span className="tot-eye" style={eyeStyle} />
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
                stroke={faceTone?.mouth ?? "#0b1340"}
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

function deriveCompanionFlatInk(
  dev: { nickname: string; filter: string; accent: CompanionColor } | null,
  tone:
    | "orange"
    | "amber"
    | "green"
    | "teal"
    | "blue"
    | "violet"
    | "sky"
    | "plum"
    | "rose"
    | "coral"
    | "silver"
    | "graphite",
): "#f5f7ff" | "#101b40" {
  return !dev && tone === "graphite" ? "#f5f7ff" : "#101b40";
}

function deriveCompanionDev(
  color:
    | "orange"
    | "amber"
    | "green"
    | "teal"
    | "blue"
    | "violet"
    | "sky"
    | "plum"
    | "rose"
    | "coral"
    | "silver"
    | "graphite"
    | undefined,
): { nickname: string; filter: string; accent: CompanionColor } | null {
  return devLook && !color ? devLook : null;
}

function deriveCompanionTone(
  color:
    | "orange"
    | "amber"
    | "green"
    | "teal"
    | "blue"
    | "violet"
    | "sky"
    | "plum"
    | "rose"
    | "coral"
    | "silver"
    | "graphite"
    | undefined,
  prefs: import("@/lib/api").Preferences,
):
  | "orange"
  | "amber"
  | "green"
  | "teal"
  | "blue"
  | "violet"
  | "sky"
  | "plum"
  | "rose"
  | "coral"
  | "silver"
  | "graphite" {
  return companionColors[color ?? prefs.color] ? (color ?? prefs.color) : defaultColor;
}

function deriveCompanionArt(
  appearance:
    | "seed"
    | "cushion"
    | "sprout"
    | "comet"
    | "fold"
    | "bean"
    | "pebble"
    | "bloom"
    | "drop"
    | undefined,
  prefs: import("@/lib/api").Preferences,
): {
  label: string;
  src: string;
  face: {
    x: number;
    eye: number;
    mouth: number;
    gap: number;
    w: number;
    h: number;
    mouthW: number;
  };
  flat?: boolean;
} {
  return companionArt[appearance ?? prefs.appearance] ?? companionArt[defaultAppearance];
}
