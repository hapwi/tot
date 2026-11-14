import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { TasksMenu, useTaskDetail } from "../../web/src/components/work-summary";
import { TaskDetail } from "../../web/src/components/task-detail";
import { PreferencesProvider } from "../../web/src/components/preferences";
import { TooltipProvider } from "../../web/src/components/ui/tooltip";
import { LocalNavigationContext } from "../../web/src/lib/local-navigation";
import { TotStore, TotStoreContext } from "../../web/src/state/tot-store";
import { Button } from "../../web/src/components/ui/button";
import type { WorkSummaryItem } from "../../web/src/lib/api";
import "../../web/src/index.css";

const empty = new URLSearchParams(location.search).has("empty");
const base: WorkSummaryItem = {
  id: "review",
  title: "Fix the note search",
  project: "Juniper Notes",
  projectId: "juniper",
  state: "ready-to-test",
  label: "Ready for review",
  reason: null,
  next: "Try the updated search",
  progress: null,
  asked: "Fix searching for notes containing punctuation.",
  updatedAt: new Date().toISOString(),
  threadId: null,
  workIds: ["review"],
  followUps: 0,
  threads: [],
  pullRequests: [],
  shipments: [],
  remaining: [],
  review: {
    kind: "decision",
    needs: "Should search ignore punctuation?",
    recommendation: "Ignore punctuation so matching stays forgiving.",
  },
  reviewEvidence: [
    {
      id: "result",
      environmentId: "fixture",
      threadId: "worker",
      runId: "run",
      savedAt: new Date().toISOString(),
      freshness: "current",
      heads: { pr: "a".repeat(40) },
      summary:
        "Searching for ‘week-end’ now also finds ‘weekend’. Matching stays case insensitive.",
      changedFiles: ["src/search.ts", "test/search.test.ts"],
      checks: [
        {
          command: "node --test test/search.test.ts",
          result: "passed",
          evidenceItemId: "command",
          verified: true,
        },
        {
          command: "Mobile browser acceptance",
          result: "not-run",
          note: "Needs your device check",
          verified: false,
        },
      ],
      decisions: ["Normalize punctuation before matching"],
      risks: ["Very short queries can match more notes"],
      unfinished: [],
      proofs: [],
    },
  ],
};
base.pullRequests = [
  {
    id: "pr",
    url: "https://example.com/juniper/pull/42",
    repository: "example/juniper",
    number: 42,
    title: "Fix punctuation search",
    state: "open",
    isDraft: false,
    checks: { total: 1, passed: 1, failed: 0, pending: 0 },
    headCommit: "a".repeat(40),
    live: true,
  },
];
const tasks: WorkSummaryItem[] = empty
  ? []
  : [
      {
        ...base,
        id: "input",
        title: "Choose the export format",
        state: "needs-input",
        label: "Needs you",
        review: {
          kind: "decision",
          needs: "Should exports include archived notes?",
          recommendation: "Leave archived notes out by default.",
        },
      },
      {
        ...base,
        id: "working",
        title: "Improve keyboard navigation",
        state: "working",
        label: "Working",
        isWorking: true,
        current: "Checking focus after closing a note",
        review: null,
        reviewEvidence: [],
      },
      base,
      {
        ...base,
        id: "queued",
        title: "Add an offline indicator",
        state: "queued",
        label: "Queued",
        review: null,
        reviewEvidence: [],
      },
      {
        ...base,
        id: "done",
        title: "Restore the empty notes screen",
        state: "done",
        label: "Done",
        review: null,
        reviewEvidence: [],
        finishedAt: "2026-10-01T12:00:00Z",
        result:
          "The empty notes screen now shows **No notes yet**, guidance, and a New note button.\n\nThe existing note creation flow is preserved.",
      },
    ];
if (new URLSearchParams(location.search).has("idle")) {
  tasks.splice(
    0,
    tasks.length,
    {
      ...base,
      id: "result",
      title: "Research already returned",
      state: "checking",
      label: "Preparing result",
    },
    {
      ...base,
      id: "old-queue",
      title: "An earlier unstarted request",
      state: "queued",
      updatedAt: "2026-10-01T12:00:00Z",
    },
    { ...base, id: "held", title: "A paused task", state: "held" },
  );
  for (const item of tasks) {
    item.isWorking = false;
    item.review = null;
    item.reviewEvidence = [];
  }
}
for (const task of tasks) task.workIds = [task.id];
const shell = new TotStore();
Object.assign(shell.getState(), {
  loaded: true,
  meta: {
    workSummary: { items: [...tasks] },
    discovery: { projects: [], providers: [] },
  },
});
let policy = {
  responses: { checks: "react", review: "react", conflict: "react", state: "react" },
  maxReactionsPerDay: 6,
};
const taskReads = { history: 0 };
Reflect.set(window, "taskFixtureReads", taskReads);
window.addEventListener("tot-fixture-complete", () => {
  const index = tasks.findIndex((task) => task.id === "working");
  if (index !== -1)
    tasks[index] = { ...tasks[index]!, state: "done", label: "Done", isWorking: false };
  void shell.refresh();
});
const originalFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    location.origin,
  );
  const respond = (data: unknown) => Promise.resolve(Response.json(data));
  if (url.pathname === "/api/state")
    return respond({
      workSummary: { items: [...tasks] },
      discovery: { projects: [], providers: [] },
      messages: [],
      work: [],
    });
  if (url.pathname === "/api/tasks" && !url.searchParams.has("taskId")) {
    taskReads.history++;
    throw new Error("The Tasks popover must use its live snapshot, not request history.");
  }
  if (url.pathname === "/api/tasks")
    return respond({
      items: url.searchParams.has("taskId")
        ? tasks.filter((task) => task.id === url.searchParams.get("taskId"))
        : tasks,
      next: null,
    });
  if (url.pathname === "/api/tasks/history" && init?.method === "POST") {
    const { taskId } = JSON.parse(String(init.body));
    const cleared = tasks.filter((task) => !taskId || task.id === taskId).map((task) => task.id);
    for (const task of tasks)
      if (cleared.includes(task.id)) task.dismissedAt = new Date().toISOString();
    return respond({ cleared });
  }
  if (url.pathname === "/api/tasks/events") {
    if (init?.method === "POST") policy = JSON.parse(String(init.body)).policy;
    return respond({ taskId: url.searchParams.get("taskId"), policy, observations: [] });
  }
  if (url.pathname === "/api/tasks/review") return respond(base.reviewEvidence);
  if (url.pathname === "/api/routines")
    return respond({
      owner: "tot",
      routines:
        empty || new URLSearchParams(location.search).has("idle")
          ? []
          : [
              {
                id: "morning",
                title: "Morning project briefing",
                prompt: "Summarize active work",
                timeZone: "America/Phoenix",
                schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
                enabled: true,
                nextRunAt: "2026-11-14T16:00:00Z",
                lastRunAt: null,
                lastRunStatus: "never",
                lastError: null,
              },
            ],
    });
  return originalFetch(input, init);
};
function Fixture() {
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pushed, setPushed] = useState(false);
  const { task } = useTaskDetail(selected ?? "");
  useEffect(() => {
    const receive = (event: Event) => setDraft(String((event as CustomEvent).detail));
    window.addEventListener("tot-compose", receive);
    return () => window.removeEventListener("tot-compose", receive);
  }, []);
  return (
    <LocalNavigationContext.Provider
      value={{
        thread() {},
        preview: async () => {},
        activity() {},
        work: setSelected,
        refine() {},
      }}
    >
      <div className="flex h-screen flex-col bg-background text-foreground">
        <header className="flex h-16 shrink-0 items-center justify-between border-b border-border px-5">
          <span className="text-sm text-muted-foreground">Tot · Tasks fixture</span>
          <TasksMenu />
        </header>
        {task ? (
          <div className="min-h-0 flex-1">
            <div className="flex gap-2 p-2">
              <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
                Back to conversation
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPushed(true)}>
                Simulate a new push
              </Button>
            </div>
            <div className="h-[calc(100%-3rem)]">
              <TaskDetail
                task={
                  pushed
                    ? {
                        ...task,
                        pullRequests: task.pullRequests.map((pr) => ({
                          ...pr,
                          headCommit: "b".repeat(40),
                        })),
                      }
                    : task
                }
              />
            </div>
          </div>
        ) : (
          <main className="flex flex-1 flex-col justify-end gap-3 p-5">
            <p className="text-sm text-muted-foreground">
              Fictional task records. No live host or provider connection.
            </p>
            <label className="text-xs text-muted-foreground" htmlFor="draft">
              Task draft
            </label>
            <textarea
              id="draft"
              className="rounded-lg border border-border p-3"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </main>
        )}
      </div>
    </LocalNavigationContext.Provider>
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
        <Fixture />
      </TooltipProvider>
    </PreferencesProvider>
  </TotStoreContext.Provider>,
);
