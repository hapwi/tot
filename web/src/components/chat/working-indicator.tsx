import { useLayoutEffect, useState, type ReactNode } from "react";
import { AgentElapsed } from "@/components/agent-task";
import { Companion } from "@/components/companion";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { CompanionMood } from "@/lib/companion-mood";
import { cn } from "@/lib/utils";
import { steadyStart } from "@/lib/chat/work-started";

const HANDOFF_MS = 650;
const EXIT_MS = 180;

/**
 * Keeps a status card up through the brief gaps between runs, then slides it out. `open` drives the
 * enter and exit transition; `mounted` keeps it in the layout while it leaves.
 */
export function useLingeringCard(visible: boolean, animate: boolean) {
  const [mounted, setMounted] = useState(visible);
  const [open, setOpen] = useState(visible && !animate);
  // Both branches cancel their frame or timers, including the delayed exit timer.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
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
    return () => {
      clearTimeout(handoff);
      clearTimeout(exit);
    };
  }, [visible, animate]);
  return { mounted, open };
}

/**
 * One continuous stretch of work keeps one start: it only moves earlier while shown. A card that is
 * leaving keeps its last time while it fades; work that begins again starts from its own start.
 */
export function useSteadyStart(visible: boolean, startedAt: string | null | undefined, timeFromAppearance = false) {
  const [since, setSince] = useState<number | null>(() => steadyStart(visible && timeFromAppearance ? Date.now() : null, startedAt));
  const [shownFor, setShownFor] = useState(visible);
  if (visible !== shownFor) {
    setShownFor(visible);
    if (visible) setSince(steadyStart(timeFromAppearance ? Date.now() : null, startedAt));
  }
  useLayoutEffect(() => {
    if (visible) setSince((shown) => steadyStart(shown, startedAt));
  }, [visible, startedAt]);
  return since;
}

/** A status card above the composer: Tot's own leads, then any working Act As persona. Slides in and out. */
export function WorkingCard({
  visible,
  name,
  label,
  attention,
  animate,
  mood,
  avatar,
  children,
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
  children?: (close: () => void) => ReactNode;
}) {
  const { mounted, open } = useLingeringCard(visible, animate);
  const [expanded, setExpanded] = useState(false);
  const since = useSteadyStart(visible, startedAt);
  useLayoutEffect(() => {
    if (!mounted) setExpanded(false);
  }, [mounted]);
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
          className="tot-card inline-flex h-7 rounded-lg"
        >
          <Popover open={expanded} onOpenChange={setExpanded}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={`View ${name} activity`}
                disabled={!open || (!children && since === null)}
                className="inline-flex h-full items-center gap-1.5 rounded-lg pr-2.5 pl-[5px] text-ui-xs whitespace-nowrap enabled:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {avatar ?? <Companion className="size-4 shrink-0" mood={mood} label={name} />}
                <span
                  className={cn(
                    "truncate",
                    attention ? "text-(--tot-waiting)" : "tot-activity-text text-foreground/80",
                  )}
                  data-motion={animate ? "on" : "off"}
                >
                  {label}
                </span>
              </button>
            </PopoverTrigger>
            {children ? (
              <PopoverContent side="top" align="start" aria-label={`${name} activity`} className="max-h-[min(24rem,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-2rem)] gap-2 overflow-y-auto p-2">
                {children(() => setExpanded(false))}
              </PopoverContent>
            ) : since !== null && (
              <PopoverContent side="top" align="start" aria-label={`${name} activity`} className="w-auto flex-row items-center gap-4 px-3 py-2">
                <span className="text-ui-xs">Time working</span>
                <AgentElapsed status="running" startedAt={new Date(since).toISOString()} />
              </PopoverContent>
            )}
          </Popover>
        </div>
      </div>
    </div>
  );
}
