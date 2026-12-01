import {
  useState,
  useMemo,
  useSyncExternalStore,
  useContext,
  useLayoutEffect,
  useRef,
  type ContextType,
} from "react";
import { post } from "@/lib/api";
import { machineEpoch, machineStorageKey, subscribeMachines } from "@/lib/machines";
import { createWorkspaceInventory, currentWorkspaces } from "@/lib/workspace-inventory";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field, FieldLabel } from "@/components/ui/field";
import type { previewCatalog } from "../../../../foundry/preview";
import type { previewServerStatus } from "../../../../foundry/processes";
import type { RunCommand } from "../../../../foundry/commands";

// Workspace displays the bot's work and running previews. Release decisions stay in chat.

export type Workspace = ReturnType<typeof previewCatalog>[number] & {
  commands: RunCommand[];
  services: NonNullable<ReturnType<typeof previewServerStatus>>[];
  server: ReturnType<typeof previewServerStatus>;
};
type Inventory = { workspaces: Workspace[] };
type Service = Workspace["services"][number];
type Tone = "success" | "warning" | "destructive" | "secondary";
export type WorkspaceState = {
  workspace: Workspace;
  label: string;
  status: string;
  tone: Tone;
  /** Why the preview is waiting or failed, from live state. */
  explanation?: string;
  running: boolean;
  url?: string;
  isDefault: boolean;
};

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const lastLine = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);

function previewItems(result: Inventory) {
  if (!Array.isArray(result?.workspaces))
    throw new Error("The host returned an unreadable workspace list.");
  return result.workspaces;
}

const inventory = createWorkspaceInventory({
  epoch: machineEpoch,
  list: async (projectId, signal) => {
    const result = await post<Inventory>("/api/project-work/preview", { projectId, action: "list" }, signal);
    return previewItems(result);
  },
  visible: () => document.visibilityState === "visible",
  watch: (wake) => {
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  },
});

subscribeMachines(inventory.reset);

export function useWorkspaceInventory(projectId: string | undefined, interval = 5000) {
  const epoch = useSyncExternalStore(subscribeMachines, machineEpoch, machineEpoch);
  const scope = useMemo(
    () => inventory.scope(epoch, projectId, interval),
    [epoch, projectId, interval],
  );
  const snapshot = useSyncExternalStore(scope.subscribe, scope.getSnapshot, scope.getSnapshot);
  return { ...snapshot, epoch, mutate: scope.mutate };
}

const appService = (w: Workspace) =>
  (w.server?.state === "running" && w.server.url ? w.server : undefined) ??
  w.services.find((s) => s.state === "running" && s.url);

/**
 * Status, workspace labels and the default choice. The host lists the newest workspace first.
 * Default: the workspace whose app is running, else the newest open preview, else the newest preview,
 * else the newest workspace.
 */
export function describeWorkspaces(items: readonly Workspace[]): WorkspaceState[] {
  const states: WorkspaceState[] = items.map((workspace): WorkspaceState => {
    const p = workspace.preview;
    const current = p?.current;
    const missing = current?.whole
      ? []
      : current
        ? workspace.assignments.filter((a) => !current.ids.includes(a.id))
        : workspace.assignments;
    const waiting = Object.entries(workspace.waiting ?? {});
    const failed = waiting.find(([, job]) => job.reason);
    const prerequisite = waiting.find(([, job]) => job.waitingOn)?.[1].waitingOn;
    const app = appService(workspace);
    const starting = workspace.services.find((s) => s.state === "starting");
    const exited = workspace.services.find(
      (s) => s.state === "stopped" && s.exit !== null && s.exit !== 0,
    );
    const title = (id: string) => workspace.assignments.find((a) => a.id === id)?.title ?? id;
    let status: string;
    let tone: Tone;
    let explanation: string | undefined;
    if (p?.pending) {
      [status, tone] = ["Update interrupted", "destructive"];
      explanation =
        "The project bot needs to finish the last preview update before the app can run.";
    } else if (failed) {
      [status, tone] = current
        ? [app ? "Running · change not added" : "Last preview available · change not added", "warning"]
        : ["Needs attention", "destructive"];
      explanation = `${title(failed[0])}: ${failed[1].reason}`;
    } else if (prerequisite) {
      [status, tone] = [app ? "Running · waiting for a change" : "Waiting for a change", "secondary"];
      explanation = `Waiting on ${prerequisite.title}.`;
    } else if (waiting.length) {
      [status, tone] = ["Adding handoffs", "warning"];
      explanation = `Adding ${waiting.map(([id]) => title(id)).join(", ")} to the preview.`;
    } else if (!current) {
      [status, tone] = ["No preview yet", "secondary"];
      explanation = "The project bot has not started a preview for this workspace.";
    } else if (app) {
      [status, tone] = missing.length
        ? [`Running · ${plural(missing.length, "handoff")} not included`, "warning"]
        : ["Running", "success"];
      if (missing.length)
        explanation = `Not in this preview yet: ${missing.map((a) => a.title).join(", ")}.`;
    } else if (starting) {
      [status, tone] = ["Starting app", "warning"];
      explanation = lastLine(starting.output) ?? "Waiting for the development server to respond.";
    } else if (exited) {
      [status, tone] = ["App stopped", "destructive"];
      explanation =
        lastLine(exited.output) ?? `The development server exited with ${exited.exit}.`;
    } else if (missing.length) {
      [status, tone] = [
        `Out of date · ${plural(missing.length, "handoff")} not included`,
        "warning",
      ];
      explanation = `Not in this preview yet: ${missing.map((a) => a.title).join(", ")}.`;
    } else {
      [status, tone] = [
        "App not running",
        "secondary",
      ];
      explanation = workspace.services.length
        ? "The development server is stopped."
        : "The development server has not been started.";
    }
    return {
      workspace,
      label: [
        workspace.title,
        workspace.workspaceRef,
        p?.current && !p.pending && `Preview ${p.version}`,
        workspace.reviewed && "finished",
      ].filter(Boolean).join(" · "),
      status,
      tone,
      explanation,
      running: Boolean(app),
      url: app?.url,
      isDefault: false,
    };
  });
  const fallback =
    states.find((s) => s.running) ??
    states.find((s) => s.workspace.preview?.current && !s.workspace.reviewed) ??
    states.find((s) => s.workspace.preview?.current) ??
    states[0];
  if (fallback) fallback.isDefault = true;
  return states;
}

function openUrl(nav: ContextType<typeof LocalNavigationContext>, url: string) {
  if (nav?.browser) void nav.browser(url);
  else window.open(url, "_blank", "noopener");
}

type WorkspacePreference = { owner: string; history: boolean };
const defaultWorkspacePreference: WorkspacePreference = { owner: "", history: false };
function savedWorkspacePreference(key: string, projectId: string): WorkspacePreference {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}")[projectId];
    if (typeof value?.owner === "string" && typeof value?.history === "boolean") return value;
  } catch {}
  return defaultWorkspacePreference;
}
function saveWorkspacePreference(key: string, projectId: string, value: WorkspacePreference) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    delete saved[projectId];
    localStorage.setItem(key,
      JSON.stringify(Object.fromEntries([...Object.entries(saved), [projectId, value]].slice(-32))));
  } catch {}
}

export function WorkspacePreview({ projectId }: { projectId: string }) {
  const { items, error, stale, epoch } = useWorkspaceInventory(projectId);
  const preferenceKey = machineStorageKey("tot:foundry-workspace:v1");
  const scope = JSON.stringify([epoch, preferenceKey, projectId]);
  const saved = useMemo(() => savedWorkspacePreference(preferenceKey, projectId), [scope, preferenceKey, projectId]);
  const [selection, setSelection] = useState({ scope: "", value: defaultWorkspacePreference });
  const choice = selection.scope === scope ? selection.value : saved;
  const owner = choice.owner;
  const showHistory = choice.history;
  function choose(value: WorkspacePreference) {
    saveWorkspacePreference(preferenceKey, projectId, value);
    setSelection({ scope, value });
  }
  const nav = useContext(LocalNavigationContext);
  const states = items ? describeWorkspaces(items) : [];
  const active = currentWorkspaces(states);
  const older = states.length - active.length;
  const history = states.filter((state) => !active.includes(state));
  const chosen = active.find((s) => s.workspace.owner === owner) ??
    (showHistory ? history.find((s) => s.workspace.owner === owner) : undefined) ??
    active.find((s) => s.isDefault);
  const picker = active.length > 1;
  const reviewingHistory = chosen && history.includes(chosen);
  return (
    <section className="h-full overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 p-4 sm:p-6">
        <h2 className="text-lg font-semibold">Foundry preview</h2>
        {error && (
          <p role="status" className="text-ui text-muted-foreground">
            {error} {items ? "Showing the last workspace state." : "Waiting to reconnect."}
          </p>
        )}
        {stale && items?.length ? (
          <p role="status" className="text-ui text-muted-foreground">Showing the last workspace state.</p>
        ) : null}
        {picker && (
          <Field>
            <FieldLabel htmlFor="preview-workspace">Workspace</FieldLabel>
            <Select
              value={reviewingHistory ? "" : chosen?.workspace.owner}
              onValueChange={(value) => choose({ ...choice, owner: value })}
            >
              <SelectTrigger
                id="preview-workspace"
                className="min-h-8 w-full text-left whitespace-normal data-[size=default]:h-auto"
              >
                <SelectValue className="min-w-0">
                  <span className="min-w-0 break-words">{reviewingHistory ? "Choose an active workspace" : chosen?.label}</span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
                <SelectGroup>
                  {active.map((s) => (
                    <SelectItem
                      key={s.workspace.owner}
                      value={s.workspace.owner}
                      className="[&>span:last-child]:min-w-0"
                    >
                      <span className="min-w-0 break-words">{s.label}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        )}
        {chosen ? (
          <>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
                {(!picker || reviewingHistory) && <strong className="min-w-0 break-words">{chosen.label}</strong>}
                <Badge variant={chosen.tone}>{chosen.status}</Badge>
                {picker && chosen.isDefault && <Badge variant="outline">Default</Badge>}
              </div>
              {chosen.explanation && (
                <p className="break-words text-ui text-muted-foreground">{chosen.explanation}</p>
              )}
              {chosen.url && (
                <Button className="mt-1 self-start" onClick={() => openUrl(nav, chosen.url!)}>
                  Open running app
                </Button>
              )}
            </div>
            <PreviewDetails
              key={JSON.stringify([epoch, projectId, chosen.workspace.owner])}
              board={chosen.workspace}
            />
          </>
        ) : (items || !error) && (
          <p className="flex items-center gap-2 text-ui text-muted-foreground">
            {items ? (
              error || stale
                ? "The last workspace list was empty."
                : "No managed workspace yet. The preview appears here when the project bot starts one."
            ) : (
              <>
                <Spinner className="size-3.5" />
                Loading workspace…
              </>
            )}
          </p>
        )}
        {older > 0 && (
          <section aria-label="Workspace history" className="flex flex-col gap-2">
            <Button variant="ghost" size="sm" className="self-start" aria-expanded={showHistory}
              onClick={() => choose({ ...choice, history: !showHistory })}>
              {showHistory ? "Hide workspace history" : `Workspace history (${older})`}
            </Button>
            {showHistory && (
              <ul className="space-y-1">
                {history.map((state) => (
                  <li key={state.workspace.owner}>
                    <Button variant="ghost" size="sm" className="h-auto whitespace-normal text-left"
                      aria-pressed={state.workspace.owner === chosen?.workspace.owner}
                      onClick={() => choose({ ...choice, owner: state.workspace.owner })}>
                      {state.label}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </section>
  );
}

function PreviewDetails({ board }: { board: Workspace }) {
  const current = board.preview?.current;
  return (
    <>
      <section aria-label="In this preview" className="flex flex-col gap-2">
        <h3 className="text-ui font-medium">In this preview</h3>
        {current?.whole && (
          <p className="text-ui text-muted-foreground">The entire reviewed workspace.</p>
        )}
        {board.assignments.length ? (
          <ul className="flex flex-col gap-1.5">
            {board.assignments.map((a) => {
              const included = current?.whole || current?.ids.includes(a.id);
              const waiting = board.waiting?.[a.id];
              return (
                <li key={a.id} className="flex items-baseline gap-3 text-ui">
                  <span className="min-w-0 flex-1 break-words">{a.title}</span>
                  <Badge
                    variant={
                      waiting?.reason
                        ? "destructive"
                        : waiting?.waitingOn
                          ? "secondary"
                          : waiting || !included
                            ? "warning"
                          : "success"
                    }
                  >
                    {waiting?.reason
                      ? "Not added"
                      : waiting?.waitingOn
                        ? `Waiting on ${waiting.waitingOn.title}`
                        : waiting
                          ? "Adding"
                          : included
                            ? "Included"
                            : "Not included"}
                  </Badge>
                </li>
              );
            })}
          </ul>
        ) : (
          !current?.whole && (
            <p className="text-ui text-muted-foreground">
              {current ? "The workspace source, before any handoff." : "No handoffs yet."}
            </p>
          )
        )}
      </section>
      <Terminals board={board} />
    </>
  );
}

const serviceLabel = (service: Service) =>
  service.state === "stopped" && service.exit !== null
    ? `Exited ${service.exit}`
    : service.state.replace(/^./, (c) => c.toUpperCase());
const serviceTone = (service: Service): Tone =>
  service.state === "running" || service.state === "started"
    ? "success"
    : service.state === "starting"
      ? "warning"
      : service.exit !== null && service.exit !== 0
        ? "destructive"
        : "secondary";

/** Every process the project bot runs for this preview, with its recent output. Read-only. */
function Terminals({ board }: { board: Workspace }) {
  const nav = useContext(LocalNavigationContext);
  if (!board.services.length) return null;
  return (
    <section aria-label="Terminals" className="flex flex-col gap-3 border-t pt-4">
      <h3 className="text-ui font-medium">Terminals</h3>
      {board.services.map((service) => {
        const name = board.commands.find((c) => c.id === service.name)?.name ?? service.name;
        return (
          <div key={service.name} className="overflow-hidden rounded-lg border">
            <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-ui">
              <span className="min-w-0 flex-1 truncate font-medium" title={service.command}>
                {name}
              </span>
              <Badge variant={serviceTone(service)}>{serviceLabel(service)}</Badge>
              {service.state === "running" && service.url && (
                <Button variant="ghost" size="sm" onClick={() => openUrl(nav, service.url)}>
                  Open
                </Button>
              )}
            </div>
            <TerminalOutput text={service.output} command={service.command} />
          </div>
        );
      })}
    </section>
  );
}

function TerminalOutput({ text, command }: { text: string; command: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={ref}
      tabIndex={0}
      aria-label={`Output of ${command}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
      }}
      className="max-h-64 overflow-auto bg-background px-3 py-2 font-mono text-ui-xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="text-muted-foreground">$ {command}</span>
      {"\n"}
      {text.trim() ? text : <span className="text-muted-foreground">No output yet.</span>}
    </pre>
  );
}

/** Compact live preview state for the project's normal activity card. */
export function WorkspacePreviewSummary({
  projectId,
  onOpenPreview,
}: {
  projectId: string;
  onOpenPreview?: () => void;
}) {
  const { items, error, stale } = useWorkspaceInventory(projectId);
  const nav = useContext(LocalNavigationContext);
  if (!items)
    return (
      <p className="flex items-center gap-2 px-2 py-1.5 text-ui-xs text-muted-foreground">
        {error || (
          <>
            <Spinner className="size-3" />
            Loading preview…
          </>
        )}
      </p>
    );
  const states = describeWorkspaces(items);
  const chosen = states.find((s) => s.isDefault);
  if (!chosen)
    return (
      <p role="status" className="px-2 py-1.5 text-ui-xs text-muted-foreground">
        {error} {error || stale ? "The last workspace list was empty." : "No managed workspace yet."}
      </p>
    );
  const others = currentWorkspaces(states).filter((s) => !s.isDefault);
  const active = chosen.workspace.services.filter((s) => s.state !== "stopped");
  return (
    <section aria-label="Foundry preview" className="flex flex-col gap-1.5 px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-ui font-medium" title={chosen.label}>
          {chosen.label}
        </span>
        <Badge variant={chosen.tone} className="max-w-[55%] truncate">
          {chosen.status}
        </Badge>
      </div>
      {chosen.explanation && (
        <p className="line-clamp-2 break-words text-ui-xs text-muted-foreground">
          {chosen.explanation}
        </p>
      )}
      {active.length > 0 && (
        <p className="text-ui-xs text-muted-foreground">
          {active
            .map((s) => chosen.workspace.commands.find((c) => c.id === s.name)?.name ?? s.name)
            .join(", ")}{" "}
          · {plural(active.length, "terminal")} active
        </p>
      )}
      {others.length > 0 && (
        <p className="text-ui-xs text-muted-foreground">
          Also {plural(others.length, "other workspace")}.
        </p>
      )}
      {(error || stale) && (
        <p role="status" className="text-ui-xs text-muted-foreground">{error} Showing the last workspace state.</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {chosen.url && (
          <Button size="sm" onClick={() => openUrl(nav, chosen.url!)}>
            Open running app
          </Button>
        )}
        {onOpenPreview && (
          <Button size="sm" variant="outline" onClick={onOpenPreview}>
            Open Foundry preview
          </Button>
        )}
      </div>
    </section>
  );
}
