// Development-only fixture for outcomes, the return catch-up and companion moods. Served by Vite
// dev at /dev/outcomes.html; it is not part of the app bundle, reads no host state and sends nothing.
import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import "../index.css";
import { PreferencesProvider } from "@/components/preferences";
import { Companion } from "@/components/companion";
import { CatchUpPanel, OutcomeCard } from "@/components/task-outcome";
import { Button } from "@/components/ui/button";
import { WorkerUpdateCard } from "@/components/chat/worker-update";
import { BackgroundActivityCards } from "@/components/chat/background-activity";
import { TotStore, TotStoreContext } from "@/state/tot-store";
import { workerUpdate } from "@/lib/chat/worker-update";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { catchUpEntries, taskOutcome, type OutcomeOutput } from "@/lib/outcomes";
import type { CompanionMood } from "@/lib/companion-mood";
import type { PendingInput, WorkSummaryItem } from "@/lib/api";

const at = "2026-10-25T10:00:00.000Z";
const base = (
  input: Partial<WorkSummaryItem> & Pick<WorkSummaryItem, "id" | "title">,
): WorkSummaryItem => ({
  project: "Acme web",
  projectId: "acme-web",
  state: "done",
  label: "Done",
  reason: null,
  next: null,
  progress: null,
  asked: "",
  updatedAt: at,
  finishedAt: at,
  threadId: `${input.id}-worker`,
  workIds: [input.id],
  followUps: 0,
  threads: [
    {
      threadId: `${input.id}-worker`,
      link: `t3-thread://v1/${input.id}-worker`,
      title: input.title,
      status: "completed",
      provider: null,
      model: null,
    },
  ],
  pullRequests: [],
  shipments: [],
  remaining: [],
  ...input,
});

// An empty store: the pills read only presentation state from it.
const activityStore = new TotStore();

// A working project times its run; one waiting on the user keeps its attention dot.
const activityRows = [
  {
    id: "project:acme-web",
    title: "Tot",
    driver: "codex",
    model: null,
    label: "Working in Tot",
    spinning: true,
    attention: false,
    detail: null,
    project: { id: "acme-web", title: "Tot" },
    startedAt: new Date(Date.now() - 3 * 60_000 - 12_000).toISOString(),
  },
  {
    id: "project:billing",
    title: "Billing",
    driver: "codex",
    model: null,
    label: "Needs you in Billing",
    spinning: false,
    attention: true,
    detail: null,
    project: { id: "billing", title: "Billing" },
  },
] as unknown as Parameters<typeof BackgroundActivityCards>[0]["rows"];

const fixtures: WorkSummaryItem[] = [
  base({
    id: "signup",
    title: "Mobile signup improvements",
    // An accepted worker in a project: its own changes are the output to open.
    threads: [
      {
        threadId: "signup-worker",
        projectId: "acme-web",
        link: "t3-thread://v1/signup-worker",
        title: "Mobile signup improvements",
        status: "completed",
        provider: null,
        model: null,
      },
    ],
    state: "ready-to-test",
    label: "Ready to test",
    result:
      "Tightened the mobile signup form: larger tap targets, inline validation and a clearer error for taken emails.",
    review: { kind: "decision", needs: "Keep the old heading or use the new one?" },
    pullRequests: [
      {
        id: "pr-42",
        url: "https://github.com/acme/web/pull/42",
        repository: "acme/web",
        number: 42,
        title: "Mobile signup polish",
        state: "open",
        isDraft: false,
        checks: { total: 4, passed: 4, failed: 0, pending: 0 },
        live: true,
      },
    ],
    remaining: [{ title: "Release after your review", gate: "deferred" }],
  }),
  base({
    id: "billing",
    title: "Billing page copy fixes",
    state: "shipped",
    label: "Shipped in 1.8.0",
    result: "Corrected plan names and the annual discount note.",
    shipments: [
      { version: "1.8.0", shippedAt: at, commitUrl: "https://github.com/acme/web/commit/0123abc" },
    ],
  }),
  base({
    id: "flaky",
    title: "Fix flaky checkout test",
    state: "failed",
    label: "Failed",
    reason: "The payment sandbox timed out twice; the worker stopped before changing the test.",
  }),
  base({
    id: "research",
    title: "Find why search is slow",
    result: "Search waits on an unindexed join; adding the index cuts it from 1.9s to 120ms.",
  }),
];

const question: PendingInput = {
  key: "question:flaky",
  environmentId: "fixture",
  threadId: "flaky-worker",
  requestId: "fixture-request",
  title: "Fix flaky checkout test",
  questions: [
    { id: "q", header: "Retry", question: "Retry against the staging sandbox?", options: [] },
  ],
  status: "pending",
  firstSeenAt: at,
};

const workerId = `tot-fact:${"a".repeat(40)}`;
const workerReports = [
  "**Worker update** · Run completed · Tot: Fix delayed message sending and image feedback\n\n**Handoff**\n> Implemented locally. Messages now stage before native uploads, with image previews and attachment-local progress. Removed visible “Sending” labels. Draft recovery and duplicate protection remain intact.\n- Checks: focused tests passed\n- Not committed, pushed or merged\n\n_Reported by the worker._",
  "**Worker update** · Run failed · Acme web: Fix flaky checkout test in the payment sandbox when retries overlap\n\n> The payment sandbox timed out twice; the worker stopped before changing the test.\n\n_Reported by the worker. Report truncated._",
].map((text) => workerUpdate(workerId, text)!);

const moods: { mood: CompanionMood; label: string }[] = [
  { mood: "idle", label: "Idle" },
  { mood: "working", label: "Working" },
  { mood: "waiting", label: "Needs you" },
  { mood: "settled", label: "Settled (replays)" },
];

function Demo() {
  const [motion, setMotion] = useState(true);
  const [log, setLog] = useState("Actions here only log; nothing is sent.");
  const [dismissed, setDismissed] = useState(false);
  const [replay, setReplay] = useState(0);
  const [sequence, setSequence] = useState<CompanionMood>("idle");
  const items = useMemo(
    () =>
      fixtures.map((item, index) =>
        index === 2 ? { ...item, state: "needs-input" as const, label: "Needs your input" } : item,
      ),
    [],
  );
  // A Markdown review document the service registered for the research task.
  const previews = useMemo(
    () => [
      {
        id: "fixture-preview",
        displayWorkId: "chat",
        workId: "research",
        title: "Search findings.md",
      },
    ],
    [],
  );
  const entries = useMemo(
    () =>
      catchUpEntries(items, [question], { acked: {} }).map((entry) => ({
        ...entry,
        outcome: {
          ...entry.outcome,
          output: taskOutcome(
            items.find((item) => item.id === entry.taskId)!,
            [question],
            previews,
          )!.output,
        },
      })),
    [items, previews],
  );
  const openOutput = (output: OutcomeOutput) => {
    setLog(
      output.kind === "preview"
        ? `Would open preview "${output.title}" in the work area`
        : `Would open ${output.title} changes in thread ${output.threadId}`,
    );
    return Promise.resolve();
  };
  const navigation = useMemo(
    () => ({
      thread: (id: string) => setLog(`Would open worker thread ${id}`),
      browser: async (url: string) => setLog(`Would open ${url} in Tot's browser`),
      preview: async (id: string) => setLog(`Would open preview ${id}`),
      activity: (id: string) => setLog(`Would open activity for ${id}`),
      work: (id: string) => setLog(`Would open the "${id}" task details in the work area`),
      changes: (projectId: string, threadId: string) =>
        setLog(`Would open ${projectId} changes in thread ${threadId}`),
      refine: () => {},
    }),
    [],
  );
  const runSequence = () => {
    const steps: [CompanionMood, number][] = [
      ["working", 0],
      ["settled", 2600],
      ["waiting", 5200],
      ["idle", 8200],
    ];
    for (const [mood, delay] of steps) setTimeout(() => setSequence(mood), delay);
  };
  return (
    <PreferencesProvider saved={{ motion }}>
      <LocalNavigationContext.Provider value={navigation}>
        <main className="mx-auto flex max-w-[46rem] flex-col gap-8 p-6 text-sm">
          <header className="flex flex-col gap-1">
            <h1 className="text-base font-semibold">Outcomes, catch-up and companion (fixture)</h1>
            <p className="text-muted-foreground">
              Development only. Data below is fixture data run through the real derivation.
            </p>
            <label className="flex w-fit items-center gap-2">
              <input
                type="checkbox"
                checked={motion}
                onChange={(event) => setMotion(event.target.checked)}
              />
              Animation (the OS reduced-motion setting still wins)
            </label>
            <p role="status" className="text-xs text-muted-foreground">
              {log}
            </p>
          </header>
          <section aria-label="Companion moods" className="flex flex-col gap-3">
            <h2 className="font-medium">Companion</h2>
            <div className="flex flex-wrap items-end gap-6">
              {moods.map(({ mood, label }) => (
                <figure key={mood} className="flex flex-col items-center gap-1">
                  <Companion
                    key={mood === "settled" ? replay : undefined}
                    className="size-16"
                    mood={mood}
                  />
                  <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
                </figure>
              ))}
              <figure className="flex flex-col items-center gap-1">
                <Companion className="size-16" mood={sequence} />
                <figcaption className="text-xs text-muted-foreground">
                  Sequence: {sequence}
                </figcaption>
              </figure>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setReplay((value) => value + 1)}>
                Replay settle
              </Button>
              <Button variant="outline" size="sm" onClick={runSequence}>
                Run work → settle → needs you → idle
              </Button>
            </div>
          </section>
          <section aria-label="Inline outcomes" className="flex flex-col gap-1">
            <h2 className="font-medium">Inline outcomes</h2>
            {fixtures.map((item) => {
              const outcome = taskOutcome(item, [], previews)!;
              return (
                <div key={item.id} className="py-1">
                  <p className="text-muted-foreground">Tot: Here is where that landed.</p>
                  <OutcomeCard
                    outcome={outcome}
                    onOpen={() => navigation.work(item.id)}
                    onOpenOutput={openOutput}
                    onReply={() => setLog(`Would attach "${item.title}" to the draft`)}
                  />
                </div>
              );
            })}
          </section>
          <section aria-label="Worker result cards" className="flex flex-col gap-1">
            <h2 className="font-medium">Worker result cards</h2>
            {workerReports.map((update) => (
              <WorkerUpdateCard key={update.title} update={update} onReply={() => {}} />
            ))}
          </section>
          <section aria-label="Activity pills" className="flex flex-col gap-2">
            <h2 className="font-medium">Activity pills above the composer</h2>
            <TotStoreContext.Provider value={activityStore}>
              <BackgroundActivityCards
                animate={motion}
                name="Tot"
                rows={activityRows}
                onAgentAction={async () => setLog("Would pause or resume this thread")}
              />
            </TotStoreContext.Provider>
          </section>
          <section aria-label="Catch-up" className="flex flex-col gap-2">
            <h2 className="font-medium">Catch-up above the composer</h2>
            {dismissed ? (
              <Button
                variant="outline"
                size="sm"
                className="w-fit"
                onClick={() => setDismissed(false)}
              >
                Show again
              </Button>
            ) : (
              <CatchUpPanel
                entries={entries}
                questionTasks={new Set(["flaky"])}
                taskProjects={
                  new Map(
                    items.map((item) => [item.id, { id: item.projectId, title: item.project }]),
                  )
                }
                onOpen={(entry) =>
                  entry.outcome.output
                    ? openOutput(entry.outcome.output)
                    : navigation.work(entry.taskId)
                }
                onReply={(entry) => setLog(`Would attach "${entry.outcome.title}" to the draft`)}
                onDismiss={() => setDismissed(true)}
                onMore={() => setLog("Would open the Tasks list")}
              />
            )}
          </section>
          <section aria-label="Floating composer" className="flex flex-col gap-2">
            <h2 className="font-medium">Floating composer over a short work area</h2>
            {/* The overlay limits .tot-composer-shell to its measured room; the catch-up scrolls inside. */}
            <div
              data-slot="fixture-overlay"
              className="tot-composer-shell flex min-h-0 flex-col gap-2 rounded-xl border border-dashed border-border p-2"
              style={{ maxHeight: 240 }}
            >
              <CatchUpPanel
                entries={entries}
                questionTasks={new Set(["flaky"])}
                onOpen={(entry) =>
                  entry.outcome.output
                    ? openOutput(entry.outcome.output)
                    : navigation.work(entry.taskId)
                }
                onReply={(entry) => setLog(`Would attach "${entry.outcome.title}" to the draft`)}
                onDismiss={() => setLog("Would dismiss for both windows")}
              />
              <div
                data-slot="fixture-composer"
                className="flex h-24 shrink-0 items-center rounded-xl border border-border bg-card px-3 text-muted-foreground"
              >
                Message Dev Tot
              </div>
            </div>
          </section>
        </main>
      </LocalNavigationContext.Provider>
    </PreferencesProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
