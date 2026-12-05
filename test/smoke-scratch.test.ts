import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const helper = new URL("../scripts/smoke-scratch.ts", import.meta.url).href;
const fixture = `
  import assert from "node:assert/strict";
  import { once } from "node:events";
  import { join } from "node:path";
  import { existsSync, writeFileSync } from "node:fs";
  import { withSmokeScratch } from ${JSON.stringify(helper)};
  const [mode, evidence] = process.argv.slice(1);
  await withSmokeScratch(async (directory, start) => {
    writeFileSync(evidence, "release evidence");
    const code = \`
      console.log("ready");
      if (process.argv[1] === "wait") setInterval(() => {}, 30000);
      else if (process.argv[1] === "failure") process.kill(process.pid, "SIGTERM");
    \`;
    const child = start(process.execPath, ["-e", code, mode], { stdio: ["ignore", "pipe", "inherit"] });
    child.stdout.once("data", () => console.log(directory));
    const [exit, signal] = await once(child, "close");
    if (mode === "delayed-probe") {
      const kill = process.kill.bind(process);
      let probes = 0;
      process.kill = (pid, signal) => {
        if (pid === -child.pid && signal === 0) {
          assert.ok(existsSync(directory));
          if (++probes <= 2)
            throw Object.assign(new Error("fixture liveness probe denied"), { code: "EPERM" });
          if (probes === 3) console.error("retried the denied liveness probe");
        }
        return kill(pid, signal);
      };
    }
    if (mode === "failure" && signal === "SIGTERM") throw new Error("fixture packaged process failed");
    if (mode !== "wait" && exit !== 0) throw new Error("unexpected result");
  });
`;

test("release smoke reaps only its own children and retains external evidence", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tot-smoke-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const unrelated = join(root, "tot-release-smoke-unowned");
  writeFileSync(unrelated, "keep");
  const start = async (mode: string) => {
    const evidence = join(root, mode + ".log");
    const child = spawn(process.execPath, ["--input-type=module", "-e", fixture, mode, evidence], {
      env: { ...process.env, TMPDIR: root },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const close = once(child, "close");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await close;
    });
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += chunk.toString();
    });
    const [stdout] = await once(child.stdout, "data");
    return { child, close, evidence, scratch: stdout.toString().trim(), errors: () => errors };
  };

  const active = await start("wait");
  assert.ok(existsSync(active.scratch));
  for (const [mode, expected] of [
    ["failure", 1],
    ["success", 0],
    ["delayed-probe", 0],
  ] as const) {
    const finished = await start(mode);
    assert.deepEqual(await finished.close, [expected, null], finished.errors());
    if (mode === "failure") assert.match(finished.errors(), /fixture packaged process failed/);
    if (mode === "delayed-probe") assert.match(finished.errors(), /retried the denied liveness probe/);
    assert.equal(existsSync(finished.scratch), false);
    assert.equal(existsSync(active.scratch), true);
    assert.equal(readFileSync(finished.evidence, "utf8"), "release evidence");
  }
  active.child.kill("SIGTERM");
  assert.deepEqual(await active.close, [143, null]);
  assert.equal(existsSync(active.scratch), false);
  assert.equal(readFileSync(active.evidence, "utf8"), "release evidence");
  assert.equal(readFileSync(unrelated, "utf8"), "keep");
});
