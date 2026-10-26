// Adapted from T3 Code AgentElapsed and ProviderSubagentBar,
// MIT, revision 13aa882c22d584de5388dfce3b3ca413387ba059. See vendor/t3/LICENSE.
import { FolderIcon } from "@/components/icons";
import { terminalStatuses, type Project } from "@/lib/api";
import { markProjectIconBroken, useProjectIcon } from "@/lib/project-icons";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";

export function ProjectFavicon({
  project,
  className = "size-5",
}: {
  project?: Project;
  className?: string;
}) {
  const icon = useProjectIcon(project);
  // A loading icon keeps its box empty, so neither a wrong folder nor a layout shift appears before it paints.
  if (icon.status === "loading") return <span aria-hidden className={cn("shrink-0", className)} />;
  return icon.status === "ready" && project ? (
    <img
      src={icon.url}
      alt=""
      className={cn("shrink-0 rounded-sm object-contain", className)}
      onError={() => markProjectIconBroken(project)}
    />
  ) : (
    <FolderIcon aria-hidden className={cn("shrink-0 text-muted-foreground", className)} />
  );
}

function elapsedLabel(startedAt: string | null | undefined, end: number) {
  const seconds = Math.max(0, Math.floor((end - Date.parse(startedAt ?? "")) / 1000));
  if (!Number.isFinite(seconds)) return "";
  return seconds < 3600
    ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
    : `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}m`;
}

const elapsedClass = "shrink-0 text-xs text-muted-foreground tabular-nums";

/** Reads the shared clock, so only mounted running rows tick and one timer serves them all. */
function LiveElapsed({ startedAt }: { startedAt?: string | null }) {
  const now = useNow(1000);
  return (
    <span aria-hidden className={elapsedClass}>
      {elapsedLabel(startedAt, now)}
    </span>
  );
}

export function AgentElapsed({
  status,
  startedAt,
  completedAt,
}: {
  status: string;
  startedAt?: string | null;
  completedAt?: string | null;
}) {
  if (!terminalStatuses.has(status)) return <LiveElapsed startedAt={startedAt} />;
  return (
    <span aria-hidden className={elapsedClass}>
      {elapsedLabel(startedAt, Date.parse(completedAt ?? ""))}
    </span>
  );
}
