// Exercise the compiled host with an isolated, offline Codex app-server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { phoneLimitSnapshot } from "../../src/shared/usage-limits.ts";

const cwd = mkdtempSync(join(tmpdir(), "tot-limits-"));
const peer = join(cwd, "peer");
const log = join(cwd, "calls");
const fixture = value => writeFileSync(join(cwd, "response"), JSON.stringify(value));
writeFileSync(peer, `#!/usr/bin/python3 -u
import json, os, sys
from pathlib import Path
root = Path(os.environ["HOME"])
for line in sys.stdin:
    req = json.loads(line)
    method = req["method"]
    with (root/"calls").open("a") as log: print(method, file=log)
    if method == "initialize": result = {"userAgent":"offline"}
    elif method == "initialized": continue
    elif method == "account/read":
        result = {"account":{"type":"chatgpt","planType":"plus","email":"private@example.invalid"}}
    elif method == "account/rateLimits/read":
        assert req["params"] is None
        result = json.loads((root/"response").read_text())
        if result is None:
            print(json.dumps({"id":req["id"],"error":{"code":-1,"message":"private@example.invalid"}}))
            continue
    elif method == "account/rateLimitResetCredit/consume":
        with (root/"attempts").open("a") as keys: print(req["params"]["idempotencyKey"],file=keys)
        if not (root/"ack").exists(): sys.exit(1)
        result = {"outcome":"alreadyRedeemed"}
    else: raise ValueError(method)
    print(json.dumps({"id":req["id"],"result":result}))
`, { mode: 0o700 });
const child = spawn(resolve(process.argv[2]), [], { cwd, env: { PATH: "/usr/bin:/bin", HOME: cwd,
  TOT_BLOOD_CODEX: peer, TOT_BLOOD_PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
const exit = once(child, "exit");
try {
  const [origin] = await once(createInterface({ input: child.stdout }), "line");
  let instance;
  const get = async () => {
    const r = await fetch(origin + "/api/usage/limits", { headers: { origin }, signal: AbortSignal.timeout(10000) });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    instance = r.headers.get("x-tot-instance");
    return r.json();
  };
  const refresh = () => fetch(origin + "/api/usage/refresh", { method: "POST", headers: {
    origin, "X-Tot-Request": "1", "content-type": "application/json" }, body: '{"fresh":true}' });
  assert.equal((await fetch(origin + "/api/usage/limits", { headers: { origin: "https://wrong.invalid" } })).status, 403);
  assert(!existsSync(log));
  const future = Math.floor(Date.now() / 1000) + 3600;
  fixture({ rateLimits: { limitId: "spark", primary: { usedPercent: 50 } },
    rateLimitsByLimitId: { codex: { primary: { usedPercent: -2, resetsAt: future }, secondary: { usedPercent: 110 } } },
    rateLimitResetCredits: { availableCount: 0 } });
  const first = await get();
  const post = (path, body, extra = {}) => fetch(origin + path, { method: "POST", headers: {
    origin, "X-Tot-Request": "1", "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  for (const access of ["read", "control"]) {
    const { code } = await (await post("/api/machines/invite", { origin, access, label: "Client" })).json();
    const { accessToken } = await (await post("/pairing/exchange", { code, deviceLabel: "Laptop" }, { "X-Tot-Instance": instance })).json();
    assert(accessToken);
    const headers = { origin, "X-Tot-Instance": instance, Authorization: "Bearer " + accessToken };
    const status = access === "read" ? 403 : 200;
    assert.equal((await fetch(origin + "/api/usage/limits", { headers })).status, status);
    assert.equal((await post("/api/usage/refresh", { fresh: false }, headers)).status, status);
    assert.equal((await post("/api/usage/redeem", { account: "codex", creditId: "invalid" }, headers)).status, access === "read" ? 403 : 409);
  }
  const checkedAt = first.accounts[0].checkedAt;
  assert(Number.isFinite(Date.parse(checkedAt)));
  const expected = windows => phoneLimitSnapshot([{ instanceId: "codex", driver: "codex", displayName: "Codex",
    enabled: true, installed: true, auth: { status: "authenticated", label: "ChatGPT Plus Subscription" },
    usageLimits: { checkedAt, windows, resetCredits: { availableCount: 0 } } }], []);
  const windows = [
    { id: "primary", kind: "session", label: "Session", usedPercent: 0, windowDurationMins: 300, resetsAt: new Date(future * 1000).toISOString() },
    { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 100, windowDurationMins: 10080 },
  ];
  assert.deepEqual(first, JSON.parse(JSON.stringify(expected(windows))));
  assert.deepEqual(await get(), first);
  assert.equal(readFileSync(log,"utf8").split("account/rateLimits/read").length, 2);
  fixture({ rateLimits: { primary: { usedPercent: 99, resetsAt: 1 } } });
  assert.deepEqual(await (await refresh()).json(), { ok: true });
  assert.deepEqual(await get(), expected([{ ...windows[0], resetsAt: new Date(1000).toISOString() }]));
  fixture({ rateLimits: { planType: "free", primary: { usedPercent: 12.5 } } });
  assert.equal((await refresh()).status, 200);
  assert.deepEqual((await get()).accounts[0].windows, [
    { id: "primary", kind: "monthly", label: "Monthly", usedPercent: 12.5, windowDurationMins: 43200 },
  ]);
  const paid = { accountId: "hidden-workspace", rateLimits: { primary: { usedPercent: 100 } },
    rateLimitResetCredits: { availableCount: 2 } };
  const redeem = creditId => fetch(origin + "/api/usage/redeem", { method: "POST", headers: {
    origin, "X-Tot-Request": "1", "content-type": "application/json" }, body: JSON.stringify({ account: "codex", creditId }) });
  fixture(paid);
  assert.equal((await refresh()).status, 200);
  const current = (await get()).accounts[0];
  assert.equal(current.creditId, JSON.stringify([{ instanceId: "codex" }, 2, current.checkedAt]));
  assert.equal((await redeem("stale")).status, 409);
  fixture({ ...paid, accountId: "different" });
  assert.equal((await redeem(current.creditId)).status, 409);
  const attempts = join(cwd, "attempts");
  assert(!existsSync(attempts));
  fixture(paid);
  const credit = (await get()).accounts[0].creditId;
  assert.equal((await redeem(credit)).status, 503);
  assert.equal((await redeem(credit)).status, 409);
  writeFileSync(join(cwd, "ack"), "");
  const next = (await get()).accounts[0].creditId;
  assert.deepEqual(await (await redeem(next)).json(), { outcome: "alreadyRedeemed" });
  assert.equal((await redeem(next)).status, 409);
  const keys = readFileSync(attempts, "utf8").trim().split("\n");
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.match(keys[0], /^[a-f0-9-]{36}$/);
  fixture(null);
  assert.equal((await refresh()).status, 503);
  const failed = await get();
  assert.deepEqual(failed.accounts, []);
  assert.match(failed.notices[0].message, /did not answer/);
  assert(!JSON.stringify(failed).includes("private@"));
  console.log("Codex limits, cache, refresh, reset, credit retry, origin rejection and failure redaction passed");
} finally {
  child.kill();
  await exit;
  rmSync(cwd, { recursive: true, force: true });
}
