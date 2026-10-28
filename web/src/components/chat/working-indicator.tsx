import { Companion } from "@/components/companion";
import type { CompanionMood } from "@/lib/companion-mood";
import { cn } from "@/lib/utils";

/** Reserve the footer's space and keep animation nodes alive across activity and send updates. */
export function WorkingIndicator({
  visible,
  name,
  label,
  attention,
  animate,
  mood,
}: {
  visible: boolean;
  name: string;
  label: string;
  attention: boolean;
  animate: boolean;
  mood: CompanionMood;
}) {
  return (
    <div
      data-slot="tot-working-indicator"
      className={cn(
        "mx-auto flex h-12 w-full max-w-[46rem] items-center gap-2 px-4 py-3 sm:px-6",
        !visible && "invisible",
      )}
      role={visible ? "status" : undefined}
      aria-label={visible ? `${name}: ${label}` : undefined}
      aria-hidden={!visible || undefined}
    >
      {/* A small pill keeps the label readable over the conversation scrolling behind it. */}
      <span className="flex min-w-0 items-center gap-2 rounded-full bg-background/85 py-1 pr-3 pl-1 backdrop-blur-md">
        <Companion className="size-6 shrink-0" mood={mood} label={name} />
        <span
          className={cn(
            "min-w-0 truncate text-sm",
            attention ? "text-(--tot-waiting)" : "tot-activity-text",
          )}
          data-motion={animate ? "on" : "off"}
        >
          {label}
        </span>
      </span>
    </div>
  );
}
