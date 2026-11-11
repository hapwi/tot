import { useLayoutEffect, useState, type ReactNode } from "react";
import { AgentElapsed } from "@/components/agent-task";
import { Companion } from "@/components/companion";
import type { CompanionMood } from "@/lib/companion-mood";
import { cn } from "@/lib/utils";

const HANDOFF_MS = 650;
const EXIT_MS = 180;

/** A status card above the composer: Tot's own leads, then any working Act As persona. Slides in and out. */
export function WorkingCard({
  visible,
  name,
  label,
  attention,
  animate,
  mood,
  avatar,
  startedAt,
}: {
  startedAt?: string | null;
  visible: boolean;
  name: string;
  label: string;
  attention: boolean;
  animate: boolean;
  mood: CompanionMood;
  /** Replaces Tot's companion, as for an Act As persona's card. */
  avatar?: ReactNode;
}) {
  const [mounted, setMounted] = useState(visible);
  const [open, setOpen] = useState(visible && !animate);
  useLayoutEffect(() => {
    if (visible) {
      setMounted(true);
      // Mount closed, then open on the next frame so the width and lift transition run.
      const frame = requestAnimationFrame(() => setOpen(true));
      return () => cancelAnimationFrame(frame);
    }
    let exit: ReturnType<typeof setTimeout> | undefined;
    const handoff = setTimeout(() => {
      setOpen(false);
      if (animate) exit = setTimeout(() => setMounted(false), EXIT_MS);
      else setMounted(false);
    }, HANDOFF_MS);
    return () => { clearTimeout(handoff); clearTimeout(exit); };
  }, [visible, animate]);
  if (!mounted) return null;
  return (
    <div
      data-slot="tot-working-card"
      data-state={open ? "open" : "closed"}
      data-motion={animate ? "on" : "off"}
      className="tot-working-card grid shrink-0"
      aria-hidden={!open || undefined}
    >
      <div className="flex min-w-0 overflow-hidden">
        <div
          role={open ? "status" : undefined}
          aria-label={open ? `${name}: ${label}` : undefined}
          className="inline-flex h-7 items-center gap-1.5 tot-card rounded-lg pr-2.5 pl-0.5 text-ui-xs whitespace-nowrap"
        >
          {avatar ?? <Companion className="size-6 shrink-0" mood={mood} label={name} />}
          <span
            className={cn(
              "truncate",
              attention ? "text-(--tot-waiting)" : "tot-activity-text text-foreground/80",
            )}
            data-motion={animate ? "on" : "off"}
          >
            {label}
          </span>
          {startedAt && <AgentElapsed status="running" startedAt={startedAt} />}
        </div>
      </div>
    </div>
  );
}
