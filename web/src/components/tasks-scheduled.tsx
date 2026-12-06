import { currentMachine } from "@/lib/machines";
import { useState } from "react";
import { getJson, post, type RoutinesResponse } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  CalendarClockIcon,
  PenLineIcon,
  RefreshCwIcon,
  Trash2Icon,
  ZapIcon,
} from "@/components/icons";
import { RoutineEditor } from "@/components/routine-editor";
import { routineReference } from "@/lib/chat/routine-references";
import { cadence, scheduledTiming } from "@/lib/routine-presentation";
import { Input } from "@/components/ui/input";

function ScheduleIcon({
  type,
}: {
  type: RoutinesResponse["routines"][number]["schedule"]["type"];
}) {
  if (type === "event") return <ZapIcon className="size-4" />;
  if (type === "interval" || type === "provider_reset" || type === "file_watch")
    return <RefreshCwIcon className="size-4" />;
  return <CalendarClockIcon className="size-4" />;
}

function WebhookSetup({ id, event }: { id: string; event: "webhook" | "github-push" | "github-issues" }) {
  const [key, setKey] = useState<{ secret: string; path: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="basis-full text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        {event === "webhook" ? "Webhook connection" : "GitHub webhook connection"}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        {event === "webhook" ? <p>
          Send JSON with a stable <code>id</code> and optional <code>repository</code>,{" "}
          <code>branch</code> and <code>data</code>. Use the key as a Bearer authorization header.
          Keep it in your sending system’s secret store.
        </p> : <p>
          Use the endpoint and secret in a GitHub repository webhook. Choose application/json and
          subscribe only to {event === "github-push" ? "Pushes" : "Issues"}.
        </p>}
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
              {currentMachine()?.endpoint ?? location.origin}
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

export function ScheduledTasks({
  onAdd,
  data,
  onChange,
  loadError,
  readOnly = false,
}: {
  onAdd: () => void;
  data: RoutinesResponse | null;
  onChange: (data: RoutinesResponse) => void;
  loadError: string | null;
  /** A captured list shown before live routines load; changes wait for the live data. */
  readOnly?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const refresh = () => getJson<RoutinesResponse>("/api/routines?includeHistory=1").then(onChange);
  async function change(id: string, action: string, fields: Record<string, unknown> = {}) {
    setBusy(id);
    setError(null);
    try {
      await post("/api/routines", { ...fields, id, action });
      await refresh();
      setEditing(null);
      setRemoving(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not change routine.");
    } finally {
      setBusy(null);
    }
  }
  // An edit's failure shows inside its editor, beside Save.
  const message = (editing ? null : error) ?? loadError;
  return (
    <div className="flex flex-col gap-3">
      {message && (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      )}
      {!data && !message && (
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
          <li key={routine.id} className="flex flex-wrap items-center gap-x-2 gap-y-2 py-2">
            <button
              type="button"
              title={`Attach to chat · ${cadence(routine.schedule, routine.timeZone)} (${routine.timeZone})`}
              className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("tot-routine-reference", {
                    detail: routineReference(routine.id, routine.title),
                  }),
                );
              }}
            >
              <span
                aria-hidden="true"
                className="grid size-8 shrink-0 place-items-center rounded-lg bg-foreground/5 text-muted-foreground group-hover:text-foreground"
              >
                <ScheduleIcon type={routine.schedule.type} />
              </span>
              <span className="min-w-0">
                <span className="block text-ui font-medium leading-snug [overflow-wrap:anywhere]">
                  {routine.title}
                </span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">
                  {scheduledTiming(routine)}
                </span>
                {routine.lastError && (
                  <span className="mt-1 block text-xs text-destructive [overflow-wrap:anywhere]">
                    {routine.lastError}
                  </span>
                )}
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
              {!readOnly && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit ${routine.title}`}
                    title="Edit routine"
                    disabled={busy !== null}
                    onClick={() => {
                      setEditing(editing === routine.id ? null : routine.id);
                      setRemoving(null);
                      setError(null);
                    }}
                  >
                    <PenLineIcon />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete ${routine.title}`}
                    title="Delete routine"
                    disabled={busy !== null}
                    onClick={() => {
                      setRemoving(routine.id);
                      setEditing(null);
                      setError(null);
                    }}
                  >
                    <Trash2Icon />
                  </Button>
                </>
              )}
              <Switch
                className="ml-1.5"
                aria-label={`${routine.enabled ? "Pause" : "Resume"} ${routine.title}`}
                checked={routine.enabled}
                disabled={readOnly || busy !== null}
                onCheckedChange={() =>
                  void change(routine.id, routine.enabled ? "pause" : "resume")
                }
              />
            </div>
            {editing === routine.id && (
              <RoutineEditor
                routine={routine}
                busy={busy !== null}
                error={error}
                cancel={() => {
                  setEditing(null);
                  setError(null);
                }}
                save={(fields) => void change(routine.id, "update", fields)}
              />
            )}
            {removing === routine.id && (
              <div className="flex basis-full flex-wrap items-center gap-2 rounded-lg border p-2 text-xs">
                <span className="mr-auto">Delete this routine?</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => setRemoving(null)}
                >
                  Keep
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy !== null}
                  onClick={() => void change(routine.id, "delete")}
                >
                  Delete
                </Button>
              </div>
            )}
            {!readOnly &&
              routine.schedule.type === "event" &&
              (routine.schedule.event === "webhook" || routine.schedule.event === "github-push" ||
                routine.schedule.event === "github-issues") && (
                <WebhookSetup key={JSON.stringify(routine.schedule)} id={routine.id} event={routine.schedule.event} />
              )}
          </li>
        ))}
      </ul>
    </div>
  );
}
