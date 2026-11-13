import { useEffect, useState } from "react";
import { getJson, post, type RoutinesResponse } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { closeWorkSummary } from "@/state/ui-store";
import { cadence } from "@/lib/routine-presentation";
import { Input } from "@/components/ui/input";

function WebhookSetup({ id }: { id: string }) {
  const [key, setKey] = useState<{ secret: string; path: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="basis-full text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        Webhook connection
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <p>
          Send JSON with a stable <code>id</code> and optional <code>repository</code>,{" "}
          <code>branch</code> and <code>data</code>. Use the key as a Bearer authorization header.
          Keep it in your sending system’s secret store.
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            post<{ secret: string; path: string }>("/api/routines/webhook", { id })
              .then(setKey)
              .catch((reason: unknown) =>
                setError(reason instanceof Error ? reason.message : "Could not create key."),
              )
              .finally(() => setBusy(false));
          }}
        >
          {key ? "Replace webhook key" : "Create webhook key"}
        </Button>
        {key && (
          <>
            <p className="break-all">
              {location.origin}
              {key.path}
            </p>
            <Input aria-label="Webhook key" type="password" readOnly value={key.secret} />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard
                  .writeText(key.secret)
                  .catch(() => setError("Copy was unavailable. Select and copy the key field."));
              }}
            >
              Copy key
            </Button>
            <p>This key is shown only here. Creating another key invalidates the previous one.</p>
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

export function ScheduledTasks({ onAdd }: { onAdd: () => void }) {
  const [data, setData] = useState<RoutinesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => getJson<RoutinesResponse>("/api/routines?includeHistory=1").then(setData);
  useEffect(() => {
    let disposed = false;
    getJson<RoutinesResponse>("/api/routines?includeHistory=1")
      .then((value) => {
        if (!disposed) setData(value);
      })
      .catch((reason: unknown) => {
        if (!disposed)
          setError(reason instanceof Error ? reason.message : "Could not load routines.");
      });
    return () => {
      disposed = true;
    };
  }, []);
  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {!data && !error && (
        <p className="py-10 text-center text-ui text-muted-foreground">Loading routines…</p>
      )}
      {data?.routines.length === 0 && (
        <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-center">
          <p className="text-sm font-medium">Let Tot take care of the recurring work</p>
          <p className="max-w-72 text-ui text-muted-foreground">
            Schedule a check-in, or run a routine when a project event arrives.
          </p>
          <Button variant="secondary" size="sm" onClick={onAdd}>
            Add a routine
          </Button>
        </div>
      )}
      <ul className="divide-y divide-border/60">
        {data?.routines.map((routine) => (
          <li key={routine.id} className="flex flex-wrap items-start gap-3 py-3">
            <button
              type="button"
              className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              onClick={() => {
                closeWorkSummary();
                window.dispatchEvent(
                  new CustomEvent("tot-compose", {
                    detail: `Show me the routine “${routine.title}” (${routine.id}) and its recent results.`,
                  }),
                );
              }}
            >
              <span className="block text-ui font-medium [overflow-wrap:anywhere]">
                {routine.title}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {cadence(routine.schedule, routine.timeZone)}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {!routine.enabled
                  ? "Paused"
                  : routine.nextRunAt
                    ? `Next: ${new Date(routine.nextRunAt).toLocaleString([], { timeZone: routine.timeZone, dateStyle: "medium", timeStyle: "short" })}`
                    : routine.schedule.type === "event"
                      ? "Waiting for an event"
                      : "No further runs"}
              </span>
              {routine.lastError && (
                <span className="mt-1 block text-xs text-destructive">{routine.lastError}</span>
              )}
            </button>
            <Switch
              aria-label={`${routine.enabled ? "Pause" : "Resume"} ${routine.title}`}
              checked={routine.enabled}
              disabled={busy !== null}
              onCheckedChange={() => {
                setBusy(routine.id);
                setError(null);
                post("/api/routines", {
                  action: routine.enabled ? "pause" : "resume",
                  id: routine.id,
                })
                  .then(refresh)
                  .catch((reason: unknown) =>
                    setError(
                      reason instanceof Error ? reason.message : "Could not change routine.",
                    ),
                  )
                  .finally(() => setBusy(null));
              }}
            />
            {routine.schedule.type === "event" && routine.schedule.event === "webhook" && (
              <WebhookSetup id={routine.id} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
