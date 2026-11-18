import type { CompanionMood } from "@/lib/companion-mood";
import "./header-motion.css";

const labels = {
  idle: "Idle",
  working: "Working",
  waiting: "Waiting for you",
  settled: "Finished",
};

export function HeaderMotion({ mood, animate }: { mood: CompanionMood; animate: boolean }) {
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
        <span className="tot-astral-body" aria-hidden="true">
          <span className="tot-astral-axis">
            <span className="tot-astral-current">
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          </span>
        </span>
      </button>
      <span aria-hidden="true" className="tot-astral-label">
        {labels[mood]}
      </span>
    </span>
  );
}
