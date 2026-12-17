import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { get } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { pairingCommand } from "../src/pairing.ts";
import { Store } from "../src/store.ts";
import { stopIsolatedHost } from "./fixtures/stop-isolated-host.ts";

test(
  "state negotiates compression without sharing replies across views, pairings, or a restart",
  { timeout: 25000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "tot-state-wire-"));
    let child: ChildProcess | undefined;
    t.after(async () => {
      if (child) await stopIsolatedHost(child);
      await rm(directory, { recursive: true, force: true });
    });
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    assert.ok(address && typeof address !== "string");
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const port = address.port;
    const endpoint = `http://127.0.0.1:${port}`;
    const clientOrigin = "https://state-fixture.invalid";
    const fixture = `
    import { TotChatRuntime } from "./src/chat/runtime.ts";
    TotChatRuntime.prototype.start = async () => { await new Promise(() => {}); };
    await import("./src/server.ts");
  `;
    async function start() {
      const host = spawn(
        process.execPath,
        ["--no-warnings", "--input-type=module", "-e", fixture],
        {
          env: {
            PATH: process.env.PATH,
            HOME: directory,
            XDG_CONFIG_HOME: directory,
            XDG_CACHE_HOME: directory,
            XDG_DATA_HOME: directory,
            TOT_DATA_DIR: directory,
            TOT_PORT: String(port),
            TOT_PUBLIC_ORIGIN: clientOrigin,
          },
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      child = host;
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timeout);
          host.off("exit", exited);
        };
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error("Isolated host did not listen."));
        }, 6000);
        const exited = (code: number | null) => {
          cleanup();
          reject(new Error(`Isolated host exited: ${code}`));
        };
        host.once("exit", exited);
        host.stdout!.on("data", (chunk) => {
          if (String(chunk).includes("Tot is ready")) {
            cleanup();
            resolve();
          }
        });
      });
    }
    const store = new Store(directory);
    store.set("preferences", { hapstack: false, nickname: "Tot", motion: true, theme: "light" });
    store.set("coordinator-backend", "tot-t3");
    const note = (i: number) => ({
      id: `fixture-${i}`,
      project_id: "fixture",
      role: "assistant",
      text:
        `Document ${i}\n` +
        "The fictional team completed the project review. Résumé 📝. ".repeat(20),
      created_at: new Date(Date.UTC(2026, 0, 3) + 1000 * i).toISOString(),
    });
    for (let i = 0; i < 40; i++) store.put("messages", note(i));
    store.put("work", {
      id: "full-view-only",
      project_id: "fixture",
      coordinator_id: "tot",
      request: "Non-assignment does not appear in the native activity view.",
      prompt: "",
      status: "completed",
      created_at: "2026-01-03T00:00:00.000Z",
      updated_at: "2026-01-03T00:00:00.000Z",
    });
    store.close();
    await start();

    async function pair(access: "read" | "control") {
      const invitation = await pairingCommand(directory, {
        command: "grant",
        origin: clientOrigin,
        access,
      });
      const response = await fetch(endpoint + "/pairing/exchange", {
        method: "POST",
        headers: {
          origin: clientOrigin,
          "content-type": "application/json",
          "x-tot-instance": invitation.instanceId,
        },
        body: JSON.stringify({ code: invitation.code, deviceLabel: `Fixture ${access}` }),
      });
      assert.equal(response.status, 201);
      const record = (await response.json()) as {
        deviceId: string;
        instanceId: string;
        accessToken: string;
      };
      return {
        ...record,
        headers: {
          host: new URL(clientOrigin).host,
          origin: clientOrigin,
          authorization: `Bearer ${record.accessToken}`,
          "x-tot-instance": record.instanceId,
        },
      };
    }
    const control = await pair("control");
    const reader = await pair("read");
    const readState = (headers: Record<string, string>, encoding: string, query = "") =>
      new Promise<{
        status: number;
        headers: import("node:http").IncomingHttpHeaders;
        size: number;
        raw: Buffer;
      }>((resolve, reject) => {
        const req = get(
          endpoint + "/api/state" + query,
          {
            headers: { ...headers, "accept-encoding": encoding },
            signal: AbortSignal.timeout(3000),
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => {
              try {
                const wire = Buffer.concat(chunks);
                const coding = response.headers["content-encoding"];
                const raw =
                  coding === "br"
                    ? brotliDecompressSync(wire)
                    : coding === "gzip"
                      ? gunzipSync(wire)
                      : wire;
                resolve({
                  status: response.statusCode!,
                  headers: response.headers,
                  size: wire.length,
                  raw,
                });
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        req.on("error", reject);
      });

    let visibleMessages: unknown;
    for (const [accept, chosen] of [
      ["identity", undefined],
      ["gzip", "gzip"],
      ["br, gzip", "br"],
      ["br;q=0, gzip", "gzip"],
      ["br;q=0.2, gzip;q=0.9", "gzip"],
      ["br;q=0.2, identity;q=1", undefined],
      ["br;q=0, gzip;q=0, *;q=1", undefined],
    ] as const) {
      const read = await readState(reader.headers, accept);
      assert.equal(read.status, 200);
      assert.equal(read.headers["content-encoding"], chosen, accept);
      assert.equal(read.headers["cache-control"], "no-store");
      assert.equal(read.headers.etag, undefined);
      assert.equal(read.headers["x-tot-instance"], reader.instanceId);
      assert.equal(read.headers["access-control-allow-origin"], clientOrigin);
      assert.deepEqual(
        new Set(read.headers.vary?.split(", ")),
        new Set(["Origin", "Accept-Encoding"]),
      );
      assert.equal(Number(read.headers["content-length"]), read.size);
      const messages = JSON.parse(read.raw.toString()).messages;
      assert.equal(messages.length, 40);
      if (visibleMessages) assert.deepEqual(messages, visibleMessages);
      else visibleMessages = messages;
    }

    const unauthenticated = await readState({ host: new URL(clientOrigin).host }, "br, gzip");
    assert.equal(unauthenticated.status, 401);
    const invalidWindow = await readState(reader.headers, "br, gzip", "?messages=0");
    assert.equal(invalidWindow.status, 400);
    const local = await readState({}, "br, gzip");
    assert.equal(local.status, 200);
    assert.equal(local.headers["content-encoding"], "gzip");

    const native = await readState(control.headers, "br, gzip", "?native=1&messages=10");
    const full = await readState(reader.headers, "br, gzip");
    assert.equal(native.status, 200);
    assert.equal(native.headers["content-encoding"], "br");
    const nativeState = JSON.parse(native.raw.toString());
    assert.equal(nativeState.messages.length, 10);
    assert.equal(nativeState.work.length, 0);
    assert.equal(JSON.parse(full.raw.toString()).work[0].id, "full-view-only");
    assert.ok(
      native.headers["set-cookie"]?.some((cookie) =>
        cookie.startsWith(`tot-device=${control.accessToken};`),
      ),
    );
    assert.ok(
      full.headers["set-cookie"]?.some((cookie) =>
        cookie.startsWith(`tot-device=${reader.accessToken};`),
      ),
    );

    const update = await fetch(endpoint + "/api/preferences", {
      method: "POST",
      headers: { ...control.headers, "content-type": "application/json", "x-tot-request": "1" },
      body: JSON.stringify({ theme: "dark" }),
    });
    assert.equal(update.status, 200);
    const changed = await readState(reader.headers, "br, gzip");
    assert.equal(JSON.parse(changed.raw.toString()).preferences.theme, "dark");
    assert.ok(JSON.parse(changed.raw.toString()).rev > JSON.parse(full.raw.toString()).rev);

    await pairingCommand(directory, { command: "revoke", deviceId: control.deviceId });
    assert.equal((await readState(control.headers, "br, gzip")).status, 401);
    await stopIsolatedHost(child!);
    const offline = new Store(directory);
    offline.put("messages", note(40));
    offline.close();
    await start();
    const reopened = await readState(reader.headers, "br, gzip");
    assert.equal(reopened.status, 200);
    assert.equal(JSON.parse(reopened.raw.toString()).messages.at(-1).id, "fixture-40");
    assert.equal((await readState(control.headers, "br, gzip")).status, 401);
  },
);
