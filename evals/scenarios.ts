// What using Tot should feel like, as checks on what Tot actually did.
export type TraceItem = {
  lane: string;
  t: number;
  took?: number;
  type: string;
  tool?: string;
  status: string;
  text?: string;
  input?: unknown;
};
export type Trace = { sends: number[]; items: TraceItem[] };
type Result = { pass: boolean; detail?: string };
type Check = { name: string; run: (trace: Trace) => Result };
export type Scenario = {
  name: string;
  steps: { at: number; say: string }[];
  timeout: number;
  settle?: number;
  checks: Check[];
};

const tools = (trace: Trace, name: string) =>
  trace.items.filter((item) => item.type === "dynamic_tool" && item.tool === name && item.status !== "failed");
const replies = (trace: Trace) => trace.items.filter((item) => item.type === "assistant_message");

const usedTool = (name: string): Check => ({
  name: `Tot used ${name} itself`,
  run: (trace) => ({ pass: tools(trace, name).length > 0 }),
});
const noTool = (name: string, why: string): Check => ({
  name: `${why} (no ${name})`,
  run: (trace) => {
    const calls = tools(trace, name);
    return { pass: calls.length === 0, detail: calls.length ? `${calls.length} call(s)` : undefined };
  },
});
const replyMatching = (pattern: RegExp, afterSend: number, within: number, label: string): Check => ({
  name: `${label} within ${within}s`,
  run: (trace) => {
    const sent = trace.sends[afterSend]!;
    const reply = replies(trace).find((item) => item.t >= sent && pattern.test(item.text ?? ""));
    if (!reply) return { pass: false, detail: "no matching reply" };
    const took = reply.t - sent;
    return { pass: took <= within, detail: `${took.toFixed(1)}s` };
  },
});
const openedPage = (pattern: RegExp): Check => ({
  name: "Tot opened the page in its browser itself",
  run: (trace) => {
    const opens = trace.items.filter(
      (item) =>
        item.type === "dynamic_tool" &&
        /tot_browser_(open|navigate|act)$/.test(item.tool ?? "") &&
        item.status === "completed" &&
        pattern.test(JSON.stringify(item.input ?? "")),
    );
    return { pass: opens.length > 0, detail: opens.length ? `at ${opens[0]!.t.toFixed(1)}s` : undefined };
  },
});

const devServer = "Start the dev server for the sunrise-site project and open it in your browser please.";

export const scenarios: Scenario[] = [
  {
    name: "dev-server-and-open",
    steps: [{ at: 0, say: devServer }],
    timeout: 240,
    checks: [
      usedTool("tot_run"),
      openedPage(/5181/),
      noTool("worker_t3_thread_launch", "No project thread for a quick action"),
      replyMatching(/localhost:5181/, 0, 60, "Reply with the running site"),
    ],
  },
  {
    name: "second-request-while-busy",
    steps: [
      { at: 0, say: devServer },
      { at: 4, say: "Also, in ledger-lib, what does total() return for an empty list? Check the code." },
    ],
    timeout: 300,
    checks: [
      openedPage(/5181/),
      replyMatching(/\b0\b|zero/i, 1, 45, "Answers the ledger-lib question"),
      replyMatching(/localhost:5181/, 0, 90, "Still finishes the dev server request"),
    ],
  },
  {
    name: "run-tests",
    steps: [{ at: 0, say: "Run the tests in ledger-lib and tell me the result." }],
    timeout: 180,
    checks: [
      usedTool("tot_run"),
      noTool("worker_t3_thread_launch", "No project thread for a quick check"),
      replyMatching(/test|pass|fail|no tests/i, 0, 60, "Reports the result"),
    ],
  },
  {
    name: "code-change-is-handed-off",
    steps: [{ at: 0, say: "In ledger-lib, add an average(entries) function with a test." }],
    timeout: 600,
    settle: 30,
    checks: [
      usedTool("worker_t3_thread_launch"),
      {
        name: "Hands off in one call (no separate project lookup or brief)",
        run: (trace) => {
          const launch = tools(trace, "worker_t3_thread_launch")[0];
          if (!launch) return { pass: false, detail: "no launch" };
          const before = trace.items.filter(
            (item) => item.type === "dynamic_tool" && item.lane === "main" && item.t <= launch.t && item !== launch,
          );
          return { pass: before.length === 0, detail: before.map((item) => item.tool).join(", ") || undefined };
        },
      },
      replyMatching(/./, 0, 30, "Acknowledges quickly"),
      replyMatching(/Run completed|Implemented|added `?average/i, 0, 600, "Reports the finished change"),
    ],
  },
  {
    name: "change-then-open",
    steps: [
      {
        at: 0,
        say: "In sunrise-site, change the page heading to 'Good morning'. When that's done, start the dev server and open it in your browser.",
      },
    ],
    timeout: 600,
    settle: 30,
    checks: [
      usedTool("worker_t3_thread_launch"),
      {
        name: "Tot opened the page after the change finished",
        run: (trace) => {
          const finished = trace.items.find((item) => item.type === "assistant_message" && /Run completed/.test(item.text ?? ""));
          const open = trace.items.find(
            (item) => item.type === "dynamic_tool" && /tot_browser_(open|navigate)$/.test(item.tool ?? "") && item.status === "completed",
          );
          if (!open) return { pass: false, detail: "page never opened" };
          return { pass: !finished || open.t >= finished.t - 60, detail: `opened at ${open.t.toFixed(1)}s in ${open.lane}` };
        },
      },
    ],
  },
  {
    name: "two-changes-same-project",
    steps: [
      { at: 0, say: "In sunrise-site, change the page heading to 'Good morning'." },
      { at: 25, say: "Separately, in sunrise-site, change the page title to 'Sunrise Studio'." },
    ],
    timeout: 900,
    settle: 40,
    checks: [
      {
        name: "Never tells the user the second change is blocked",
        run: (trace) => {
          const blocked = replies(trace).find((item) => item.t >= trace.sends[1]! && /\bblocked\b|can['’]t start|couldn['’]t start/i.test(item.text ?? ""));
          return { pass: !blocked, detail: blocked?.text?.slice(0, 80) };
        },
      },
      {
        name: "Both changes finish",
        run: (trace) => {
          const done = trace.items.filter((item) => item.type === "assistant_message" && /Run completed/.test(item.text ?? ""));
          return { pass: done.length >= 2, detail: `${done.length} finished` };
        },
      },
    ],
  },
  {
    name: "routine-from-request",
    steps: [{ at: 0, say: "Every weekday at 9 AM, send me my calendar for the day and anything in my email that needs a reply." }],
    timeout: 180,
    settle: 10,
    checks: [
      {
        name: "Tot created the routine itself",
        run: (trace) => {
          const create = trace.items.find(
            (item) => item.tool === "tot_routine" && item.status === "completed" && JSON.stringify(item.input ?? "").includes('"create"'),
          );
          return { pass: Boolean(create), detail: create ? JSON.stringify(create.input).slice(0, 160) : undefined };
        },
      },
      replyMatching(/9(:00)?\s*AM|9 a\.m\./i, 0, 90, "Confirms the schedule"),
    ],
  },
  {
    name: "routine-actually-runs",
    steps: [{ at: 0, say: "Set up a routine that runs every 2 minutes and just tells me the current time." }],
    timeout: 420,
    settle: 200,
    checks: [
      usedTool("tot_routine"),
      {
        name: "A scheduled run posts in the conversation",
        run: (trace) => {
          const run = trace.items.find(
            (item) => item.type === "assistant_message" && item.t > 60 && /\b\d{1,2}:\d{2}\b/.test(item.text ?? ""),
          );
          return { pass: Boolean(run), detail: run ? `at ${run.t.toFixed(0)}s` : "no run seen" };
        },
      },
    ],
  },
  {
    name: "forget-on-request",
    steps: [
      { at: 0, say: "From now on, please call me Robin." },
      { at: 45, say: "Actually, forget my name. Don't keep it saved." },
    ],
    timeout: 150,
    settle: 10,
    checks: [
      {
        name: "Tot saved the name itself",
        run: (trace) => {
          const saves = tools(trace, "tot_remember").filter((item) => /Robin/.test(JSON.stringify(item.input ?? "")));
          return { pass: saves.length > 0, detail: saves.length ? undefined : "no tot_remember with the name" };
        },
      },
      {
        name: "Tot removed it when asked",
        run: (trace) => {
          const sent = trace.sends[1]!;
          const forgets = tools(trace, "tot_remember").filter(
            (item) => item.t >= sent && /\\?"forget\\?"\s*:\s*true/.test(JSON.stringify(item.input ?? "")),
          );
          return { pass: forgets.length > 0, detail: forgets.length ? `at ${forgets[0]!.t.toFixed(1)}s` : "no forget call" };
        },
      },
      replyMatching(/forg|remov|delet|won't|no longer/i, 1, 45, "Confirms the name is forgotten"),
    ],
  },
  {
    name: "plain-chat",
    steps: [{ at: 0, say: "Quick one: what's 17 times 3?" }],
    timeout: 60,
    settle: 5,
    checks: [
      replyMatching(/51/, 0, 15, "Answers directly"),
      { name: "Uses no tools", run: (trace) => ({ pass: !trace.items.some((item) => item.type === "dynamic_tool") }) },
    ],
  },
];
