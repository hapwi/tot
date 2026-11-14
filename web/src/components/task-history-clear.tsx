import { useState } from "react";
import { post } from "@/lib/api";
import { XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

export function TaskHistoryClear({
  taskId,
  title,
  compact = false,
}: {
  taskId?: string;
  title?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = taskId ? "Clear from history" : "Clear history";
  return (
    <>
      <Button
        variant="ghost"
        size={compact ? "icon-xs" : "sm"}
        className="shrink-0 text-muted-foreground"
        aria-label={title ? `Clear ${title} from history` : label}
        title={label}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {compact ? <XIcon /> : label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent>
          <DialogTitle>{label}?</DialogTitle>
          <DialogDescription>
            {taskId
              ? `Remove “${title || "this task"}” from History?`
              : "Remove all old tasks from History, including older pages?"}{" "}
            Conversations and results stay saved. This does not complete tasks or stop work.
          </DialogDescription>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const result = await post<{ cleared: string[] }>("/api/tasks/history", {
                    taskId,
                  });
                  window.dispatchEvent(
                    new CustomEvent("tot-task-history-cleared", {
                      detail: { cleared: result.cleared, all: !taskId },
                    }),
                  );
                  setOpen(false);
                } catch (reason) {
                  setError(reason instanceof Error ? reason.message : "Could not clear history.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Clearing…" : label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
