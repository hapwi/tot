import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationRequests } from "../../web/src/components/chat/requests-band.tsx";
import { WorkbenchPanel } from "../../web/src/components/workbench/workbench-panel";
import { WorkspacePreview, WorkspacePreviewSummary } from "../../web/src/components/workbench/workspace-preview";
import { DirectComposer } from "../../web/src/components/chat/composer";
import { BackgroundActivity } from "../../web/src/components/chat/background-activity";
import { TotTurn } from "../../web/src/components/chat/turn";
import { ThreadConversationProvider } from "../../web/src/components/chat/chat-context";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { ChatSession } from "../../web/src/lib/chat/session.ts";
import { LocalNavigationContext } from "../../web/src/lib/local-navigation.ts";
import { nativeProjection, nativeRun } from "../fixtures/native-projection.ts";
import "../../web/src/index.css";

const projectRoom = new URLSearchParams(location.search).has("project-room");
const workspaceActivity = new URLSearchParams(location.search).has("workspace-activity");

// Workspace activity runs without Playwright routing, so the page answers its own host calls.
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const workspacePersonas = {
  personas: [],
  projectBots: [
    { id: "solo", name: "Solo", projectBot: true, projectId: "solo", description: "", icon: null,
      threadId: "solo-bot", threads: [{ threadId: "solo-bot", working: true }], teams: [] },
    {
      // Live owner + running contributor + ready handoff; settled, empty and stale boards hide.
      id: "project-bot-calendar",
      name: "Calendar Studio",
      description: "",
      icon: null,
      projectBot: true,
      projectId: "calendar",
      threadId: "calendar-bot",
      threads: [{ threadId: "calendar-bot", waitingForWorkers: true }],
      hasWorkspacePreview: true,
      teams: [
        {
          owner: "calendar-owner",
          title: "Refresh reminder copy",
          revision: 4,
          ownerRun: { status: "running", activeRunId: "owner-run", title: "Coordinate reminder copy" },
          assignments: [
            {
              id: "copy",
              title: "Rewrite reminder copy",
              status: "editing",
              provider: "claudeAgent",
              threadId: "copy-worker",
              run: { status: "running", activeRunId: "copy-run" },
              files: [{ path: "web/src/components/reminders/very-long-reminder-copy.tsx", edits: 2 }],
            },
            {
              id: "tests",
              title: "Test reminders",
              status: "ready",
              provider: "codex",
              threadId: "test-worker",
              files: [{ path: "test/reminders.test.ts", edits: 1 }],
            },
            {
              id: "old",
              title: "Old migration",
              status: "integrated",
              threadId: "old-worker",
              files: [],
            },
          ],
        },
        {
          owner: "calendar-sync",
          title: "Calendar sync",
          revision: 2,
          ownerRun: { status: "waiting", title: "Coordinate sync" },
          assignments: [
            { id: "new", title: "Add calendar picker", status: "assigned", files: [] },
            { id: "wait", title: "Check timezone", status: "assigned", threadId: "timezone",
              run: { status: "waiting", attention: "question" }, files: [] },
            { id: "done", title: "Read sync settings", status: "editing", threadId: "settings",
              run: { status: "completed" }, files: [] },
            { id: "failed", title: "Run sync checks", status: "editing", threadId: "checks",
              run: { status: "failed" }, files: [] },
            { id: "unknown", title: "Inspect calendar cache", status: "assigned", threadId: "cache",
              run: { status: "unknown" }, files: [] },
          ],
        },
        { owner: "calendar-abandoned", title: "Abandoned spike", revision: 1, assignments: [] },
        {
          owner: "calendar-holiday",
          title: "Holiday theme",
          revision: 2,
          assignments: [
            { id: "theme", title: "Theme", status: "editing", threadId: "ghost-worker", files: [] },
          ],
        },
      ],
    },
    {
      // Idle: every assignment settled and only a running preview remains.
      id: "project-bot-notes",
      name: "Notes Studio",
      description: "",
      icon: null,
      projectBot: true,
      projectId: "notes",
      threadId: "notes-bot",
      threads: [{ threadId: "notes-bot" }],
      hasWorkspacePreview: true,
      workspacePreviewActivity: [{ owner: "notes-owner", title: "Tag search", state: "running" }],
      teams: [
        {
          owner: "notes-owner",
          title: "Tag search",
          revision: 6,
          assignments: [
            { id: "tags", title: "Index tags", status: "integrated", threadId: "tag-worker", files: [] },
          ],
        },
      ],
    },
    {
      // A preview that needs the user is actionable on its own.
      id: "project-bot-atlas",
      name: "Atlas",
      description: "",
      icon: null,
      projectBot: true,
      projectId: "atlas",
      threadId: "atlas-bot",
      threads: [{ threadId: "atlas-bot" }],
      workspacePreviewActivity: [
        { owner: "atlas-owner", title: "Onboarding flow", state: "needs-recovery" },
      ],
      teams: [],
    },
    {
      // Stale: an open assignment whose worker no longer runs.
      id: "project-bot-billing",
      name: "Billing",
      description: "",
      icon: null,
      projectBot: true,
      projectId: "billing",
      threadId: "billing-bot",
      threads: [{ threadId: "billing-bot" }],
      teams: [
        {
          owner: "billing-owner",
          title: "Invoice export",
          revision: 2,
          assignments: [
            { id: "csv", title: "CSV export", status: "editing", threadId: "billing-worker", files: [] },
          ],
        },
      ],
    },
  ],
};
const latestPreview = {
  owner: "atlas-owner", title: "Onboarding flow", workspaceRef: "a170bbee", revision: 7,
  assignments: [{ id: "current-welcome", title: "Review the new welcome screen" }],
  commands: [], services: [], server: null,
  preview: { version: 17, current: { whole: true, ids: [], snapshot: "atlas-snapshot" } },
};
const earlierPreview = {
  ...latestPreview,
  owner: "atlas-earlier-owner", workspaceRef: "a160cafe", revision: 6,
  assignments: [{ id: "earlier-welcome", title: "Review the original welcome screen" }],
  preview: { version: 16, current: { whole: true, ids: [], snapshot: "atlas-earlier-snapshot" } },
};
const addedPreview = {
  ...latestPreview,
  owner: "atlas-added-owner", workspaceRef: "a180dead", revision: 8,
  assignments: [],
  preview: { version: 18, current: { whole: true, ids: [], snapshot: "atlas-added-snapshot" } },
};
// One current workspace with a running app and a long record of finished ones.
const archivePreviews = [
  {
    ...latestPreview,
    owner: "archive-current", title: "Search filters", workspaceRef: "b1000000", revision: 21,
    assignments: [
      { id: "filters", title: "Add a date filter" },
      { id: "sort", title: "Sort results by relevance" },
    ],
    commands: [{ id: "web", name: "Web app" }],
    services: [{
      name: "web", state: "running", url: "http://127.0.0.1:4100/", command: "bun run dev",
      output: "Local: http://127.0.0.1:4100/\nready in 412 ms\n", exit: null,
    }],
    preview: { version: 21, current: { whole: false, ids: ["filters"], snapshot: "archive-snapshot" } },
  },
  ...Array.from({ length: 20 }, (_, index) => ({
    ...latestPreview,
    owner: `archive-${index}`, title: `Search filters draft ${20 - index}`,
    workspaceRef: `b0${String(index).padStart(6, "0")}`, revision: 20 - index, reviewed: true,
    assignments: [],
    preview: { version: 20 - index, current: { whole: true, ids: [], snapshot: `archive-${index}` } },
  })),
];
let previewLists = 0;
let previewWrites = 0;
let releasePreviewList: (() => void) | undefined;
let releasePreviewRefresh: (() => void) | undefined;

if (workspaceActivity) {
  const hostFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      location.href,
    );
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
      return hostFetch(input, init);
    if (url.pathname === "/api/project-work/preview") {
      const request = JSON.parse(String(init?.body));
      if (request.projectId === "archive" && request.action === "list")
        return Response.json({ workspaces: archivePreviews });
      if (init?.method === "POST" && request.projectId === "atlas") {
        if (request.action === "list") {
          previewLists++;
          if (previewLists === 1) {
            await new Promise<void>((resolve) => { releasePreviewList = resolve; });
            init.signal?.throwIfAborted();
            return Response.json({ workspaces: [latestPreview, earlierPreview] });
          }
          if (previewLists === 2)
            await new Promise<void>((resolve) => { releasePreviewRefresh = resolve; });
          init.signal?.throwIfAborted();
          return Response.json({ workspaces: [
            latestPreview, addedPreview, {
              ...earlierPreview,
              preview: { ...earlierPreview.preview, version: earlierPreview.preview.version + 1 },
            },
          ] });
        }
        previewWrites++;
      }
      return Response.json({ error: "Unexpected fixture preview request" }, { status: 400 });
    }
    const body =
      url.pathname === "/api/act-as"
        ? workspacePersonas
        : { personas: [], entries: [], workspaces: [] };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
}

const projection = () =>
  nativeProjection({
    runs: new URLSearchParams(location.search).has("active")
      ? [nativeRun("run", "thread", "running")]
      : projectRoom
        ? [nativeRun("last-run", "thread", "completed")]
        : [],
  });
const rpc = {
  request: async (tag: string) => {
    if (tag === "attachments.createUploadUrl")
      return {
        attachmentId: "fixture-image",
        relativeUrl: "/api/fixture-upload",
        expiresAt: Date.now() + 60000,
      };
    if (tag === "assets.createUrl")
      return { relativeUrl: "/api/fixture-image.png", expiresAt: Date.now() + 60000 };
    if (tag === "orchestration.getThreadProjection") return projection();
    throw Error(`Unexpected fixture RPC ${tag}`);
  },
  subscribe: (_tag: string, _input: unknown, item: (value: unknown) => void) => {
    queueMicrotask(() => {
      item({ kind: "snapshot", snapshotSequence: 42, projection: projection() });
      item({ kind: "synchronized" });
    });
    return { done: new Promise(() => {}), cancel() {} };
  },
  reset() {},
  close() {},
};
const session = new ChatSession("fixture", "thread", rpc as never, localStorage);
session.thread.start();
const shell = new TotStore();
const projectBot = {
  environmentId: "fixture",
  threadId: "project-bot-thread",
  title: "Calendar Studio",
  projectId: "calendar",
  projectTitle: "Calendar Studio",
  status: "waiting",
  ownedByTot: true,
  parentThreadId: null,
  runId: "project-bot-run",
};
const calendarBot = { ...projectBot, threadId: "calendar-bot", runId: "calendar-bot-run" };
const workspaceAgents = [
  calendarBot,
  {
    ...calendarBot,
    threadId: "calendar-owner",
    parentThreadId: "calendar-bot",
    runId: "owner-run",
    title: "Coordinate reminder copy",
    driverKind: "codex",
    status: "running",
    startedAt: minutesAgo(6),
  },
  {
    ...calendarBot,
    threadId: "copy-worker",
    parentThreadId: "calendar-owner",
    runId: "copy-run",
    title: "Rewrite reminder copy",
    driverKind: "claudeAgent",
    model: "claude-opus-5-5",
    reasoning: { effort: "medium", label: "Medium" },
    status: "running",
    startedAt: minutesAgo(3),
  },
];
Object.assign(shell.getState(), {
  loaded: true,
  ...(projectRoom
    ? {
        agents: {
          paused: [],
          agents: [
            projectBot,
            {
              ...projectBot,
              threadId: "review-worker",
              parentThreadId: projectBot.threadId,
              runId: "review-run",
              title: "Review notification copy",
              attention: "approval",
            },
            {
              ...projectBot,
              threadId: "test-worker",
              parentThreadId: projectBot.threadId,
              runId: "test-run",
              title: "Test reminders",
              model: "claude-opus-5-5",
              reasoning: { effort: "medium", label: "Medium" },
              status: "running",
            },
          ],
        },
      }
    : workspaceActivity
      ? { agents: { paused: [], agents: workspaceAgents } }
      : {}),
  meta: {
    ...(projectRoom
      ? { coordinator: { promptSuggestion: { runId: "last-run", text: "A suggestion for Tot" } } }
      : {}),
    browserSignIns: new URLSearchParams(location.search).has("sign-in")
      ? [{ id: "fixture-login", origin: "https://sign-in.example", title: "Calendar worker", kind: "password", username: true }]
      : [],
    selection: {
      providerTitle: "Codex",
      modelTitle: "GPT-6.1 Terra",
      providerId: "fixture-provider",
      modelId: "fixture-model",
      runtimeMode: "approval-required",
    },
    discovery: {
      providers: [
        {
          providerInstanceId: "fixture-provider",
          driverKind: "codex",
          canRunChildTask: true,
          models: [
            {
              id: "fixture-model",
              label: "GPT-6.1 Terra",
              options: [
                {
                  id: "effort",
                  label: "Reasoning",
                  type: "select",
                  options: [{ id: "high", label: "High" }],
                },
              ],
            },
          ],
        },
      ],
      projects: new URLSearchParams(location.search).has("recipients")
        ? [
            { id: "calendar", title: "Calendar Studio", faviconPath: "public/favicon.png" },
            { id: "notes", title: "Notes Studio" },
          ]
        : [],
    },
    workSummary: {
      items: [
        {
          id: "task",
          title: "Refine Tot composer",
          state: "working",
          project: "Tot",
          updatedAt: new Date().toISOString(),
        },
      ],
    },
  },
});

let openedThread = "";
let openFixture: (value: string) => void = () => {};
/** Self-checks for `check-prompt-workbench.ts --workspace-activity`, read back over CDP. */
async function checkWorkspaceActivity() {
  const passed: string[] = [];
  const failures: string[] = [];
  const runtimeErrors: string[] = [];
  const describeError = (error: unknown) => error instanceof Error ? error.stack ?? error.message : String(error);
  const onError = (event: ErrorEvent) => runtimeErrors.push(describeError(event.error ?? event.message));
  const onRejection = (event: PromiseRejectionEvent) => runtimeErrors.push(describeError(event.reason));
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  const check = (ok: unknown, name: string) => (ok ? passed : failures).push(name);
  const until = async <T,>(read: () => T | null | undefined | false, what: string) => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const card = (name: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="View ${name} activity"]`);
  const popover = (name: string) =>
    document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${name} activity"]`);
  const rowText = (row: Element) => row.textContent?.replace(/\s+/g, " ").trim() ?? "";
  try {
    await until(() => card("Calendar Studio") && !card("Calendar Studio")!.disabled, "Calendar card");
    await until(() => card("Atlas") && !card("Atlas")!.disabled, "Atlas card");
    check(!card("Notes Studio"), "an idle project with only a running preview has no card");
    check(!card("Billing"), "a board whose worker stopped has no card");
    check(
      document.querySelectorAll('[data-slot="tot-working-card"]').length === 3,
      "only the three projects with genuine work show cards",
    );

    card("Solo")!.click();
    const solo = await until(() => popover("Solo"), "single-row card");
    await new Promise(done => setTimeout(done, 250));
    const outer = solo.getBoundingClientRect();
    const inner = solo.querySelector("button")!.getBoundingClientRect();
    check(Math.abs((inner.top - outer.top) - (outer.bottom - inner.bottom)) <= 1,
      "single project row has even vertical padding");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !popover("Solo"), "single-row card dismissed");
    card("Calendar Studio")!.click();
    const calendar = await until(() => popover("Calendar Studio"), "Calendar popover");
    const text = calendar.textContent ?? "";
    const first = calendar.querySelector("button");
    check(first && /Project bot/.test(rowText(first)), "the project bot leads the card");
    const workspace = calendar.querySelector('section[aria-label="Refresh reminder copy workspace"]');
    check(workspace?.querySelector("h3")?.textContent === "Refresh reminder copy", "named workspace heading");
    const rows = [...(workspace?.querySelectorAll("button:not([aria-label])") ?? [])].map(rowText);
    check(
      rows.length === 3 &&
        rows[0]!.startsWith("Coordinate reminder copy") &&
        /Working/.test(rows[0]!) &&
        rows[1]!.startsWith("Rewrite reminder copy") &&
        /Working · claude-opus-5-5 · medium/.test(rows[1]!) &&
        rows[2]!.startsWith("Test reminders") &&
        /Ready for review/.test(rows[2]!),
      `owner first, then contributors with native state: ${JSON.stringify(rows)}`,
    );
    check(
      text.split("Rewrite reminder copy").length === 2,
      "a worker appears once, only beneath its workspace",
    );
    check(
      !/Old migration|Abandoned spike|Holiday theme|Theme|\.tsx|\.ts\b/.test(text),
      "settled, empty and stale boards and file inventories stay out of the card",
    );
    check(
      calendar.querySelector('button[aria-label="Pause Rewrite reminder copy"]'),
      "native pause control is kept",
    );
    const sync = calendar.querySelector('section[aria-label="Calendar sync workspace"]');
    const syncRows = [...(sync?.querySelectorAll("button:not([aria-label])") ?? [])].map(rowText);
    for (const [title, status] of [
      ["Coordinate sync", "Waiting"], ["Add calendar picker", "Assigned"],
      ["Check timezone", "Needs your answer"], ["Read sync settings", "Worker finished"],
      ["Run sync checks", "Worker failed"], ["Inspect calendar cache", "Status unknown"],
    ]) check(syncRows.some((row) => row.includes(title) && row.includes(status)), `${title} shows ${status}`);
    check(workspace?.querySelectorAll('[data-slot="spinner"]').length === 2 &&
      sync?.querySelectorAll('[data-slot="spinner"]').length === 0, "only native running rows spin");
    check(text.includes("Open workspace preview") && !text.includes("Loading preview"),
      "available preview is a link");
    const label = card("Calendar Studio")!.textContent ?? "";
    check(
      /Needs your answer/.test(label),
      `card label describes live work: ${label}`,
    );
    [...(workspace?.querySelectorAll("button") ?? [])]
      .find((button) => rowText(button).startsWith("Rewrite reminder copy"))
      ?.click();
    await until(() => openedThread === "fixture:copy-worker", "worker thread to open");
    check(true, "a workspace row opens its native worker thread");

    card("Atlas")!.click();
    const atlas = await until(() => popover("Atlas"), "Atlas popover");
    check(/Onboarding flow/.test(atlas.textContent ?? ""), "preview workspace keeps its name");
    check(/Preview needs recovery/.test(atlas.textContent ?? ""), "preview recovery is actionable");
    check(/Preview needs recovery/.test(card("Atlas")!.textContent ?? ""), "card names the action");
    [...atlas.querySelectorAll("button")].find((button) => rowText(button).includes("Preview needs recovery"))?.click();
    await until(() => openedThread === "preview:atlas", "recovery preview to open");

    const view = () => document.querySelector<HTMLElement>("[data-preview-view]");
    const summary = () => document.querySelector<HTMLElement>("[data-preview-summary]");
    const showsStatus = (status: string) => [view(), summary()].every((surface) =>
      [...(surface?.querySelectorAll('[data-slot="badge"]') ?? [])].some((badge) => rowText(badge) === status));
    const picker = () => view()?.querySelector<HTMLButtonElement>('button[role="combobox"]');
    const history = () => view()?.querySelector('[aria-label="Workspace history"]');
    const historyToggle = () => history()?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    const historicChoices = () =>
      [...(history()?.querySelectorAll<HTMLButtonElement>('button[aria-pressed]') ?? [])];
    // A workspace reads as its name plus "Preview N"; the short reference only tells same-named ones apart.
    const describes = (element: Element | null | undefined, [version, ref]: readonly string[]) => {
      const text = rowText(element ?? document.createElement("i"));
      return text.includes("Onboarding flow") && text.includes(version!) && text.includes(ref!);
    };
    const header = () => view()?.querySelector("[data-workspace-header]");
    const selected = (label: readonly string[], detail: string) =>
      describes(header(), label) &&
      view()?.querySelector('[aria-label="In this preview"]')?.textContent?.includes(detail);
    const latestLabel = ["Preview 17", "a170bbee"] as const;
    const earlierLabel = ["Preview 16", "a160cafe"] as const;
    const refreshedLabel = ["Preview 17", "a160cafe"] as const;
    const addedLabel = ["Preview 18", "a180dead"] as const;
    const earlierDetail = "Review the original welcome screen";
    const release = await until(() => releasePreviewList, "first Atlas preview list");
    // Cross the real five-second poll interval while the first response is outstanding.
    await new Promise((done) => setTimeout(done, 5100));
    check(previewLists === 1 && view()?.textContent?.includes("Loading workspace…") &&
      summary()?.textContent?.includes("Loading preview…"),
      "view and summary share one pending list across the poll interval");
    release();
    await until(() => showsStatus("App not running"), "first list in both preview surfaces");
    check(previewLists === 1 && [view(), summary()].every((surface) =>
      surface?.textContent?.includes("Onboarding flow")), "one delayed list populates both preview surfaces");

    check(!picker() && selected(latestLabel, "Review the new welcome screen"),
      "one active workspace opens directly without a picker");
    check(rowText(historyToggle()!) === "Earlier workspaces (1)" && historicChoices().length === 0,
      "older workspaces stay out of the active preview");
    check(header()?.querySelector("h2")?.textContent === "Onboarding flow" &&
      !header()?.querySelector("h2")?.textContent?.includes("a170bbee"),
      "the workspace heading is its name, without the technical reference");
    historyToggle()!.click();
    const earlierOption = await until(() => historicChoices().find((button) => describes(button, earlierLabel)),
      "earlier workspace to appear in history");
    earlierOption.click();
    await until(() => selected(earlierLabel, earlierDetail), "history selection to open Preview 16 details");
    check(previewWrites === 0 && !view()?.textContent?.includes("Approve this preview") &&
      /read-only/.test(view()?.querySelector('[role="note"]')?.textContent ?? ""),
      "workspace history is read-only and says so");
    const refresh = await until(() => releasePreviewRefresh, "healthy background workspace refresh");
    check(!view()?.textContent?.includes("Showing the last workspace state") &&
      !summary()?.textContent?.includes("Showing the last workspace state") &&
      selected(earlierLabel, earlierDetail), "a healthy refresh does not shift or hide the last view");
    refresh();
    await until(() => selected(refreshedLabel, earlierDetail), "the chosen workspace to refresh in place");
    check(historicChoices().some((button) => describes(button, addedLabel)) && previewWrites === 0,
      "preview picker keeps stable labels and selection");

    document.querySelector<HTMLButtonElement>("[data-close-preview]")!.click();
    await until(() => !view() && !summary(), "both preview subscribers to unmount");
    card("Atlas")!.click();
    const atlasAgain = await until(() => popover("Atlas"), "Atlas popover again");
    [...atlasAgain.querySelectorAll("button")].find((button) => rowText(button).includes("Preview needs recovery"))?.click();
    await until(() => view() && summary(), "preview surfaces to remount");
    check(rowText(summary()!.querySelector('[data-slot="badge"]')!) === "App not running" &&
      rowText(header()!.querySelector('[data-slot="badge"]')!) === "Read-only" && previewLists === 2 &&
      selected(refreshedLabel, earlierDetail) && historicChoices().length === 2,
      "reopening remembers the selected workspace and history");
    document.querySelector<HTMLButtonElement>("[data-close-preview]")!.click();

    // A busy project: current work leads with a plain next step; a long history stays short.
    await until(() => !view(), "Atlas preview to close");
    openFixture("preview:archive");
    await until(() => header()?.querySelector("h2")?.textContent === "Search filters", "archive workspace");
    const nextStep = view()?.querySelector("[data-next-step]");
    check(rowText(nextStep!).startsWith("Open the app to try what is included") &&
      [...(nextStep?.querySelectorAll("button") ?? [])].some((button) => rowText(button) === "Open running app"),
      "current work leads with an actionable next step");
    check(rowText(view()!.querySelector('[aria-label="In this preview"] h3')!) === "1 of 2 changes included2",
      "changes summarise like pull request checks");
    check(rowText(historyToggle()!) === "Earlier workspaces (20)" && historicChoices().length === 0 &&
      !historyToggle()!.hasAttribute("aria-controls"),
      "a long history starts collapsed without a dangling control reference");
    historyToggle()!.click();
    await until(() => historicChoices().length === 8, "first page of history");
    const controls = historyToggle()!.getAttribute("aria-controls");
    check(controls && document.getElementById(controls)?.contains(historicChoices()[0]!),
      "the history toggle controls the visible list");
    const historyButton = (label: string) =>
      [...(history()?.querySelectorAll<HTMLButtonElement>("button:not([aria-pressed])") ?? [])]
        .find((button) => rowText(button) === label);
    check(/Showing 8 of 20/.test(rowText(history()!)), "history says how much is shown");
    historyButton("Show 8 more")!.click();
    await until(() => historicChoices().length === 16, "second page of history");
    historyButton("Show 4 more")!.click();
    await until(() => historicChoices().length === 20 && !historyButton("Show 4 more"), "whole history");
    historicChoices()[11]!.click();
    await until(() => header()?.querySelector("h2")?.textContent === "Search filters draft 9", "older record");
    check(historicChoices()[11]!.getAttribute("aria-current") === "true" &&
      !view()?.querySelector("[data-next-step]"), "an old record is marked current and offers no next step");
    historyButton("Show fewer")!.click();
    await until(() => historicChoices().length === 12, "shorter history");
    check(historicChoices().at(-1)?.getAttribute("aria-current") === "true",
      "showing fewer keeps the viewed record in the list");
    historicChoices()[11]!.click();
    await until(() => header()?.querySelector("h2")?.textContent === "Search filters", "back to current work");
    const terminal = view()?.querySelector<HTMLButtonElement>('[aria-label="Terminals"] button[aria-expanded]');
    check(terminal?.getAttribute("aria-expanded") === "true" &&
      document.getElementById(terminal.getAttribute("aria-controls")!)?.tagName === "PRE",
      "terminal output is open and labelled");
    terminal!.click();
    await until(() => terminal!.getAttribute("aria-expanded") === "false", "terminal to collapse");
    check(!view()?.querySelector('[aria-label="Terminals"] pre'), "a collapsed terminal hides its output");
    check(view()!.scrollWidth <= view()!.clientWidth + 1, "the workspace view has no horizontal overflow");
    document.querySelector<HTMLButtonElement>("[data-close-preview]")!.click();
    localStorage.removeItem("tot:foundry-workspace:v1");

    // Leave the main card open for screenshots.
    card("Calendar Studio")!.click();
    const reopened = await until(() => popover("Calendar Studio"), "Calendar popover again");
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const bounds = reopened.getBoundingClientRect();
    check(bounds.width > 0 && bounds.left >= -1 && bounds.right <= innerWidth + 1 &&
      bounds.top >= -1 && bounds.bottom <= innerHeight + 1 && reopened.scrollWidth <= reopened.clientWidth + 1,
      "popover stays within the viewport without horizontal overflow");
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
  window.removeEventListener("error", onError);
  window.removeEventListener("unhandledrejection", onRejection);
  failures.push(...runtimeErrors);
  (window as { __workspaceActivity?: unknown }).__workspaceActivity = {
    width: innerWidth, passed, failures,
    diagnostics: {
      openedThread, online: navigator.onLine, visibility: document.visibilityState,
      view: document.querySelector("[data-preview-view]")?.textContent ?? null,
      summary: document.querySelector("[data-preview-summary]")?.textContent ?? null,
      previewLists, previewWrites, runtimeErrors,
    },
  };
}

function WorkspaceActivityFixture() {
  const [opened, setOpened] = useState("");
  const previewProject = opened.startsWith("preview:") ? opened.slice("preview:".length) : "";
  const open = (value: string) => {
    openedThread = value;
    setOpened(value);
  };
  openFixture = open;
  return (
    <div className="tot-viewport flex bg-background">
      <main className="tot-conversation-pane relative flex min-w-0 flex-1 flex-col">
        <div className="tot-composer-dock absolute inset-x-0 bottom-0 px-3 pb-5 sm:px-6">
          <div className="tot-composer-shell mx-auto flex w-full max-w-[46rem] flex-col gap-2">
            <LocalNavigationContext.Provider
              value={{
                thread: (threadId, environmentId) => open(`${environmentId}:${threadId}`),
                workspacePreview: (projectId: string) => open(`preview:${projectId}`),
                preview: async () => {},
                activity: () => {},
                work: () => {},
                refine: () => {},
              }}
            >
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
                <BackgroundActivity />
              </div>
            </LocalNavigationContext.Provider>
            <div className="tot-composer-tray flex min-h-24 items-center rounded-2xl border bg-card px-4 text-ui-xs text-muted-foreground">
              Composer
            </div>
          </div>
        </div>
        {previewProject && (
          <div className="overflow-auto">
            <button data-close-preview onClick={() => open("")}>Close preview</button>
            <div data-preview-view><WorkspacePreview projectId={previewProject} /></div>
            <div data-preview-summary><WorkspacePreviewSummary projectId={previewProject} /></div>
          </div>
        )}
        <output hidden data-opened-thread={opened} />
      </main>
    </div>
  );
}

function Fixture() {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState("");
  return (
    <div className="tot-viewport flex bg-background">
      <main className="tot-conversation-pane relative flex min-w-0 flex-1 flex-col">
        <header className="absolute inset-x-0 top-[var(--tot-safe-top)] flex items-start justify-end gap-2 px-3 pt-2.5">
          <button className="size-7" data-chat-header-control>
            Settings
          </button>
        </header>
        {new URLSearchParams(location.search).has("recipients") && (
          <div className="mx-auto mt-12 w-full max-w-[46rem] px-8">
            <TotTurn
              mark={{ head: true, lead: false, turn: "calendar", persona: "project-bot-calendar" }}
            >
              <p>Calendar Studio reply</p>
            </TotTurn>
          </div>
        )}
        <div className="tot-composer-dock absolute inset-x-0 bottom-0 px-3 pb-5 sm:px-6">
          <div className="tot-composer-shell mx-auto flex w-full max-w-[46rem] flex-col gap-2">
            {projectRoom && (
              <LocalNavigationContext.Provider
                value={{
                  thread: (threadId, environmentId) => setOpened(`${environmentId}:${threadId}`),
                  preview: async () => {},
                  activity: () => {},
                  work: () => {},
                  refine: () => {},
                }}
              >
                <BackgroundActivity />
              </LocalNavigationContext.Provider>
            )}
            <div className="tot-composer-tray flex min-h-0 flex-col rounded-2xl border bg-card">
              {new URLSearchParams(location.search).has("sign-in") && (
                <ConversationRequests directChat={false} name="Tot" environmentId="fixture"
                  pendingInputs={[]} onChanged={async () => {}} />
              )}
              <DirectComposer
                editorRef={editorRef}
                attachRef={attachRef}
                onSubmitted={() => {}}
                onError={setError}
              />
            </div>
          </div>
        </div>
        <output data-error>{error}</output>
        <output hidden data-opened-thread={opened} />
      </main>
      {!projectRoom && (
        <WorkbenchPanel
          state={{
            open: true,
            activeId: "launcher",
            surfaces: [{ id: "launcher", kind: "launcher" }],
            recent: ["launcher"],
            maximized: false,
            width: 520,
          }}
          dispatch={() => {}}
          overlay={false}
          narrow={false}
          composerInset={0}
          composerHidden={false}
          add={{
            open: () => {},
            newBrowser: () => {},
            desktop: false,
            connected: true,
            filesReason: null,
          }}
          renderSurface={() => <p>Fixture work area</p>}
          onCloseSurface={() => {}}
          onReturnToComposer={() => {}}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <TotStoreContext.Provider value={shell}>
    <PreferencesProvider
      saved={{
        theme: new URLSearchParams(location.search).has("light") ? "light" : "dark",
        motion: false,
      }}
    >
      <TooltipProvider>
        <ThreadConversationProvider session={session}>
          {workspaceActivity ? <WorkspaceActivityFixture /> : <Fixture />}
        </ThreadConversationProvider>
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
if (workspaceActivity) void checkWorkspaceActivity();
