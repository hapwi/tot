import { isRecord } from "../src/shared/json.ts";
const command = process.argv[2];
const routes: Record<string, string> = {
  status: "",
  configure: "configure",
  catalog: "discover",
  select: "selection",
  login: "login",
  prepare: "handoff/prepare",
  acknowledge: "handoff/ack",
  activate: "handoff/activate",
  cancel: "handoff/cancel",
  rollback: "handoff/rollback",
  resume: "handoff/resume",
  reconcile: "reconcile",
};
if (!command || !Object.hasOwn(routes, command))
  throw new Error(
    "Usage: npm run runtime -- status|configure [JSON]|catalog|select JSON|login|prepare|acknowledge JSON|activate JSON|cancel JSON|rollback JSON|resume JSON|reconcile JSON. Ordinary T3 coordinator-thread activation is superseded.",
  );
const origin = `http://127.0.0.1:${process.env.TOT_PORT ?? 4317}`;
const response = await fetch(
  `${origin}/api/coordinator/${command === "status" ? "status" : routes[command]}`,
  {
    method: command === "status" ? "GET" : "POST",
    headers: { "content-type": "application/json", Origin: origin, "x-tot-request": "1" },
    ...(command === "status" ? {} : { body: process.argv[3] ?? "{}" }),
    redirect: "error",
    signal: AbortSignal.timeout(120000),
  },
);
const result: unknown = await response.json();
if (!response.ok)
  throw new Error(
    isRecord(result) && typeof result.error === "string"
      ? result.error
      : "Coordinator setup was rejected.",
  );
console.log(JSON.stringify(result, null, 2));
