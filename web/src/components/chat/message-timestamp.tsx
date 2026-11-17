// Adapted from T3 Code AssistantMessageFooter (MIT, web/src/lib/chat/LICENSE.t3).
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function MessageTimestamp({ at }: { at?: string | null }) {
  if (!at) return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  const days = (day(now) - day(date)) / 86400000;
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const label =
    days <= 0
      ? time
      : days === 1
        ? `yesterday at ${time}`
        : `${date.toLocaleDateString(undefined, { month: "numeric", day: "numeric", ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) })} ${time}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time
          dateTime={at}
          tabIndex={0}
          className="text-xs tabular-nums text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </time>
      </TooltipTrigger>
      <TooltipContent>
        {date.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" })}
      </TooltipContent>
    </Tooltip>
  );
}
