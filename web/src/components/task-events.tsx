import { useEffect, useState } from "react";
import { getJson, post } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel, FieldDescription } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { taskEventSettings, TaskEventPolicy, EventResponse } from "../../../src/task-events";

type Settings = ReturnType<typeof taskEventSettings>;
const kinds = ["checks", "review", "conflict", "state"] as const;
const labels = {
  checks: "CI results",
  review: "Review feedback",
  conflict: "Merge conflicts",
  state: "PR opened, merged or closed",
};
export function TaskEvents({ taskId }: { taskId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [policy, setPolicy] = useState<TaskEventPolicy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    getJson<Settings>(`/api/tasks/events?taskId=${encodeURIComponent(taskId)}`)
      .then((data) => {
        if (!disposed) {
          setSettings(data);
          setPolicy(data.policy);
        }
      })
      .catch((reason: unknown) => {
        if (!disposed)
          setError(reason instanceof Error ? reason.message : "Event settings unavailable.");
      });
    return () => {
      disposed = true;
    };
  }, [taskId, open]);
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="border-t border-border/70 pt-3"
    >
      <summary className="w-fit cursor-pointer rounded-sm text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        Background follow-through
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Choose which PR changes wake Tot. Stops, holds and action approvals always apply.
        </p>
        {policy && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              setError(null);
              setSaved(false);
              post<Settings>("/api/tasks/events", { taskId, policy })
                .then((data) => {
                  setSettings(data);
                  setSaved(true);
                })
                .catch((reason: unknown) =>
                  setError(
                    reason instanceof Error ? reason.message : "Could not save event settings.",
                  ),
                )
                .finally(() => setBusy(false));
            }}
          >
            <FieldGroup className="gap-3">
              {kinds.map((kind) => (
                <Field key={kind} orientation="horizontal">
                  <FieldLabel htmlFor={`event-${taskId}-${kind}`} className="flex-1">
                    {labels[kind]}
                  </FieldLabel>
                  <Select
                    value={policy.responses[kind]}
                    disabled={busy}
                    onValueChange={(value) => {
                      setSaved(false);
                      setPolicy({
                        ...policy,
                        responses: { ...policy.responses, [kind]: value as EventResponse },
                      });
                    }}
                  >
                    <SelectTrigger id={`event-${taskId}-${kind}`} size="sm" className="w-36">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="react">Wake Tot</SelectItem>
                        <SelectItem value="context">Keep as context</SelectItem>
                        <SelectItem value="ignore">Ignore</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              ))}
              <Field>
                <FieldLabel htmlFor={`event-limit-${taskId}`}>
                  Maximum automatic reactions per day
                </FieldLabel>
                <Input
                  id={`event-limit-${taskId}`}
                  type="number"
                  min={1}
                  max={50}
                  required
                  disabled={busy}
                  value={policy.maxReactionsPerDay}
                  onChange={(event) => {
                    setSaved(false);
                    setPolicy({ ...policy, maxReactionsPerDay: event.target.valueAsNumber });
                  }}
                />
                <FieldDescription>
                  Counts across this task’s PRs. After the limit, changes remain as context. Resets
                  at midnight UTC.
                </FieldDescription>
              </Field>
            </FieldGroup>
            <Button type="submit" size="sm" variant="secondary" disabled={busy}>
              {busy ? "Saving…" : "Save event settings"}
            </Button>
            {saved && (
              <p role="status" className="text-xs text-muted-foreground">
                Event settings saved.
              </p>
            )}
          </form>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {!!settings?.observations.length && (
          <div className="flex flex-col gap-2">
            <h4 className="text-xs font-medium">Recent events</h4>
            {settings.observations.slice(0, 5).map((entry, index) => (
              <p
                key={`${entry.prId}:${entry.observedAt}:${index}`}
                className="text-xs text-muted-foreground"
              >
                {labels[entry.kind]}:{" "}
                {entry.limited
                  ? "Daily limit reached; kept as context"
                  : entry.response === "context"
                    ? "Kept as context"
                    : "Wake requested"}{" "}
                · {new Date(entry.observedAt).toLocaleString()}
              </p>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
