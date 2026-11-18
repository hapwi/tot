import { useEffect, useId, useRef } from "react";
import type { CompanionMood } from "@/lib/companion-mood";
import "./header-motion.css";

const labels = {
  idle: "Idle",
  working: "Working",
  waiting: "Waiting for you",
  settled: "Finished",
};
const speeds = { idle: 1, working: 2.1, waiting: 0.55, settled: 0.76 };

export function HeaderMotion({ mood, animate }: { mood: CompanionMood; animate: boolean }) {
  const prefix = useId();
  const cloud = useRef<SVGGElement>(null);
  useEffect(() => {
    for (const animation of cloud.current?.getAnimations() ?? []) {
      animation.updatePlaybackRate(speeds[mood]);
    }
  }, [mood, animate]);
  const paint = (name: string) => `url(#${prefix}-${name})`;
  return (
    <svg
      width="48"
      height="32"
      viewBox="0 0 48 32"
      className="tot-astral"
      role="img"
      aria-label={labels[mood]}
      data-header-motion={mood}
      data-motion={animate ? "on" : "off"}
    >
      <defs>
        <radialGradient id={`${prefix}-body`} cx=".35" cy=".28" r=".78">
          <stop stopColor="#ada6e3" />
          <stop offset=".39" stopColor="#786db5" />
          <stop offset=".78" stopColor="#38324f" />
          <stop offset="1" stopColor="#5e5579" />
        </radialGradient>
        <radialGradient id={`${prefix}-mist`}>
          <stop stopColor="#c7fcf2" />
          <stop offset=".42" stopColor="#9fdfec" stopOpacity=".88" />
          <stop offset="1" stopColor="#8dd7f1" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${prefix}-bloom`}>
          <stop stopColor="#f2d5ff" />
          <stop offset=".45" stopColor="#d6a4ed" stopOpacity=".84" />
          <stop offset="1" stopColor="#c38de1" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${prefix}-veil`} cx=".44" cy=".43" r=".59">
          <stop offset=".65" stopColor="#312947" stopOpacity="0" />
          <stop offset=".91" stopColor="#302546" stopOpacity=".39" />
          <stop offset="1" stopColor="#c0a8e0" stopOpacity=".26" />
        </radialGradient>
        <clipPath id={`${prefix}-shape`}>
          <circle cx="24" cy="16" r="10.8" />
        </clipPath>
      </defs>
      <g clipPath={paint("shape")}>
        <circle cx="24" cy="16" r="10.8" fill={paint("body")} />
        <g className="tot-astral-fold">
          <g className="tot-astral-mist" ref={cloud}>
            <ellipse
              cx="21"
              cy="12.5"
              rx="10"
              ry="4.6"
              transform="rotate(-36 21 12.5)"
              fill={paint("mist")}
            />
            <ellipse cx="28" cy="18.8" rx="7.5" ry="6.4" fill={paint("bloom")} />
            <ellipse
              cx="21.8"
              cy="20.3"
              rx="6.1"
              ry="2.5"
              transform="rotate(-46 21.8 20.3)"
              fill={paint("mist")}
              opacity=".69"
            />
          </g>
        </g>
        <circle cx="24" cy="16" r="10.8" fill={paint("veil")} />
        <ellipse
          cx="19.6"
          cy="9.2"
          rx="3.9"
          ry="1.3"
          transform="rotate(-36 19.6 9.2)"
          fill={paint("mist")}
          opacity=".57"
        />
      </g>
    </svg>
  );
}
