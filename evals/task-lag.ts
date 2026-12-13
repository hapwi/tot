import { DevTot } from "./driver.ts";
import { dev, reset, stop } from "./dev.ts";

// Measures how far the task list trails what is actually happening: for one handed-off change,
// when the worker's run really starts and finishes versus when the task list shows it.
Object.assign(process.env, dev);
await reset();
const tot = new DevTot();
await tot.connect();
const t0 = await tot.send("In ledger-lib, add a subtract(a, b) function with a test.");
const seconds = () => ((Date.now() - t0) / 1000).toFixed(1);
let lastList = "";
let lastRun = "";
const events: string[] = [];
for (let i = 0; i < 480; i++) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  const state = await tot.state();
  const item = (state.workSummary?.items ?? []).find(
    (entry: { workIds: string[] }) => entry.workIds.length,
  );
  const list = item ? `${item.state}${item.isWorking ? "+working" : ""}` : "none";
  if (list !== lastList) {
    events.push(`${seconds()}s list: ${list}`);
    lastList = list;
  }
  const row = tot.db
    .prepare("SELECT value FROM settings WHERE key GLOB 'workers:*' LIMIT 1")
    .get() as { value: string } | undefined;
  // This row is JSON-encoded by the private store; malformed saved data must fail through the caller boundary.
  // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
  const worker = row ? (JSON.parse(row.value) as { threadId: string }[])[0] : undefined;
  if (worker) {
    const projection = await tot.projection(worker.threadId).catch(() => null);
    const run = projection?.runs.at(-1);
    const actual = run ? run.status : "none";
    if (actual !== lastRun) {
      events.push(`${seconds()}s worker run: ${actual}`);
      lastRun = actual;
    }
  }
  if (
    lastRun === "completed" &&
    /done|ready-to-test|shipped/.test(lastList) &&
    !lastList.includes("working")
  ) {
    await new Promise((resolve) => setTimeout(resolve, 30000));
    break;
  }
}
console.log(events.join("\n"));
const background = tot.backgroundThreadId();
if (background) {
  const projection = await tot.projection(background).catch(() => null);
  const replies = projection?.turnItems.filter((item) => item.type === "assistant_message") ?? [];
  console.log(
    `background turns: ${projection?.runs.length ?? 0}, empty replies: ${replies.filter((item) => !String(item.text ?? "").trim()).length}`,
  );
}
tot.close();
if (process.env.TOT_EVAL_STOP) await stop();
