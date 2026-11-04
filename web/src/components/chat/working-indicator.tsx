import { useLayoutEffect, useState, type ReactNode } from "react";
import { AgentElapsed } from "@/components/agent-task";
import { Loader2Icon } from "@/components/icons";
import type { CompanionMood } from "@/lib/companion-mood";
import { cn } from "@/lib/utils";

const EXIT_MS = 280;

/** Plain status outside the input. Task details remain available from the header. */
export function WorkingCard({
  visible,
  name,
  label,
  attention,
  animate,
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
    setOpen(false);
    if (!animate) {
      setMounted(false);
      return;
    }
    const timer = setTimeout(() => setMounted(false), EXIT_MS);
    return () => clearTimeout(timer);
  }, [visible, animate]);
  if (!mounted) return null;
  return (
    <div
      data-slot="tot-working-card"
      data-state={open ? "open" : "closed"}
      data-motion={animate ? "on" : "off"}
      className="tot-working-card grid shrink-0"
      aria-hidden={!visible || undefined}
    >
      <div className="flex min-w-0 overflow-hidden">
        <div
          role={visible ? "status" : undefined}
          aria-label={visible ? `${name}: ${label}` : undefined}
          className="inline-flex h-6 items-center gap-1.5 pr-2 text-ui-xs whitespace-nowrap"
        >
          {avatar ?? <Loader2Icon aria-hidden className={cn("size-3 shrink-0 text-muted-foreground", animate && "animate-spin motion-reduce:animate-none")} />}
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
