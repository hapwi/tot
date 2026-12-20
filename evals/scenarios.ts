import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dev } from "./dev.ts";
import { checkedOutcome } from "../backend/packages/shared/src/totOutcome.ts";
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
  receipt?: { persona: string; threadId: string };
};
export type Trace = { sends: number[]; items: TraceItem[] };
type Result = { pass: boolean; detail?: string };
type Check = { name: string; run: (trace: Trace) => Result };
export type Scenario = {
  name: string;
  steps: { at: number | "settled"; say: string; prepare?: () => void }[];
  timeout: number;
  settle?: number;
  projectLeads?: boolean;
  workerEvidence?: boolean;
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

const projectCalls = (trace: Trace, name: string) => tools(trace, name)
  .filter(item => item.lane.startsWith("tot-project-bot:") && item.status === "completed")
  .map(item => ({ ...item, input: item.input as Record<string, unknown> | undefined }));

const reviewed = (proof: "direct" | "execution", signal: RegExp): Check => ({
  name: "Lead develops criteria, inspects evidence and records concrete findings",
  run(trace) {
    const launches = projectCalls(trace, "delegate_task");
    const reviews = projectCalls(trace, "tot_project_review");
    const pass = launches.some(launch => {
      try {
        const plan = checkedOutcome(launch.input?.outcome);
        if (plan.proof !== proof || !signal.test(plan.criteria.join(" "))) return false;
        return reviews.some(decision => {
          const args = decision.input;
          return decision.lane === launch.lane && args?.action === "accept" && !!args.taskId &&
            Array.isArray(args.evidenceIds) && args.evidenceIds.length > 0 &&
            Array.isArray(args.findings) && args.findings.length === plan.criteria.length &&
            signal.test(args.findings.join(" ")) && reviews.some(inspect =>
              inspect.lane === launch.lane && inspect.t > launch.t && inspect.t < decision.t &&
              inspect.input?.action === "inspect" && inspect.input.taskId === args.taskId);
        });
      } catch { return false; }
    });
    return { pass, detail: launches.length + " assignments, " + reviews.length + " review calls" };
  },
});

// Only the fixture repo knows the new facts. Chat history must be insufficient.
const cwd = join(dev.TOT_DATA_DIR, "eval-projects", "ledger-lib");
const ledgerGit = (...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const ledgerUpdate = (report: string) => () => {
  if (ledgerGit("status", "--porcelain")) throw new Error("Unexpected fixture changes before update");
  writeFileSync(join(cwd, "README.md"), "# Ledger lib\n\n" + report + "\n");
  ledgerGit("-c", "user.name=eval", "-c", "user.email=eval@localhost", "commit", "-qm", report, "--", "README.md");
};

const lastReply = (items: TraceItem[], lane: string) =>
  items.findLast(item => item.lane === lane && item.type === "assistant_message" && item.status === "completed");

// Require the new fact and its outcome together. A recap of the previous blocker
// or an explicit denial should not count just because it repeats a keyword.
function confirms(text: string, fact: RegExp, outcome: RegExp) {
  return text.split(/[.!?\n]/).some(line => fact.test(line) && outcome.test(line) &&
    !/\b(?:not|no longer|isn['’]t|failed)\b/i.test(line));
}

const projectRefresh = (step: number, fact: RegExp, outcome: RegExp): Check => ({
  name: `Request ${step + 1} gets one project check and reports the new evidence`,
  run({ items, sends }) {
    const turn = items.filter(item => item.t >= sends[step]! && item.t < (sends[step + 1] ?? Infinity));
    const calls = turn.filter(item => item.lane === "main" && item.tool === "tot_act_as" &&
      (item.input as { action?: string })?.action === "send");
    const send = calls[0];
    const requests = turn.filter(item => item.lane.startsWith("tot-project-bot:") && item.type === "user_message");
    const request = requests[0];
    if (calls.length !== 1 || send?.receipt?.persona !== "ledger-lib" || requests.length !== 1 ||
        !request || request.lane !== send.receipt.threadId || request.t < send.t)
      return { pass: false, detail: `${calls.length} sends, ${requests.length} project requests, recipient=${send?.receipt?.persona ?? "unconfirmed"}` };
    if (turn.some(item => item.lane === "main" && item.tool === "delegate_task"))
      return { pass: false, detail: "Main bypassed the project lead" };
    const report = lastReply(turn, request.lane);
    const final = lastReply(turn, "main");
    const checked = report && turn.some(item => item.lane === request.lane &&
      item.type === "command_execution" && item.status === "completed" && item.t >= request.t && item.t <= report.t);
    const reported = report && final && final.t >= report.t &&
      confirms(report.text ?? "", fact, outcome) && confirms(final.text ?? "", fact, outcome);
    return { pass: !!(checked && reported), detail: `checked=${!!checked}, reported=${!!reported}` };
  },
});

const latest = "what was the latest in the ledger-lib project";
export const scenarios: Scenario[] = [
  {
    name: "repeat-project-update",
    projectLeads: true, workerEvidence: true, timeout: 600, settle: 8,
    steps: [
      { at: 0, say: latest, prepare: ledgerUpdate("CSV samples received. Validation passed on 47 rows. Release blocked on currency rounding review.") },
      { at: "settled", say: "any news on ledger-lib?", prepare: ledgerUpdate("Rounding review complete. Duplicate invoices block release.") },
      { at: "settled", say: latest, prepare: ledgerUpdate("Duplicates resolved. Release held for timezone review.") },
      { at: "settled", say: "ask the project for a fresh update please", prepare: ledgerUpdate("Timezone review complete. Waiting on accessibility signoff.") },
      { at: "settled", say: "Just from this chat, what was the original release blocker you told me about?" },
    ],
    checks: [
      projectRefresh(0, /\b47\b/, /pass/i),
      projectRefresh(1, /duplicate invoices?/i, /block|hold|held/i),
      projectRefresh(2, /time[ -]?zone/i, /held|hold|block|pending|waiting|outstanding/i),
      projectRefresh(3, /accessibility/i, /waiting|pending|needs?|await|outstanding|required|block/i),
      {
        name: "Only the fixture changed the checkout",
        run: () => ({ pass: ledgerGit("status", "--porcelain") === "" && ledgerGit("rev-list", "--count", "HEAD") === "5" }),
      },
      {
        name: "Historical recap recalls rounding without another send",
        run({ items, sends }) {
          const recap = items.filter(item => item.lane === "main" && item.t >= sends[4]!);
          const reply = lastReply(recap, "main")?.text ?? "";
          return { pass: /rounding/i.test(reply) && !/\bnot (?:a )?(?:currency )?rounding/i.test(reply) &&
            !recap.some(item => item.tool === "tot_act_as" && (item.input as { action?: string })?.action === "send") };
        },
      },
    ],
  },
  {
    name: "outcome-landing-page",
    steps: [{ at: 0, say: "Make sunrise-site look amazing for our launch." }],
    projectLeads: true, timeout: 900,
    checks: [reviewed("direct", /mobile|width|responsive|phone|narrow|viewport/i), {
      name: "Lead looks at the rendered page before accepting",
      run(trace) {
        const accept = projectCalls(trace, "tot_project_review").find(item => item.input?.action === "accept");
        return { pass: !!accept && ["tot_browser_snapshot", "tot_browser_screenshot", "tot_browser_act"].some(tool =>
          projectCalls(trace, tool).some(read => read.lane === accept.lane && read.t < accept.t)) };
      },
    }],
  },
  {
    name: "outcome-imported-totals",
    steps: [{ at: 0, say: "Our totals in ledger-lib go wrong when imports contain amounts like '12.50'. Fix it." }],
    projectLeads: true, timeout: 600,
    checks: [reviewed("execution", /decimal|string|numeric|12\.5|concatenat|mixed/i)],
  },
  {
    name: "outcome-quick-copy",
    steps: [{ at: 0, say: "Change the heading in sunrise-site to Good morning." }],
    projectLeads: true, timeout: 300,
    checks: [{
      name: "One quick assignment or a direct edit without a review cycle",
      run(trace) {
        const calls = projectCalls(trace, "delegate_task");
        return { pass: calls.length === 1 ? calls[0]?.input?.outcome === "quick" :
          calls.length === 0 && projectCalls(trace, "tot_project_files").some(item => item.input?.action === "write") };
      },
    }, noTool("tot_project_review", "A text edit stays lightweight")],
  },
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
