import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Real Tot HTTP boundary with a fake transport process; no VPN, account or live state.
test(
  "host-only private node setup publishes its address and keeps remote pairing required",
  { timeout: 20000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "tot-tailnet-host-"));
    const helper = join(dir, "helper");
    writeFileSync(
      helper,
      `#!${process.execPath}\nconsole.log(JSON.stringify({state:'ready',address:'https://tot.fixture.ts.net'}));process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`,
      { mode: 0o700 },
    );
    const portServer = createServer();
    portServer.listen(0, "127.0.0.1");
    await once(portServer, "listening");
    const address = portServer.address();
    assert.ok(address && typeof address === "object");
    const port = address.port;
    portServer.close();
    await once(portServer, "close");
    const env = {
      ...process.env,
      TOT_DATA_DIR: dir,
      TOT_PORT: String(port),
      TOT_ALLOWED_ORIGINS: "",
      TOT_TAILNET_BINARY: helper,
    };
    delete (env as Record<string, string | undefined>).TOT_PUBLIC_ORIGIN;
    let child = spawn(process.execPath, ["--no-warnings", "src/server.ts"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
      rmSync(dir, { recursive: true, force: true });
    });
    const ready = () =>
      new Promise<void>((resolve, reject) => {
        child.on("exit", (code) => reject(new Error(`Tot exited ${code}`)));
        child.stdout.on("data", (data) => {
          if (data.toString().includes("Tot is ready")) resolve();
        });
        child.stderr.on("data", (data) => {
          if (data.toString().includes("SyntaxError")) reject(new Error(data.toString()));
        });
      });
    await ready();
    const base = `http://127.0.0.1:${port}`;
    const call = (enabled: boolean, headers: Record<string, string> = {}) =>
      fetch(base + "/api/machines/network", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tot-request": "1",
          origin: base,
          ...headers,
        },
        body: JSON.stringify({ enabled, mode: "embedded", port: 443, hostname: "tot-fixture" }),
      });
    const initial = await (await fetch(base + "/api/machines")).json();
    assert.equal(initial.host.network.mode, "embedded");
    assert.equal(initial.host.network.enabled, false);
    assert.equal((await call(true)).status, 200);
    let current;
    for (let attempt = 0; attempt < 30; attempt++) {
      current = await (await fetch(base + "/api/machines")).json();
      if (current.host.endpoint === "https://tot.fixture.ts.net") break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(current.host.network.state, "ready");
    assert.equal(current.host.endpoint, "https://tot.fixture.ts.net");
    const exited = once(child, "exit");
    child.kill();
    await exited;
    child = spawn(process.execPath, ["--no-warnings", "src/server.ts"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    await ready();
    const restored = await (await fetch(base + "/api/machines")).json();
    assert.equal(restored.host.endpoint, "https://tot.fixture.ts.net");
    assert.equal(restored.host.network.enabled, true);

    assert.equal((await call(false, { "x-forwarded-for": "100.64.0.2" })).status, 401);
    assert.equal(
      (await fetch(base + "/api/state", { headers: { "x-forwarded-for": "100.64.0.2" } })).status,
      401,
    );
    assert.equal((await call(false)).status, 200);
    const stopped = await (await fetch(base + "/api/machines")).json();
    assert.equal(stopped.host.endpoint, base);
    assert.equal(stopped.host.network.enabled, false);
  },
);
