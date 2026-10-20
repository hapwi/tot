import test from "node:test";
import assert from "node:assert/strict";
import {
  createServer,
  type ServerResponse,
  type RequestListener,
  type IncomingMessage,
} from "node:http";
import { serviceConnection } from "../desktop/service-startup.ts";
import type {
  PromiseWithChild,
  ExecFileOptionsWithBufferEncoding,
  ExecFileOptionsWithStringEncoding,
  ExecFileOptions,
} from "node:child_process";

const capability = { preview: "desktop-only", authorizedProjectIds: [] };
async function fixture(
  t: test.TestContext,
  handler: RequestListener<typeof IncomingMessage, typeof ServerResponse> | undefined,
) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}
function connection(
  t: test.TestContext,
  options:
    | {
        fetchService?:
          | {
              (input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
              (input: string | URL | Request, init?: RequestInit): Promise<Response>;
            }
          | undefined;
        run?:
          | {
              (file: string): PromiseWithChild<{ stdout: string; stderr: string }>;
              (
                file: string,
                args: readonly string[] | undefined | null,
              ): PromiseWithChild<{ stdout: string; stderr: string }>;
              (
                file: string,
                options: ExecFileOptionsWithBufferEncoding,
              ): PromiseWithChild<{ stdout: NonSharedBuffer; stderr: NonSharedBuffer }>;
              (
                file: string,
                args: readonly string[] | undefined | null,
                options: ExecFileOptionsWithBufferEncoding,
              ): PromiseWithChild<{ stdout: NonSharedBuffer; stderr: NonSharedBuffer }>;
              (
                file: string,
                options: ExecFileOptionsWithStringEncoding,
              ): PromiseWithChild<{ stdout: string; stderr: string }>;
              (
                file: string,
                args: readonly string[] | undefined | null,
                options: ExecFileOptionsWithStringEncoding,
              ): PromiseWithChild<{ stdout: string; stderr: string }>;
              (
                file: string,
                options: ExecFileOptions | undefined | null,
              ): PromiseWithChild<{
                stdout: string | NonSharedBuffer;
                stderr: string | NonSharedBuffer;
              }>;
              (
                file: string,
                args: readonly string[] | undefined | null,
                options: ExecFileOptions | undefined | null,
              ): PromiseWithChild<{
                stdout: string | NonSharedBuffer;
                stderr: string | NonSharedBuffer;
              }>;
            }
          | undefined;
        platform?: NodeJS.Platform | undefined;
        timeoutMs?: number | undefined;
        probeMs?: number | undefined;
        retryMs?: number | undefined;
      }
    | undefined,
) {
  const service = serviceConnection({
    platform: "linux",
    timeoutMs: 300,
    probeMs: 50,
    retryMs: 5,
    ...options,
  });
  t.after(() => service.close());
  return service;
}
async function managedFixture(
  t: test.TestContext,
  handler = (_req, res) => res.end(JSON.stringify(capability)),
) {
  const server = createServer(handler);
  const start = () =>
    new Promise((resolve) => server.listen(server.port ?? 0, "127.0.0.1", resolve));
  const stop = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  await start();
  server.port = server.address().port;
  const origin = `http://127.0.0.1:${server.port}`;
  await stop();
  t.after(() => (server.listening ? stop() : undefined));
  return { origin, start, stop };
}

test("an already-running Tot at the exact custom origin needs no service command", async (t) => {
  const paths: unknown = [],
    commands: unknown = [];
  const origin = await fixture(t, (req, res: { end: (arg0: string) => void }) => {
    paths.push(req.url);
    res.end(JSON.stringify(capability));
  });
  const service = connection(t, { origin, run: async (...command) => commands.push(command) });
  await service.connect();
  assert.equal(await service.probe(), "ready");
  assert.deepEqual(paths, ["/api/workbench/capabilities", "/api/workbench/capabilities"]);
  assert.deepEqual(commands, []);
});

test("concurrent cold opens start only the existing managed unit and wait for readiness", async (t) => {
  let ready = false;
  const commands: unknown = [];
  const managed = await managedFixture(t, (_req, res) => {
    res.statusCode = ready ? 200 : 503;
    res.end(JSON.stringify(ready ? capability : { error: "Starting" }));
  });
  const service = connection(t, {
    origin: managed.origin,
    run: async (command, args) => {
      commands.push([command, args]);
      await managed.start();
      const timer = setTimeout(() => {
        ready = true;
      }, 20);
      t.after(() => clearTimeout(timer));
    },
  });
  await Promise.all([service.connect(), service.connect(), service.connect()]);
  assert.equal(await service.probe(), "ready");
  assert.deepEqual(commands, [
    ["systemctl", ["--user", "start", "--no-block", "tot-local.service"]],
  ]);
  await service.connect();
  assert.equal(commands.length, 1);
});

test("a service lost after first connection can recover through the same managed unit", async (t) => {
  let starts = 0;
  const managed = await managedFixture(t);
  await managed.start();
  const service = connection(t, {
    origin: managed.origin,
    run: async () => {
      starts++;
      await managed.start();
    },
  });
  await service.connect();
  await managed.stop();
  assert.equal(await service.probe(), "absent");
  await service.connect();
  assert.equal(await service.probe(), "ready");
  assert.equal(starts, 1);
});

test("another opener making Tot ready wins even when the start command fails", async (t) => {
  const managed = await managedFixture(t);
  const service = connection(t, {
    origin: managed.origin,
    run: async () => {
      await managed.start();
      throw new Error("Command failed");
    },
  });
  await service.connect();
  assert.equal(await service.probe(), "ready");
});

test("a missing or masked unit reports service prerequisites and can be retried", async (t) => {
  let starts = 0;
  const managed = await managedFixture(t);
  const service = connection(t, {
    origin: managed.origin,
    run: async () => {
      starts++;
      if (starts === 1) throw new Error("Unit not found");
      await managed.start();
    },
  });
  await assert.rejects(
    service.connect(),
    /Could not start tot-local\.service.*unit exists.*journalctl.*desktop:install.*durable user service/s,
  );
  await service.connect();
  assert.equal(await service.probe(), "ready");
  assert.equal(starts, 2);
});

test("readiness is bounded and never falls back to a different origin", async (t) => {
  const origin = await fixture(
    t,
    (_req, res: { writeHead: (arg0: number) => void; end: () => void }) => {
      res.writeHead(503);
      res.end();
    },
  );
  let starts = 0;
  const service = connection(t, {
    origin,
    timeoutMs: 60,
    run: async () => {
      starts++;
    },
  });
  await assert.rejects(service.connect(), (error) => {
    assert.ok(error.message.includes(`did not become ready at ${origin}`));
    assert.match(error.message, /systemctl --user status tot-local\.service/);
    return true;
  });
  assert.equal(starts, 0);
});

test("a successful start command whose service never listens times out without launching again", async (t) => {
  const managed = await managedFixture(t);
  let starts = 0;
  const service = connection(t, {
    origin: managed.origin,
    timeoutMs: 60,
    run: async () => {
      starts++;
    },
  });
  await assert.rejects(service.connect(), /did not become ready/);
  assert.equal(starts, 1);
});

test("a busy listener can become ready without a competing service start", async (t) => {
  let requests = 0,
    starts = 0;
  const origin = await fixture(
    t,
    (_req, res: { statusCode: number; end: (arg0: string) => void }) => {
      res.statusCode = ++requests < 3 ? 503 : 200;
      res.end(JSON.stringify(capability));
    },
  );
  const service = connection(t, {
    origin,
    run: async () => {
      starts++;
    },
  });
  await service.connect();
  assert.equal(await service.probe(), "ready");
  assert.equal(starts, 0);
});

test("an unresponsive occupied port has bounded probes and never starts another service", async (t) => {
  const origin = await fixture(t, () => {});
  let starts = 0;
  const service = connection(t, {
    origin,
    timeoutMs: 60,
    probeMs: 10,
    run: async () => {
      starts++;
    },
  });
  await assert.rejects(service.connect(), /did not become ready/);
  assert.equal(starts, 0);
});

test("a busy listener that disappears during readiness can recover once it is absent", async (t) => {
  let ready = false,
    starts = 0;
  let observedBusy: (value: unknown) => void;
  const busy = new Promise((resolve) => {
    observedBusy = resolve;
  });
  const managed = await managedFixture(t, (_req, res) => {
    res.statusCode = ready ? 200 : 503;
    res.end(JSON.stringify(capability));
    if (!ready) observedBusy();
  });
  await managed.start();
  const service = connection(t, {
    origin: managed.origin,
    run: async () => {
      starts++;
      ready = true;
      await managed.start();
    },
  });
  const connecting = service.connect();
  await busy;
  await managed.stop();
  await connecting;
  assert.equal(await service.probe(), "ready");
  assert.equal(starts, 1);
});

test("a different service on the configured port is not accepted or replaced", async (t) => {
  const origin = await fixture(t, (_req, res) => res.end(JSON.stringify({ status: "ok" })));
  let starts = 0;
  const service = connection(t, {
    origin,
    run: async () => {
      starts++;
    },
  });
  await assert.rejects(service.connect(), /not a ready Tot workbench/);
  assert.equal(starts, 0);
});

test("readiness redirects cannot expand the configured audience", async (t) => {
  let redirectedRequests = 0,
    starts = 0;
  const other = await fixture(t, (_req, res: { end: (arg0: string) => void }) => {
    redirectedRequests++;
    res.end(JSON.stringify(capability));
  });
  const origin = await fixture(
    t,
    (
      _req,
      res: { writeHead: (arg0: number, arg1: { location: string }) => void; end: () => void },
    ) => {
      res.writeHead(302, { location: other });
      res.end();
    },
  );
  const service = connection(t, {
    origin,
    timeoutMs: 60,
    run: async () => {
      starts++;
    },
  });
  await assert.rejects(service.connect(), /did not become ready/);
  assert.equal(redirectedRequests, 0);
  assert.equal(starts, 0);
});

test("closing the desktop cancels readiness without stopping the persistent service", async (t) => {
  const managed = await managedFixture(t, (_req, res) => {
    res.writeHead(503);
    res.end();
  });
  const commands: unknown = [];
  let started: (value: unknown) => void;
  const starting = new Promise((resolve) => {
    started = resolve;
  });
  const service = connection(t, {
    origin: managed.origin,
    run: async (command, args) => {
      commands.push([command, args]);
      started();
    },
  });
  const connecting = service.connect();
  await starting;
  service.close();
  await assert.rejects(connecting, { name: "AbortError" });
  assert.deepEqual(commands, [
    ["systemctl", ["--user", "start", "--no-block", "tot-local.service"]],
  ]);
});

test("an unavailable non-Linux installation reports remote connection guidance", async (t) => {
  const managed = await managedFixture(t);
  let starts = 0;
  const service = connection(t, {
    origin: managed.origin,
    platform: "darwin",
    run: async () => {
      starts++;
    },
  });
  await assert.rejects(
    service.connect(),
    /did not become ready.*Connect this device.*Linux Tot service/,
  );
  assert.equal(starts, 0);
});

test("insecure remote or inexact origins are rejected before any startup attempt", () => {
  for (const origin of [
    "http://example.com",
    "http://127.0.0.1:4317/path",
    "http://user:secret@localhost:4317",
  ]) {
    assert.throws(
      () => serviceConnection({ origin }),
      /exact HTTPS Tot service origin, or loopback HTTP/,
    );
  }
});

test("an exact HTTPS service connects without starting a local service", async (t) => {
  let starts = 0;
  const requested: unknown = [];
  const service = connection(t, {
    origin: "https://tot.example",
    fetchService: async (url, options) => {
      requested.push([url, options.redirect]);
      return Response.json(capability);
    },
    run: async () => {
      starts++;
    },
  });
  await service.connect();
  assert.deepEqual(requested, [["https://tot.example/api/workbench/capabilities", "error"]]);
  assert.equal(starts, 0);
});
