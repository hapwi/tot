import {
  useState,
  useEffect,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  type ContextType,
} from "react";
import { post } from "@/lib/api";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field, FieldLabel } from "@/components/ui/field";
import type { previewCatalog } from "../../../../foundry/preview";
import type { previewServerStatus } from "../../../../foundry/processes";
import type { RunCommand } from "../../../../foundry/commands";

// The project bot runs every preview operation. This surface reads live state, opens the running
// app and records the user's explicit approval. It never starts, stops or reselects work.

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
  /** Unique label. The newest workspace keeps its title; older ones with the same title are marked. */
  label: string;
  duplicate: boolean;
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

type Snapshot = { projectId?: string; items?: Workspace[]; error: string };

/**
 * Live inventory: polls while the page is visible, so state never needs a manual refresh.
 * Every result is tagged with the project it was requested for; a late response from a previous
 * project is discarded, and nothing from another project is ever returned.
 */
export function useWorkspaceInventory(projectId: string | undefined, interval = 5000) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ error: "" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    post<Inventory>("/api/project-work/preview", { projectId, action: "list" }, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted)
          setSnapshot({ projectId, items: r.workspaces, error: "" });
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        const error = e instanceof Error ? e.message : "Workspace state is unavailable.";
        setSnapshot((s) => (s.projectId === projectId ? { ...s, error } : { projectId, error }));
      });
    return () => controller.abort();
  }, [projectId, tick]);
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    };
    const timer = window.setInterval(poll, interval);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [interval]);
  /** Apply a write's response for this project, then restart polling so no older list overwrites it. */
  const setItems = useCallback(
    (items: Workspace[]) => {
      setSnapshot((s) =>
        s.projectId === projectId || !s.projectId ? { projectId, items, error: "" } : s,
      );
      setTick((n) => n + 1);
    },
    [projectId],
  );
  const current = projectId && snapshot.projectId === projectId;
  return {
    items: current ? snapshot.items : undefined,
    error: current ? snapshot.error : "",
    setItems,
  };
}

const appService = (w: Workspace) =>
  (w.server?.state === "running" && w.server.url ? w.server : undefined) ??
  w.services.find((s) => s.state === "running" && s.url);

/**
 * Status, duplicate labels and the default choice. The host lists the newest workspace first.
 * Default: the workspace whose app is running, else the newest open preview, else the newest preview,
 * else the newest workspace.
 */
export function describeWorkspaces(items: readonly Workspace[]): WorkspaceState[] {
  const seen = new Map<string, number>();
  const states: WorkspaceState[] = items.map((workspace): WorkspaceState => {
    const p = workspace.preview;
    const current = p?.current;
    const older = seen.get(workspace.title) ?? 0;
    seen.set(workspace.title, older + 1);
    const missing = current?.whole
      ? []
      : current
        ? workspace.assignments.filter((a) => !current.ids.includes(a.id))
        : workspace.assignments;
    const waiting = Object.entries(workspace.waiting ?? {});
    const failed = waiting.find(([, job]) => job.reason);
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
      [status, tone] = ["Needs attention", "destructive"];
      explanation = `${title(failed[0])}: ${failed[1].reason}`;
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
        p?.approved ? "Approved · app not running" : "App not running",
        "secondary",
      ];
      explanation = workspace.services.length
        ? "The development server is stopped."
        : "The development server has not been started.";
    }
    return {
      workspace,
      label:
        workspace.title +
        (older ? ` · older copy${older > 1 ? " " + older : ""}` : "") +
        (workspace.reviewed ? " · finished" : ""),
      duplicate: items.some((o) => o !== workspace && o.title === workspace.title),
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

export function WorkspacePreview({ projectId }: { projectId: string }) {
  const { items, error, setItems } = useWorkspaceInventory(projectId);
  // The selection belongs to one project; switching projects falls back to that project's default.
  const [selection, setSelection] = useState({ projectId, owner: "" });
  const owner = selection.projectId === projectId ? selection.owner : "";
  const nav = useContext(LocalNavigationContext);
  const states = items ? describeWorkspaces(items) : [];
  const chosen = states.find((s) => s.workspace.owner === owner) ?? states.find((s) => s.isDefault);
  const picker = states.length > 1;
  return (
    <section className="h-full overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 p-4 sm:p-6">
        <h2 className="text-lg font-semibold">Foundry preview</h2>
        {error && (
          <p role="status" className="text-ui text-muted-foreground">
            {error} Reconnecting automatically.
          </p>
        )}
        {picker && (
          <Field>
            <FieldLabel htmlFor="preview-workspace">Workspace</FieldLabel>
            <Select
              value={chosen?.workspace.owner}
              onValueChange={(value) => setSelection({ projectId, owner: value })}
            >
              <SelectTrigger id="preview-workspace" className="w-full">
                {/* The trigger names the workspace; its status is shown once, below. */}
                <SelectValue>
                  <span className="min-w-0 truncate">{chosen?.label}</span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent position="popper">
                {states.map((s) => (
                  <SelectItem key={s.workspace.owner} value={s.workspace.owner}>
                    <span className="min-w-0 truncate">{s.label}</span>
                    <span className="shrink-0 text-ui-xs text-muted-foreground">
                      {s.isDefault ? "Default · " : ""}
                      {s.status}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        {chosen ? (
          <>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
                {!picker && <strong className="min-w-0 break-words">{chosen.label}</strong>}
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
              key={`${projectId}:${chosen.workspace.owner}`}
              board={chosen.workspace}
              projectId={projectId}
              onChange={setItems}
            />
          </>
        ) : (
          <p className="flex items-center gap-2 text-ui text-muted-foreground">
            {items ? (
              "No managed workspace yet. The preview appears here when the project bot starts one."
            ) : (
              <>
                <Spinner className="size-3.5" />
                Loading workspace…
              </>
            )}
          </p>
        )}
      </div>
    </section>
  );
}

function PreviewDetails({
  board,
  projectId,
  onChange,
}: {
  board: Workspace;
  projectId: string;
  onChange: (b: Workspace[]) => void;
}) {
  const p = board.preview,
    current = p?.current;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const approvable = Boolean(current && !p?.pending && (current.whole || current.ids.length));
  /** The user's explicit review decision is the one write this surface makes. */
  async function approve(snapshot: string) {
    setBusy(true);
    setError("");
    try {
      const r = await post<Inventory>("/api/project-work/preview", {
        projectId,
        owner: board.owner,
        action: "approve-preview",
        revision: board.revision,
        previewVersion: p?.version ?? 0,
        snapshot,
      });
      onChange(r.workspaces);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approval was not recorded.");
    } finally {
      setBusy(false);
    }
  }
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
                        : waiting || !included
                          ? "warning"
                          : "success"
                    }
                  >
                    {waiting?.reason
                      ? "Not added"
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
      {current && (p?.approved || approvable) && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-4 text-ui">
          {p?.approved ? (
            <Badge variant="success">You approved this preview</Badge>
          ) : (
            <>
              <span className="min-w-0 flex-1 text-muted-foreground">
                Approve after checking the running app.
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void approve(current.snapshot)}
              >
                {busy && <Spinner data-icon="inline-start" className="size-3.5" />}
                Approve this preview
              </Button>
            </>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="break-words text-ui text-destructive">
          {error}
        </p>
      )}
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
  const { items, error } = useWorkspaceInventory(projectId);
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
  if (!chosen) return null;
  const others = states.filter((s) => !s.isDefault);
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
          Also {plural(others.length, "other workspace")}
          {others.some((s) => s.duplicate) ? ", including older copies" : ""}.
        </p>
      )}
      {error && (
        <p className="text-ui-xs text-muted-foreground">Reconnecting. Showing the last state.</p>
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
