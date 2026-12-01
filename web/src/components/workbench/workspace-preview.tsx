import {
  useId,
  useState,
  useMemo,
  useSyncExternalStore,
  useContext,
  useLayoutEffect,
  useRef,
  type ContextType,
  type ReactNode,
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
import {
  ArchiveIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleXIcon,
  ExternalLinkIcon,
  TerminalIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { SurfaceState } from "./surface-state";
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
  /** The workspace's human name. */
  label: string;
  /** Secondary facts that tell same-named workspaces apart, such as "Preview 17". */
  meta: string[];
  status: string;
  tone: Tone;
  /** Why the preview is waiting or failed, from live state. */
  explanation?: string;
  /** The explanation only restates per-change state, which the full view lists row by row. */
  aboutChanges?: boolean;
  /** What the user can do now, in plain words. */
  next?: string;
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
    let aboutChanges = false;
    let next: string | undefined;
    if (p?.pending) {
      [status, tone] = ["Update interrupted", "destructive"];
      explanation =
        "The project bot needs to finish the last preview update before the app can run.";
    } else if (failed) {
      [status, tone] = current
        ? [app ? "Running · change not added" : "Last preview available · change not added", "warning"]
        : ["Needs attention", "destructive"];
      explanation = `${title(failed[0])}: ${failed[1].reason}`;
      aboutChanges = true;
      next = current
        ? "The previous preview is available."
        : "The change list shows what prevented the preview from updating.";
    } else if (prerequisite) {
      [status, tone] = [app ? "Running · waiting for a change" : "Waiting for a change", "secondary"];
      explanation = `Waiting on ${prerequisite.title}.`;
      aboutChanges = true;
      next = `The preview updates when ${prerequisite.title} is ready.`;
    } else if (waiting.length) {
      [status, tone] = ["Adding handoffs", "warning"];
      explanation = `Adding ${waiting.map(([id]) => title(id)).join(", ")} to the preview.`;
      aboutChanges = true;
      next = "The preview updates automatically.";
    } else if (!current) {
      [status, tone] = ["No preview yet", "secondary"];
      explanation = "The project bot has not started a preview for this workspace.";
    } else if (app) {
      [status, tone] = missing.length
        ? [`Running · ${plural(missing.length, "handoff")} not included`, "warning"]
        : ["Running", "success"];
      if (missing.length) {
        explanation = `Not in this preview yet: ${missing.map((a) => a.title).join(", ")}.`;
        aboutChanges = true;
      }
      next = missing.length
        ? "Open the app to try what is included. The rest is not in this preview yet."
        : "Open the app and try it.";
    } else if (starting) {
      [status, tone] = ["Starting app", "warning"];
      explanation = lastLine(starting.output) ?? "Waiting for the development server to respond.";
      next = "The app link appears here when the server responds.";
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
      aboutChanges = true;
      next = "The change list shows what is missing from this preview.";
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
      label: workspace.title,
      meta: [
        p?.current && !p.pending ? `Preview ${p.version}` : "",
        workspace.reviewed ? "Finished" : "",
      ].filter(Boolean),
      status,
      tone,
      explanation,
      aboutChanges,
      next,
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

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-lg border border-border bg-card", className)}>
      {children}
    </div>
  );
}

function Count({ value }: { value: number }) {
  return (
    <span className="rounded-full bg-muted px-1.5 text-[10px] leading-4 tabular-nums text-muted-foreground">
      {value}
    </span>
  );
}

/** A short workspace reference, shown only where same-named workspaces need telling apart. */
function RefChip({ value }: { value: string }) {
  return (
    <code
      title="Workspace reference"
      className="inline-block rounded-md bg-muted px-1.5 py-0.5 align-middle font-mono text-[11px] text-foreground/70"
    >
      {value}
    </code>
  );
}

const toneText: Record<Tone, string> = {
  success: "text-(--tot-settled)",
  warning: "text-(--tot-waiting)",
  destructive: "text-destructive",
  secondary: "text-muted-foreground",
};
const toneIcon = (tone: Tone) =>
  tone === "success" ? (
    <CircleCheckIcon />
  ) : tone === "destructive" ? (
    <CircleAlertIcon />
  ) : tone === "warning" ? (
    <CircleDotIcon />
  ) : (
    <CircleDashedIcon />
  );

/** Older workspaces load in pages so a long record stays one short list. */
const HISTORY_PAGE = 8;

export function WorkspacePreview({ projectId }: { projectId: string }) {
  const { items, error, stale, epoch } = useWorkspaceInventory(projectId);
  const preferenceKey = machineStorageKey("tot:foundry-workspace:v1");
  const scope = JSON.stringify([epoch, preferenceKey, projectId]);
  const saved = useMemo(() => savedWorkspacePreference(preferenceKey, projectId), [scope, preferenceKey, projectId]);
  const [selection, setSelection] = useState({ scope: "", value: defaultWorkspacePreference });
  const [historyLimit, setHistoryLimit] = useState({ scope: "", value: HISTORY_PAGE });
  const choice = selection.scope === scope ? selection.value : saved;
  const owner = choice.owner;
  const showHistory = choice.history;
  function choose(value: WorkspacePreference) {
    saveWorkspacePreference(preferenceKey, projectId, value);
    setSelection({ scope, value });
  }
  const nav = useContext(LocalNavigationContext);
  const historyId = useId();
  const states = items ? describeWorkspaces(items) : [];
  const active = currentWorkspaces(states);
  const history = states.filter((state) => !active.includes(state));
  const chosen = active.find((s) => s.workspace.owner === owner) ??
    (showHistory ? history.find((s) => s.workspace.owner === owner) : undefined) ??
    active.find((s) => s.isDefault);
  const picker = active.length > 1;
  const reviewingHistory = !!chosen && history.includes(chosen);
  // The viewed record always stays in the list, even when it sits past the shown page.
  const limit = Math.max(
    historyLimit.scope === scope ? historyLimit.value : HISTORY_PAGE,
    reviewingHistory ? history.indexOf(chosen) + 1 : 0,
  );
  const shownHistory = history.slice(0, limit);
  const remaining = history.length - shownHistory.length;
  return (
    <section aria-label="Workspace" className="flex h-full min-h-0 flex-col">
      {picker && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
          <label htmlFor="preview-workspace" className="shrink-0 text-xs text-muted-foreground">
            Workspace
          </label>
          <Select
            value={reviewingHistory ? "" : chosen?.workspace.owner}
            onValueChange={(value) => choose({ ...choice, owner: value })}
          >
            <SelectTrigger
              id="preview-workspace"
              size="sm"
              className="min-w-0 flex-1 text-left sm:max-w-sm"
            >
              <SelectValue className="min-w-0">
                <span className="min-w-0 truncate">
                  {reviewingHistory ? "Choose a current workspace" : chosen?.label}
                </span>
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
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{s.label}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {[s.status, ...s.meta, s.workspace.workspaceRef].join(" · ")}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        {error && !items ? (
          <SurfaceState kind="error" message={`${error} Waiting to reconnect.`} />
        ) : !items ? (
          <SurfaceState kind="loading" label="Loading workspace…" />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pt-4 pb-6">
            {(error || stale) && (
              <p role="status" className="rounded-lg bg-muted/60 px-3 py-2 text-ui-xs text-muted-foreground">
                {error} Showing the last workspace state.
              </p>
            )}
            {chosen ? (
              <>
                {reviewingHistory && (
                  <div
                    role="note"
                    className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2 text-ui-xs text-muted-foreground"
                  >
                    <ArchiveIcon aria-hidden className="size-3.5 shrink-0" />
                    <span className="min-w-[12rem] flex-1">
                      An earlier workspace. It is read-only and kept for reference.
                    </span>
                    <Button variant="outline" size="xs" onClick={() => choose({ ...choice, owner: "" })}>
                      Back to current workspace
                    </Button>
                  </div>
                )}
                <WorkspaceHeader state={chosen} earlier={reviewingHistory} />
                {!reviewingHistory && <NextStep state={chosen} onOpen={(url) => openUrl(nav, url)} />}
                <PreviewDetails
                  key={JSON.stringify([epoch, projectId, chosen.workspace.owner])}
                  board={chosen.workspace}
                />
              </>
            ) : (
              <SurfaceState
                kind="empty"
                title={error || stale ? "The last workspace list was empty" : "No workspace yet"}
                description={
                  error || stale
                    ? undefined
                    : "When the project bot starts building, its workspace and running app appear here."
                }
              />
            )}
            {history.length > 0 && (
              <section aria-label="Workspace history" className="flex flex-col gap-2 border-t border-border pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-2 self-start text-muted-foreground"
                  aria-expanded={showHistory}
                  aria-controls={showHistory ? historyId : undefined}
                  onClick={() => choose({ ...choice, history: !showHistory })}
                >
                  <ChevronRightIcon
                    data-icon="inline-start"
                    className={cn("transition-transform motion-reduce:transition-none", showHistory && "rotate-90")}
                  />
                  Earlier workspaces ({history.length})
                </Button>
                {showHistory && (
                  <Card className="overflow-hidden">
                    <ul id={historyId} aria-label="Earlier workspaces" className="divide-y divide-border">
                      {shownHistory.map((state) => {
                        const current = state.workspace.owner === chosen?.workspace.owner;
                        return (
                          <li key={state.workspace.owner}>
                            <button
                              type="button"
                              aria-pressed={current}
                              aria-current={current ? "true" : undefined}
                              onClick={() => choose({ ...choice, owner: current ? "" : state.workspace.owner })}
                              className={cn(
                                "flex min-h-9 w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset motion-reduce:transition-none",
                                current && "bg-muted/60",
                              )}
                            >
                              <ArchiveIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="min-w-0 max-w-full truncate text-ui text-foreground">{state.label}</span>
                                <span className="flex shrink-0 items-center gap-x-2 text-xs text-muted-foreground">
                                  {state.meta.map((fact) => <span key={fact}>{fact}</span>)}
                                  <RefChip value={state.workspace.workspaceRef} />
                                </span>
                              </span>
                              {current ? (
                                <span className="shrink-0 text-xs font-medium text-foreground">Viewing</span>
                              ) : (
                                <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {(remaining > 0 || shownHistory.length > HISTORY_PAGE) && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
                        <span className="min-w-0 flex-1 tabular-nums">
                          Showing {shownHistory.length} of {history.length}
                        </span>
                        {shownHistory.length > HISTORY_PAGE && (
                          <Button variant="ghost" size="xs" onClick={() => setHistoryLimit({ scope, value: HISTORY_PAGE })}>
                            Show fewer
                          </Button>
                        )}
                        {remaining > 0 && (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => setHistoryLimit({ scope, value: shownHistory.length + HISTORY_PAGE })}
                          >
                            Show {Math.min(HISTORY_PAGE, remaining)} more
                          </Button>
                        )}
                      </div>
                    )}
                  </Card>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Title and status line, in the shape of a pull request header. */
function WorkspaceHeader({ state, earlier }: { state: WorkspaceState; earlier: boolean }) {
  const changes = state.workspace.assignments.length;
  return (
    <header data-workspace-header className="flex flex-col gap-1.5">
      <h2 className="text-lg leading-snug font-semibold text-balance break-words text-foreground">
        {state.label}
      </h2>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
        {earlier ? (
          <Badge variant="secondary">Read-only</Badge>
        ) : (
          <Badge variant={state.tone} className="max-w-full whitespace-normal">{state.status}</Badge>
        )}
        {state.meta.map((fact) => <span key={fact}>{fact}</span>)}
        {changes > 0 && <span>{plural(changes, "change")}</span>}
        <RefChip value={state.workspace.workspaceRef} />
      </div>
    </header>
  );
}

/** What is happening and what the user can do now. */
function NextStep({ state, onOpen }: { state: WorkspaceState; onOpen: (url: string) => void }) {
  const why = state.explanation && !state.aboutChanges ? state.explanation : undefined;
  return (
    <section
      aria-label="Next step"
      data-next-step
      className={cn(
        "flex items-start gap-3 rounded-lg border bg-card px-3 py-3",
        state.tone === "destructive" ? "border-destructive/40" : "border-border",
      )}
    >
      <span aria-hidden className={cn("mt-0.5 flex shrink-0 [&_svg]:size-4", toneText[state.tone])}>
        {toneIcon(state.tone)}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-ui font-medium break-words text-foreground">{state.next ?? why}</p>
        {state.next && why && <p className="text-ui-xs break-words text-muted-foreground">{why}</p>}
        {state.url && (
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button size="sm" onClick={() => onOpen(state.url!)}>
              Open running app
              <ExternalLinkIcon data-icon="inline-end" />
            </Button>
            <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={state.url}>
              {state.url.replace(/^https?:\/\//, "")}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

type Change = Workspace["assignments"][number];
function changeState(board: Workspace, change: Change) {
  const current = board.preview?.current;
  const waiting = board.waiting?.[change.id];
  if (waiting?.reason)
    return { label: "Not added", tone: "text-destructive", icon: <CircleXIcon />, note: waiting.reason };
  if (waiting?.waitingOn)
    return {
      label: "Waiting",
      tone: "text-muted-foreground",
      icon: <CircleDashedIcon />,
      note: `Waiting on ${waiting.waitingOn.title}`,
    };
  if (waiting)
    return { label: "Adding", tone: "text-(--tot-waiting)", icon: <Spinner className="motion-reduce:animate-none" /> };
  if (current?.whole || current?.ids.includes(change.id))
    return { label: "Included", tone: "text-(--tot-settled)", icon: <CircleCheckIcon /> };
  return { label: "Not included", tone: "text-(--tot-waiting)", icon: <CircleDashedIcon /> };
}

function changeSummary(board: Workspace, labels: string[]) {
  const total = labels.length;
  const included = labels.filter((label) => label === "Included").length;
  const failed = labels.filter((label) => label === "Not added").length;
  if (!total)
    return board.preview?.current
      ? {
          text: board.preview.current.whole
            ? "The preview runs the whole reviewed workspace"
            : "The preview runs the workspace source, before any changes",
          tone: "success" as Tone,
        }
      : { text: "The project bot has not handed off any changes", tone: "secondary" as Tone };
  if (failed) return { text: `${plural(failed, "change")} could not be added`, tone: "destructive" as Tone };
  if (included === total)
    return { text: total === 1 ? "The change is included" : `All ${total} changes are included`, tone: "success" as Tone };
  if (!board.preview?.current) return { text: `${plural(total, "change")}, no preview yet`, tone: "secondary" as Tone };
  return { text: `${included} of ${total} changes included`, tone: "warning" as Tone };
}

function PreviewDetails({ board }: { board: Workspace }) {
  const current = board.preview?.current;
  const states = board.assignments.map((change) => changeState(board, change));
  const summary = changeSummary(board, states.map((state) => state.label));
  return (
    <>
      <section aria-label="In this preview" className="flex flex-col">
        <Card className="overflow-hidden">
          <h3 className="flex items-center gap-2 bg-muted/40 px-3 py-2 text-ui font-medium text-foreground">
            <span aria-hidden className={cn("flex shrink-0 [&_svg]:size-3.5", toneText[summary.tone])}>
              {toneIcon(summary.tone)}
            </span>
            <span className="min-w-0 flex-1">{summary.text}</span>
            {board.assignments.length > 0 && <Count value={board.assignments.length} />}
          </h3>
          {board.assignments.length > 0 && (
            <ul className="divide-y divide-border border-t border-border">
              {board.assignments.map((change, index) => {
                const state = states[index]!;
                const files = change.paths?.length ?? 0;
                return (
                  <li key={change.id} className="flex items-start gap-2.5 px-3 py-2">
                    <span aria-hidden className={cn("mt-0.5 flex shrink-0 [&_svg]:size-3.5", state.tone)}>
                      {state.icon}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-ui break-words text-foreground">{change.title}</span>
                      {(state.note || files > 0) && (
                        <span className="text-xs break-words text-muted-foreground">
                          {state.note ?? plural(files, "file")}
                        </span>
                      )}
                    </span>
                    <span className={cn("shrink-0 text-xs font-medium", state.tone)}>{state.label}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {current?.whole && board.assignments.length > 0 && (
            <p className="border-t border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
              The preview runs the entire reviewed workspace.
            </p>
          )}
        </Card>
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
  const baseId = useId();
  // Collapsed terminals stay collapsed across refreshes; everything else shows its output.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  if (!board.services.length) return null;
  return (
    <section aria-label="Terminals" className="flex flex-col gap-2">
      <h3 className="flex items-center gap-1.5 text-ui font-medium text-foreground">
        Terminals
        <Count value={board.services.length} />
      </h3>
      <Card className="divide-y divide-border overflow-hidden">
        {board.services.map((service, index) => {
          const name = board.commands.find((c) => c.id === service.name)?.name ?? service.name;
          const open = !collapsed.has(service.name);
          const outputId = `${baseId}-${index}`;
          return (
            <div key={service.name}>
              <div className="flex items-center gap-1 bg-muted/40 pr-2">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? outputId : undefined}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (open) next.add(service.name);
                      else next.delete(service.name);
                      return next;
                    })
                  }
                  className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-ui hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                  />
                  <TerminalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-medium" title={service.command}>
                    {name}
                  </span>
                  <Badge variant={serviceTone(service)}>{serviceLabel(service)}</Badge>
                </button>
                {service.state === "running" && service.url && (
                  <Button variant="ghost" size="xs" aria-label={`Open ${name}`} onClick={() => openUrl(nav, service.url)}>
                    Open
                    <ExternalLinkIcon data-icon="inline-end" />
                  </Button>
                )}
              </div>
              {open && <TerminalOutput id={outputId} text={service.output} command={service.command} />}
            </div>
          );
        })}
      </Card>
    </section>
  );
}

function TerminalOutput({ id, text, command }: { id: string; text: string; command: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre
      id={id}
      ref={ref}
      tabIndex={0}
      aria-label={`Output of ${command}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
      }}
      className="max-h-64 overflow-auto border-t border-border bg-background px-3 py-2 font-mono text-ui-xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
