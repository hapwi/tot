import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DevTot } from "./driver.ts";
import { dev, reset, stop } from "./dev.ts";
import { scenarios, type Trace } from "./scenarios.ts";

// The projection exposes only threadId and messageId. Verify delivery
// against the registered lead's actual conversation before grading.
function projectReceipt(item: Record<string, unknown>, leads: Awaited<ReturnType<DevTot["projectLeads"]>>) {
  if (item.status !== "completed" || item.toolName !== "tot.tot_act_as" ||
      !item.output || typeof item.output !== "object") return;
  const { threadId, messageId } = item.output as Record<string, unknown>;
  const lead = leads.find(candidate => candidate.lane === threadId);
  if (lead && typeof lead.title === "string" && lead.messages.some(m => m.id === messageId && m.role === "user"))
    return { persona: lead.title, threadId: lead.lane };
}

// Runs each scenario against a freshly restored dev Tot and reports what Tot actually did.
// Usage: node evals/run.ts [scenario-name ...]
Object.assign(process.env, dev);
const selected = process.argv.slice(2);
const selectedNames = new Set(selected);
const chosen = selected.length ? scenarios.filter((s) => selectedNames.has(s.name)) : scenarios;
if (!chosen.length) throw new Error(`Pick from: ${scenarios.map((s) => s.name).join(", ")}`);
const active = (status: string) => ["preparing", "queued", "starting", "running", "waiting"].includes(status);

const results = [];
for (const scenario of chosen) {
  await reset();
  const tot = new DevTot();
  const sends: number[] = [];
  let start = Date.now();
  try {
    await tot.connect();
    start = Date.now();
    const settle = async () => {
      // Wait for the conversation to go quiet, including worker updates that come back later.
      let quietSince = Date.now();
      while (Date.now() - start < scenario.timeout * 1000) {
        await new Promise((r) => setTimeout(r, 3000));
        const projection = await tot.projection();
        const busyWork = tot.db
          .prepare("SELECT count(*) AS n FROM work WHERE status IN ('queued','sending','running','waiting_for_workers','recovering')")
          .get() as { n: number };
        const leads = scenario.projectLeads ? await tot.projectLeads() : [];
        const coordinating = leads.some(lead => lead.runs.some(run => active(run.status)) ||
          lead.subagents?.some(task => task.origin === "app_owned" && !["completed", "failed", "cancelled", "interrupted"].includes(task.status)));
        if (coordinating || projection.runs.some((run) => active(run.status)) || busyWork.n > 0) quietSince = Date.now();
        else if (Date.now() - quietSince > (scenario.settle ?? 20) * 1000) return true;
      }
      return false;
    };
    for (const step of scenario.steps) {
      if (step.at === "settled") {
        if (!await settle()) throw new Error("Conversation did not settle before the next step");
      } else {
        const wait = start + step.at * 1000 - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      step.prepare?.();
      sends.push(await tot.send(step.say));
    }
    await settle();
    const projection = await tot.projection();
    const background = tot.backgroundThreadId();
    const backgroundItems = background
      ? (await tot.projection(background).catch(() => ({ turnItems: [] }))).turnItems.map((item) => ({ ...item, lane: "background" }))
      : [];
    const leads = scenario.projectLeads ? await tot.projectLeads() : [];
    const projectItems = leads.flatMap(lead => lead.turnItems.map(item => ({ ...item, lane: lead.lane })));
    // A lead can have its worker verify the checkout. Keep command evidence
    // scoped to that lead without counting worker messages as new handoffs.
    if (scenario.workerEvidence) {
      for (const lead of leads) {
        const children = new Set(lead.subagents?.flatMap(task =>
          task.origin === "app_owned" && task.childThreadId ? [task.childThreadId] : []));
        for (const child of children) {
          const worker = await tot.projection(child);
          for (const item of worker.turnItems)
            if (item.type === "command_execution") projectItems.push({ ...item, lane: lead.lane });
        }
      }
    }
    const t0 = sends[0]!;
    const trace: Trace = {
      sends: sends.map((at) => (at - t0) / 1000),
      items: [...projection.turnItems, ...backgroundItems, ...projectItems]
        .map((item) => ({
          lane: (item as { lane?: string }).lane ?? "main",
          t: (Date.parse(String(item.startedAt)) - t0) / 1000,
          took: item.completedAt ? (Date.parse(String(item.completedAt)) - Date.parse(String(item.startedAt))) / 1000 : undefined,
          type: String(item.type),
          tool: typeof item.toolName === "string" ? item.toolName.replace(/^[^.]*\./, "") : undefined,
          status: String(item.status),
          text: typeof item.text === "string" ? item.text : undefined,
          input: item.input,
          receipt: projectReceipt(item, leads),
        }))
        .filter((item) => item.t >= -1)
        .sort((a, b) => a.t - b.t),
    };
    const checks = scenario.checks.map((check) => ({ name: check.name, ...check.run(trace) }));
    results.push({ name: scenario.name, pass: checks.every((c) => c.pass), checks, trace });
  } catch (error) {
    results.push({ name: scenario.name, pass: false, error: String(error) });
  } finally {
    tot.close();
  }
  const last = results.at(-1)!;
  console.log(`${last.pass ? "PASS" : "FAIL"} ${scenario.name}`);
  for (const check of "checks" in last ? last.checks : []) console.log(`  ${check.pass ? "ok  " : "FAIL"} ${check.name}${check.detail ? ` (${check.detail})` : ""}`);
  if ("error" in last) console.log(`  error: ${last.error}`);
}
// Leave the dev Tot running so its web view keeps working; TOT_EVAL_STOP=1 shuts it down.
if (process.env.TOT_EVAL_STOP) await stop();
const folder = resolve(import.meta.dirname, "../out/evals");
await mkdir(folder, { recursive: true });
const file = join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(file, JSON.stringify(results, null, 2));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed. Traces: ${file}`);
