import type { ReactNode } from "react";
import { MessageCircleQuestionIcon, ShieldCheckIcon } from "@/components/icons";

/**
 * The line that opens every request waiting on the user. A question and an approval look alike
 * except for their mark and verb, so either one is recognisable at a glance above the composer.
 */
export function RequestHeading({
  kind,
  source,
  label,
  children,
}: {
  kind: "question" | "approval";
  /** Who is asking: Tot, a persona or a project thread. */
  source: string;
  /** A minimised question keeps its source beside this question preview. */
  label?: string;
  /** Trailing controls such as position and paging. */
  children?: ReactNode;
}) {
  const Icon = kind === "question" ? MessageCircleQuestionIcon : ShieldCheckIcon;
  const verb = kind === "question" ? "needs your answer" : "needs your approval";
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 py-1.5 pr-1 pl-3">
      <Icon aria-hidden className="size-4 shrink-0 text-(--tot-waiting)" />
      <p
        className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
        title={`${source}: ${label ?? verb}`}
      >
        <span className="font-medium text-foreground">{source}</span>
        {label ? `: ${label}` : ` ${verb}`}
      </p>
      {children}
    </div>
  );
}
