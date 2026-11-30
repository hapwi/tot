/**
 * Project workspace activity, joined with native run state by exact thread id.
 *
 * A workspace (team board) earns a place on its project's activity card only while something in
 * it is genuinely moving or needs a person: its owner or a contributor runs, waits on the user,
 * is paused, an assignment waits for review or integration, or its preview needs recovery.
 * Assignment status never implies a running worker; only native run state does. Settled
 * assignments, empty boards without a live owner, workers whose native run has ended and running
 * previews (an entry point, not a status) never create a card on their own. When the native list
 * cannot be read, open work stays visible as "Status unknown" rather than claiming it runs.
 */

/** Native run evidence for one exact thread in the chat's environment. */
export type NativeRun = {
  status: string;
  activeRunId?: string | null;
  attention?: "approval" | "question" | null;
  paused?: boolean;
  startedAt?: string | null;
  title?: string;
  driverKind?: string | null;
  model?: string | null;
};
export type WorkspaceAssignment = {
  id: string;
  title: string;
  status: string;
  provider?: string;
  threadId?: string;
  detail?: string;
  /** Host-reported native run for `threadId`, when the host knows it. */
  run?: NativeRun | null;
};
export type WorkspaceTeam = {
  /** The native thread that opened and integrates the board. */
  owner: string;
  title: string;
  revision: number;
  assignments: WorkspaceAssignment[];
  /** Host-reported native run for `owner`, when the host knows it. */
  ownerRun?: NativeRun | null;
};
export type WorkspacePreviewActivity = {
  owner: string;
  title: string;
  state: "needs-recovery" | "blocked" | "running";
};
/** What native state reports for one exact thread. */
export type WorkerSignal = {
  status: string;
  runId?: string | null;
  paused?: boolean;
  attention?: "approval" | "question" | null;
  title?: string;
  provider?: string | null;
  model?: string | null;
  startedAt?: string | null;
};
export type WorkspaceTone =
  | "working"
  | "waiting"
  | "queued"
  | "attention"
  | "action"
  | "review"
  | "paused"
  | "unknown"
  | "stale";
export type WorkspaceRow = {
  /** Stable React key within the card. */
  id: string;
  kind: "owner" | "assignment" | "preview";
  runId?: string | null;
  title: string;
  threadId?: string;
  provider?: string;
  model?: string | null;
  tone: WorkspaceTone;
  label: string;
  /** Only a native `running` state spins and counts elapsed time. */
  running?: boolean;
  startedAt?: string | null;
  detail?: string;
};
export type WorkspaceGroup = {
  id: string;
  title: string;
  /** False when the board had no meaningful title and its only row already names it. */
  showTitle: boolean;
  rows: WorkspaceRow[];
  /** A running preview is a place to go, shown as a link rather than a status. */
  preview: boolean;
};

const settled = new Set(["integrated", "withdrawn"]);
const executing = new Set(["queued", "pending", "preparing", "starting", "running", "waiting"]);
/** Tones that justify showing a card; stale rows only appear beside other genuine work. */
const meaningful = new Set<WorkspaceTone>([
  "working",
  "queued",
  "waiting",
  "attention",
  "action",
  "review",
  "paused",
]);
const generic = /^(project )?(workspace|team|board)$/i;

export const attentionText = (attention: "approval" | "question") =>
  attention === "approval" ? "Needs your approval" : "Needs your answer";

/** True while the native run is executing, waiting on the user or paused for resumption. */
export const signalLive = (signal: WorkerSignal | undefined) =>
  Boolean(signal && (executing.has(signal.status) || signal.attention || signal.paused));

function nativeSignal(run: NativeRun | null | undefined, roster?: WorkerSignal): WorkerSignal | undefined {
  if (!run) return roster;
  const sameRun = Boolean(run.activeRunId && run.activeRunId === roster?.runId);
  return {
    status: run.status,
    runId: run.activeRunId,
    paused: run.paused || (sameRun && roster?.paused),
    attention: run.attention ?? (sameRun ? roster?.attention : null),
    title: run.title ?? roster?.title,
    provider: run.driverKind ?? roster?.provider,
    model: run.model ?? roster?.model,
    startedAt: run.startedAt ?? (sameRun ? roster?.startedAt : null),
  };
}

/** A board's own title unless it is a placeholder; then its first open task names it. */
export function workspaceTitle(
  team: Pick<WorkspaceTeam, "title"> & { assignments?: WorkspaceAssignment[] },
  projectName?: string,
) {
  const title = team.title?.trim() ?? "";
  const lower = title.toLowerCase();
  const project = projectName?.trim().toLowerCase();
  const placeholder =
    !title ||
    generic.test(title) ||
    Boolean(project && (lower === project || lower === `${project} workspace`));
  if (!placeholder) return { title, named: true };
  const tasks = team.assignments ?? [];
  const first = tasks.find((task) => !settled.has(task.status)) ?? tasks[0];
  return { title: first?.title || "Workspace", named: false };
}

const endedLabel: Record<string, string> = {
  completed: "Worker finished",
  failed: "Worker failed",
  interrupted: "Worker stopped",
  cancelled: "Worker stopped",
  idle: "Worker not running",
  closed: "Worker finished",
  rolled_back: "Worker stopped",
};

function nativeState(
  signal: WorkerSignal | undefined,
  live: boolean,
  missing: string,
): Pick<WorkspaceRow, "tone" | "label" | "running" | "startedAt"> {
  if (signal?.attention) return { tone: "attention", label: attentionText(signal.attention) };
  if (signal?.paused) return { tone: "paused", label: "Paused" };
  if (signal?.status === "running")
    return { tone: "working", label: "Working", running: true, startedAt: signal.startedAt };
  if (signal?.status === "waiting") return { tone: "waiting", label: "Waiting" };
  if (signal?.status === "queued" || signal?.status === "pending") return { tone: "queued", label: "Queued" };
  if (signal && executing.has(signal.status)) return { tone: "working", label: "Starting" };
  if (signal) return endedLabel[signal.status]
    ? { tone: "stale", label: endedLabel[signal.status]! }
    : { tone: "unknown", label: "Status unknown" };
  if (missing === "Assigned") return { tone: "stale", label: missing };
  return { tone: "unknown", label: live ? "Run status unavailable" : "Status unknown" };
}

const previewLabel = { "needs-recovery": "Preview needs recovery", blocked: "Preview blocked" };

export function workspaceGroups({
  teams,
  previews,
  worker,
  live,
  projectName,
}: {
  teams: readonly WorkspaceTeam[] | undefined;
  previews?: readonly WorkspacePreviewActivity[];
  /** Exact live native thread lookup in this chat's environment; undefined when not listed. */
  worker: (threadId: string, owner?: string) => WorkerSignal | undefined;
  /** False while the native list is unavailable, so missing threads are unknown, not stopped. */
  live: boolean;
  projectName?: string;
}): WorkspaceGroup[] {
  const groups: WorkspaceGroup[] = [];
  const previewFor = new Map((previews ?? []).map((preview) => [preview.owner, preview]));
  const previewRow = (preview: WorkspacePreviewActivity | undefined): WorkspaceRow[] =>
    preview && preview.state !== "running"
      ? [
          {
            id: `preview:${preview.owner}`,
            kind: "preview",
            title: "Preview",
            tone: "action",
            label: previewLabel[preview.state],
          },
        ]
      : [];
  const push = (
    id: string,
    titled: { title: string; named: boolean },
    rows: WorkspaceRow[],
    preview: WorkspacePreviewActivity | undefined,
  ) => {
    if (!rows.length) return;
    groups.push({
      id,
      title: titled.title,
      showTitle: titled.named || rows.length > 1 || rows[0]!.title !== titled.title,
      rows,
      preview: preview?.state === "running",
    });
  };
  for (const team of teams ?? []) {
    const rows: WorkspaceRow[] = [];
    const ownerId = team.owner;
    const owner = nativeSignal(team.ownerRun, worker(ownerId));
    const ownerLive = signalLive(owner);
    // The request that opened the board leads its workspace while that native run is live.
    if (owner && ownerLive) {
      rows.push({
        id: `owner:${team.owner}`,
        kind: "owner",
        title: owner.title || "Integration",
        threadId: ownerId,
        runId: owner.runId,
        provider: owner.provider ?? undefined,
        ...(owner.model ? { model: owner.model } : {}),
        ...nativeState(owner, live, "Not running"),
      });
    }
    for (const task of team.assignments) {
      if (settled.has(task.status)) continue;
      const signal = nativeSignal(task.run, task.threadId ? worker(task.threadId, team.owner) : undefined);
      const base = {
        id: `task:${team.owner}:${task.id}`,
        kind: "assignment" as const,
        title: task.title,
        threadId: task.threadId,
        runId: signal?.runId,
        provider: signal?.provider ?? task.provider ?? undefined,
        ...(signal?.model ? { model: signal.model } : {}),
        detail: task.detail,
      };
      if ((task.status === "ready" || task.status === "applying") && !signalLive(signal)) {
        // The contributor settled; review and integration now wait on the owner.
        const integrating = task.status === "applying" && owner?.status === "running" &&
          !owner.attention && !owner.paused;
        rows.push({
          ...base,
          tone: integrating ? "working" : "review",
          label: task.status === "ready" ? "Ready for review" :
            integrating ? "Integrating" : "Integration needs review",
        });
        continue;
      }
      rows.push({
        ...base,
        ...nativeState(signal, live, task.threadId ? "Worker not running" : "Assigned"),
      });
    }
    const preview = previewFor.get(team.owner);
    previewFor.delete(team.owner);
    rows.push(...previewRow(preview));
    push(team.owner, workspaceTitle(team, projectName), rows, preview);
  }
  // A preview whose board has no open team still names its own workspace.
  for (const preview of previewFor.values())
    push(
      `preview:${preview.owner}`,
      workspaceTitle(preview, projectName),
      previewRow(preview),
      preview,
    );
  // Workspaces holding only stale rows are history, not activity; a running preview stays an
  // entry point the card links to when other work keeps it open.
  const visible = groups.filter((group) => group.rows.some((row) => meaningful.has(row.tone)));
  const displayed = new Map<string, WorkspaceRow>();
  for (const group of visible) {
    for (const row of group.rows) {
      if (!row.threadId) continue;
      const previous = displayed.get(row.threadId);
      if (!previous || (!meaningful.has(previous.tone) && meaningful.has(row.tone)))
        displayed.set(row.threadId, row);
    }
  }
  return visible.flatMap((group) => {
    const rows = group.rows.filter((row) => !row.threadId || displayed.get(row.threadId) === row);
    return rows.some((row) => meaningful.has(row.tone)) ? [{ ...group, rows }] : [];
  });
}

/** Every native thread a workspace shows, so generic worker rows never repeat it. */
export const workspaceThreads = (groups: readonly WorkspaceGroup[]) =>
  new Set(groups.flatMap((group) => group.rows.flatMap((row) => row.threadId ?? [])));

export type WorkspaceSummary = {
  label: string;
  /** Someone is executing right now. */
  working: boolean;
  /** The user must approve, answer or recover something. */
  attention: boolean;
};

const plural = (count: number, one: string, many: string) =>
  count === 1 ? `1 ${one}` : `${count} ${many}`;

/** The card caption for workspace state, or null when nothing justifies a card. */
export function workspaceSummary(groups: readonly WorkspaceGroup[]): WorkspaceSummary | null {
  const rows = groups.flatMap((group) => group.rows);
  const count = (tone: WorkspaceTone) => rows.filter((row) => row.tone === tone).length;
  const needs = rows.filter((row) => row.tone === "attention" || row.tone === "action");
  const working = count("working");
  const review = count("review");
  const paused = count("paused");
  const queued = count("queued");
  const waiting = count("waiting");
  const label = needs.length
    ? needs.length === 1
      ? needs[0]!.label
      : `${needs.length} items need you`
    : working
      ? plural(working, "worker active", "workers active")
      : review
        ? review === 1 && rows.some((row) => row.label === "Integration needs review")
          ? "Integration needs review"
          : plural(review, "assignment ready for review", "assignments ready for review")
        : paused
          ? plural(paused, "worker paused", "workers paused")
          : waiting ? plural(waiting, "worker waiting", "workers waiting")
            : queued ? plural(queued, "worker queued", "workers queued") : null;
  return label ? { label, working: working > 0, attention: needs.length > 0 } : null;
}
