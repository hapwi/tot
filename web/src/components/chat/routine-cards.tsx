import { CalendarClockIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { RoutineReference } from "@/lib/chat/routine-references";

export function RoutineCards({
  cards,
  onRemove,
  disabled,
}: {
  cards: RoutineReference[];
  onRemove?: (id: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {cards.map((card) => (
        <div
          key={card.contextId}
          className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5"
        >
          <CalendarClockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-col text-left">
            <span className="text-ui-2xs text-muted-foreground">Scheduled routine</span>
            <span className="truncate text-xs font-medium">{card.label}</span>
          </span>
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${card.label}`}
              disabled={disabled}
              onClick={() => onRemove(card.contextId)}
            >
              <XIcon />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
