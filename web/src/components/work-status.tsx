import { useState } from "react";
import { AlertCircleIcon, HandIcon, RefreshCwIcon } from "@/components/icons";

import { post, type Work } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { needsWorkVerification } from "../../../src/work-execution";

function workHeadline(work: Work, name: string) {
  if (work.error) return "Connection to T3 needs attention";
  switch (work.status) {
    case "saved":
    case "sending":
    case "preparing":
    case "starting":
    case "queued":
      return "Rolling up my sleeves";
    case "running":
      return `${name} is working`;
    case "waiting":
      return "Waiting for your answer in T3";
    case "waiting_for_workers":
      return "Keeping an eye on the team";
    case "recovering":
      return "Reconciling saved work";
    case "completed":
      return "Work complete";
    case "failed":
      return "Work failed";
    case "interrupted":
    case "cancelled":
      return "Work stopped";
    case "rolled_back":
      return "Work rolled back";
    default:
      return work.status.replaceAll("_", " ");
  }
}

type WorkNoticeProps = {
  work: Work;
  name: string;
  onError: (message: string) => void;
  /** Opens this assignment in the work area. */
  onOpen?: () => void;
};

/** One line, shown only when work needs the user: an error or a question waiting in T3. */
export function WorkNotice({ work, name, onError, onOpen }: WorkNoticeProps) {
  const [busy, setBusy] = useState(false);
  const waiting = work.execution?.phase === "waiting";
  const reportPending = work.status === "waiting_for_workers" && work.execution?.phase === "idle";
  const unknown = needsWorkVerification(work);
  if (!work.error && !waiting && !reportPending && !unknown) return null;
  const detail = waiting
    ? "A response is needed."
    : reportPending
      ? "Execution has ended."
      : work.error;

  async function reconcile() {
    setBusy(true);
    try {
      await post("/api/reconcile", {});
    } catch (e) {
      onError(e instanceof Error ? e.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-xl border bg-card/80 py-1.5 pr-1.5 pl-3 text-sm"
    >
      {waiting ? (
        <HandIcon className="size-4 shrink-0 text-primary" />
      ) : (
        <AlertCircleIcon className="size-4 shrink-0 text-destructive" />
      )}
      <p className="min-w-0 flex-1 truncate" title={work.error ?? undefined}>
        <span className="font-medium">
          {reportPending
            ? "Work finished; completion update pending"
            : unknown
              ? "Verifying saved work status"
              : workHeadline(work, name)}
        </span>
        {detail && <span className="text-muted-foreground"> · {detail}</span>}
      </p>
      {onOpen && (
        <Button variant="ghost" size="xs" onClick={onOpen}>
          Details
        </Button>
      )}
      <Button variant="ghost" size="xs" disabled={busy} onClick={reconcile}>
        {busy ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
        Reconcile
      </Button>
    </div>
  );
}
