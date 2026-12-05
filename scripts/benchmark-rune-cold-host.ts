import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp, mkdir, rm} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {Store} from "../src/store.ts";

const root = await mkdtemp(join(tmpdir(), "tot-host-cold-fixture-"));
try {
  for (let trial = 0; trial < 5; trial++) {
    const data = join(root, String(trial), "data");
    const home = join(root, String(trial), "home");
    await mkdir(home, {recursive: true});
    const store = new Store(data);
    store.set("preferences", {hapstack: false});
    const insert = store.db.prepare("INSERT INTO messages (id, project_id, role, text, created_at) VALUES (?, 'synthetic', ?, ?, ?)");
    store.db.exec("BEGIN");
    for (let i = 0; i < 5000; i++)
      insert.run(`reply-${i}`, i % 2 ? "assistant" : "user", `Synthetic update ${i}: ` + "**Decision**. ".repeat(48), new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString());
    store.db.exec("COMMIT");
    store.close();
    const portServer = createServer().listen(0, "127.0.0.1");
    await once(portServer, "listening");
    const {port} = portServer.address() as {port:number};
    await new Promise<void>((resolve) => portServer.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`;
    const start = performance.now();
    const host = spawn(process.execPath, ["src/server.ts"], {
      env: { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: join(home, "data"), XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), XDG_RUNTIME_DIR: home,
        TOT_PORT: String(port), TOT_DATA_DIR: data },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finished = once(host, "exit");
    host.stderr.on("data", (text) => process.stderr.write(text));
    try {
      const lines = createInterface({input: host.stdout});
      const listening = await Promise.race([
        (async () => {
          for await (const line of lines) if (line === `Tot is ready at ${origin}`) return performance.now() - start;
          throw new Error("Host exited before listening");
        })(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Host readiness timed out")), 5000).unref()),
      ]);
      const read = async (path: string) => {
        const at = performance.now();
        const response = await fetch(origin + path, {headers: {origin}, signal: AbortSignal.timeout(4000)});
        assert.equal(response.status, 200);
        const body = await response.text();
        return {json: JSON.parse(body), bytes: Buffer.byteLength(body), ms: performance.now() - at};
      };
      const identity = await read("/api/machines?identity=1");
      assert.equal(typeof identity.json.instanceId, "string");
      const [catalog, history] = await Promise.all([read("/api/act-as"), read("/api/messages?limit=50&view=native")]);
      assert.equal(catalog.json.latestReplyId, "reply-4999");
      assert.equal(history.json.messages.length, 50);
      assert.equal(history.json.messages.at(-1).id, "reply-4999");
      console.log(JSON.stringify({trial, listeningMs: listening, identityMs: identity.ms, catalogMs: catalog.ms, historyMs: history.ms, responseBytes: history.bytes}));
    } finally {
      host.kill();
      await finished;
    }
  }
} finally {
  await rm(root, {force: true, recursive: true});
}
