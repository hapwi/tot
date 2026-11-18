import { useEffect, useRef } from "react";
import { useCompanionMood } from "@/hooks/use-companion-mood";
import { useTotWorking } from "@/state/selectors";
import { Companion } from "@/components/companion";
import { PlusIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

export type MiniChatPosition = { x: number; y: number };

function MiniChatOrb() {
  const mood = useCompanionMood(useTotWorking());
  const status = {
    idle: "Idle",
    working: "Working",
    waiting: "Waiting for you",
    settled: "Finished",
  }[mood];
  return <Companion className="size-6" mood={mood} label={status} />;
}

export function MiniChatHeader({
  name,
  position,
  move,
  close,
  minimized,
  toggleSize,
}: {
  name: string;
  position: MiniChatPosition;
  move: (position: MiniChatPosition, finished: boolean) => void;
  close: () => void;
  minimized: boolean;
  toggleSize: () => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const next = useRef<MiniChatPosition | null>(null);
  const tick = useRef(0);
  useEffect(() => () => cancelAnimationFrame(tick.current), []);
  const finish = () => {
    cancelAnimationFrame(tick.current);
    tick.current = 0;
    drag.current = null;
    if (next.current) move(next.current, true);
    next.current = null;
  };
  return (
    <header className="relative flex h-10 shrink-0 items-center justify-center">
      <button
        type="button"
        aria-label={`Move ${name} mini chat`}
        title="Drag to move, or use the arrow keys"
        className="flex h-full w-full cursor-grab touch-none items-center justify-center rounded-t-[inherit] select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            id: event.pointerId,
            x: position.x - event.screenX,
            y: position.y - event.screenY,
          };
        }}
        onLostPointerCapture={finish}
        onPointerMove={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          next.current = { x: drag.current.x + event.screenX, y: drag.current.y + event.screenY };
          if (!tick.current)
            tick.current = requestAnimationFrame(() => {
              tick.current = 0;
              if (next.current) move(next.current, false);
            });
        }}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 64 : 16;
          const deltas: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step],
          };
          const delta = deltas[event.key];
          if (!delta) return;
          event.preventDefault();
          move({ x: position.x + delta[0], y: position.y + delta[1] }, true);
        }}
      >
        <MiniChatOrb />
      </button>
      <div className="absolute right-2 flex items-center gap-0.5">
        <Button
          size="icon-xs"
          variant="ghost"
          className="aria-expanded:not-hover:bg-transparent"
          aria-expanded={!minimized}
          aria-label={minimized ? "Expand mini chat" : "Minimize mini chat"}
          title={minimized ? "Expand mini chat" : "Minimize mini chat"}
          onClick={toggleSize}
        >
          {minimized ? (
            <PlusIcon />
          ) : (
            <span aria-hidden className="h-px w-3 rounded-full bg-current" />
          )}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Hide mini chat"
          title="Hide mini chat"
          onClick={close}
        >
          <XIcon />
        </Button>
      </div>
    </header>
  );
}
