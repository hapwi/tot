import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverMcp } from "../src/mcp-discovery.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { AppConnections } from "../src/app-connections.ts";
import { appHttpsUrl, publicAddress } from "../src/app-connection-network.ts";
import { sessionKey, type AppSession } from "../src/shared/app-connections.ts";

const identity = {
  environmentId: "host",
  threadId: "conversation",
  providerInstanceId: "codex-one",
};
const session: AppSession = { ...identity, title: "Tot", supported: true, reason: "" };
function fixture(oauth = false) {
  const settings = new Map<string, unknown>();
  let now = 1000,
    refreshFails = false,
    calls = 0;
  let sessions = [session];
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    const url = new URL(request.url);
    const json = (value: unknown, status = 200, headers = {}) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json", ...headers },
      });
    if (url.pathname.includes("oauth-protected-resource"))
      return json({
        resource: "https://service.test/mcp",
        authorization_servers: ["https://auth.test"],
        scopes_supported: ["tools"],
      });
    if (url.pathname.includes("well-known"))
      return json({
        issuer: "https://auth.test",
        authorization_endpoint: "https://auth.test/authorize",
        token_endpoint: "https://auth.test/token",
        registration_endpoint: "https://auth.test/register",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    if (url.pathname === "/register")
      return json(
        {
          client_id: "fixture-client",
          redirect_uris: ["https://tot.test/oauth/apps/callback"],
          token_endpoint_auth_method: "none",
        },
        201,
      );
    if (url.pathname === "/token") {
      const params = new URLSearchParams(await request.text());
      if (params.get("grant_type") === "refresh_token" && refreshFails)
        return json({ error: "invalid_grant" }, 400);
      assert.ok(params.get("code_verifier") || params.get("refresh_token"));
      return json({
        access_token: "private-access",
        refresh_token: "private-refresh",
        token_type: "Bearer",
        expires_in: 2,
      });
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (oauth && request.headers.get("authorization") !== "Bearer private-access")
      return json({}, 401, {
        "www-authenticate":
          'Bearer resource_metadata="https://service.test/.well-known/oauth-protected-resource"',
      });
    const body = await request.json();
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "initialize")
      return json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "Fixture service", version: "1" },
        },
      });
    if (body.method === "tools/list")
      return json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: [
            {
              name: "lookup",
              description: "Find a fixture item.",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      });
    if (body.method === "tools/call") {
      calls++;
      return json({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: "fixture item" }] },
      });
    }
    throw new Error(`Unexpected fixture request ${body.method}`);
  };
  const apps = new AppConnections({
    store: {
      get: ((key: string, fallback: unknown = null) =>
        structuredClone(settings.get(key) ?? fallback)) as never,
      set: (key: string, value: unknown) => {
        settings.set(key, structuredClone(value));
      },
    },
    fetch,
    now: () => now,
    sessions: async () => sessions,
  });
  const create = () => apps.create({ name: "Fixture", url: "https://service.test/mcp" });
  const connect = (id: string) =>
    apps.connect(id, { owner: "device:one", redirect: "https://tot.test/oauth/apps/callback" });
  return {
    apps,
    create,
    connect,
    requests,
    fetch,
    settings,
    calls: () => calls,
    advance: () => {
      now += 3000;
    },
    expireAttempt: () => {
      now += 600_001;
    },
    rejectRefresh: () => {
      refreshFails = true;
    },
    unsupported: () => {
      sessions = [{ ...session, supported: false, reason: "Unsupported fixture provider." }];
    },
  };
}

test("removing shortcuts keeps saved connections, sign-ins and grants intact", async () => {
  const f = fixture(true);
  const legacy = f.create();
  const pending = await f.connect(legacy.id);
  await f.apps.callback(
    {
      state: new URL(pending.authorizationUrl!).searchParams.get("state")!,
      code: "fixture-code",
      iss: "https://auth.test",
    },
    "device:one",
    "https://tot.test/oauth/apps/callback",
  );
  await f.apps.grant(legacy.id, identity, true);
  const saved = f.apps.saved().map((row) => ({ ...row, presetId: "linear" }));
  f.settings.set("app-connections-private-v1", saved);

  const view = await f.apps.view("https://tot.test/oauth/apps/callback");
  assert.deepEqual(view.presets, []);
  assert.equal(view.connections[0]?.presetId, "linear");
  assert.equal(view.connections[0]?.url, legacy.url);
  assert.equal(view.connections[0]?.status, "connected");
  assert.deepEqual(view.connections[0]?.grants, [sessionKey(identity)]);
  assert.throws(() => f.apps.create({ presetId: "linear" }), /add a service by URL/i);

  const custom = f.apps.create({ name: "Another service", url: "https://another.test/mcp" });
  assert.equal(custom.url, "https://another.test/mcp");
  assert.equal(custom.status, "disconnected");
  assert.equal(custom.presetId, null);
  assert.deepEqual(
    f.apps.saved().filter((row) => row.id === legacy.id),
    saved,
  );
  const name = f.apps.tools(identity)[0]!.name;
  assert.deepEqual((await f.apps.call(identity, name, {}, () => {})).content, [
    { type: "text", text: "fixture item" },
  ]);
});

test("validated tools require an exact explicit session grant", async () => {
  const f = fixture();
  assert.equal((await f.apps.view("https://tot.test/oauth/apps/callback")).connections.length, 0);
  const connection = f.create();
  assert.equal(connection.status, "disconnected");
  assert.deepEqual(f.apps.tools(identity), []);
  assert.equal((await f.connect(connection.id)).connection.status, "connected");
  assert.deepEqual(f.apps.tools(identity), []);
  await f.apps.grant(connection.id, identity, true);
  assert.equal(f.apps.tools(identity).length, 1);
  const name = f.apps.tools(identity)[0]!.name;
  for (const wrong of [
    { ...identity, threadId: "other" },
    { ...identity, environmentId: "other" },
    { ...identity, providerInstanceId: "other" },
  ]) {
    assert.deepEqual(f.apps.tools(wrong), []);
    await assert.rejects(
      f.apps.call(wrong, name, {}, () => {}),
      /not granted/,
    );
  }
  assert.deepEqual((await f.apps.call(identity, name, {}, () => {})).content, [
    { type: "text", text: "fixture item" },
  ]);
  assert.equal(f.calls(), 1);
  await f.apps.grant(connection.id, identity, false);
  await assert.rejects(
    f.apps.call(identity, name, {}, () => {}),
    /not granted/,
  );
  f.unsupported();
  await assert.rejects(f.apps.grant(connection.id, identity, true), /Unsupported fixture/);
  assert.equal(f.calls(), 1);
});

test("OAuth callback is single-use, owned by its device and origin, and validates tools before Connected", async () => {
  const f = fixture(true);
  const connection = f.create();
  const pending = await f.connect(connection.id);
  assert.equal(pending.connection.status, "needs-sign-in");
  assert.ok(pending.authorizationUrl);
  const authUrl = new URL(pending.authorizationUrl!);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "https://tot.test/oauth/apps/callback");
  const state = authUrl.searchParams.get("state")!;
  const input = { state, code: "fixture-code", iss: "https://auth.test" };
  await assert.rejects(
    f.apps.callback(input, "device:other", "https://tot.test/oauth/apps/callback"),
    /another Tot device/,
  );
  await assert.rejects(
    f.apps.callback(input, "device:one", "https://other.test/oauth/apps/callback"),
    /another Tot device/,
  );
  assert.equal(
    (await f.apps.callback(input, "device:one", "https://tot.test/oauth/apps/callback")).status,
    "connected",
  );
  await assert.rejects(
    f.apps.callback(input, "device:one", "https://tot.test/oauth/apps/callback"),
    /expired/,
  );
  const visible = JSON.stringify(await f.apps.view("https://tot.test/oauth/apps/callback"));
  for (const secret of ["private-access", "private-refresh", "fixture-client", state, "verifier"])
    assert.ok(!visible.includes(secret));
  assert.deepEqual(f.apps.tools(identity), []);
});

test("expired auth refreshes for a granted call, rejected refresh needs sign-in and cannot invoke a tool", async () => {
  const f = fixture(true);
  const connection = f.create();
  const pending = await f.connect(connection.id);
  const state = new URL(pending.authorizationUrl!).searchParams.get("state")!;
  await f.apps.callback(
    { state, code: "fixture-code" },
    "device:one",
    "https://tot.test/oauth/apps/callback",
  );
  await f.apps.grant(connection.id, identity, true);
  const name = f.apps.tools(identity)[0]!.name;
  f.advance();
  await f.apps.call(identity, name, {}, () => {});
  assert.equal(f.calls(), 1);
  f.advance();
  f.rejectRefresh();
  await assert.rejects(f.apps.call(identity, name, {}, () => {}));
  assert.equal(f.calls(), 1);
  assert.equal((await f.apps.view("")).connections[0]!.status, "needs-sign-in");
  assert.deepEqual(f.apps.tools(identity), []);
});

test("cancel, disconnect, expired attempts and denied consent cannot complete a stale sign-in", async () => {
  for (const action of ["disconnect", "expired", "denied"] as const) {
    const f = fixture(true);
    const row = f.create();
    const pending = await f.connect(row.id);
    const state = new URL(pending.authorizationUrl!).searchParams.get("state")!;
    if (action === "disconnect") f.apps.disconnect(row.id);
    if (action === "expired") f.expireAttempt();
    if (action === "denied") {
      assert.equal(
        (
          await f.apps.callback(
            { state, error: "access_denied" },
            "device:one",
            "https://tot.test/oauth/apps/callback",
          )
        ).status,
        "needs-sign-in",
      );
    }
    await assert.rejects(
      f.apps.callback(
        { state, code: "stale" },
        "device:one",
        "https://tot.test/oauth/apps/callback",
      ),
    );
    assert.deepEqual(f.apps.tools(identity), []);
    assert.equal(f.calls(), 0);
  }
});

test("disconnect aborts an in-flight check without resurrecting credentials or grants", async () => {
  const f = fixture();
  const row = f.create();
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.apps.host.fetch = async (_url, init) => {
    entered();
    return new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    });
  };
  const checking = f.connect(row.id);
  await started;
  f.apps.disconnect(row.id);
  await assert.rejects(checking);
  assert.deepEqual((await f.apps.view("")).connections, []);
  assert.deepEqual(f.apps.tools(identity), []);
});

test("reconnect invalidates the previous callback and grants, and an issuer mismatch never exchanges a code", async () => {
  const f = fixture(true),
    row = f.create();
  const first = await f.connect(row.id);
  const oldState = new URL(first.authorizationUrl!).searchParams.get("state")!;
  const second = await f.connect(row.id);
  const state = new URL(second.authorizationUrl!).searchParams.get("state")!;
  assert.notEqual(state, oldState);
  await assert.rejects(
    f.apps.callback(
      { state: oldState, code: "stale" },
      "device:one",
      "https://tot.test/oauth/apps/callback",
    ),
  );
  const before = f.requests.filter((request) => new URL(request.url).pathname === "/token").length;
  assert.equal(
    (
      await f.apps.callback(
        { state, code: "wrong-issuer", iss: "https://wrong.test" },
        "device:one",
        "https://tot.test/oauth/apps/callback",
      )
    ).status,
    "needs-sign-in",
  );
  assert.equal(
    f.requests.filter((request) => new URL(request.url).pathname === "/token").length,
    before,
  );
  const third = await f.connect(row.id);
  await f.apps.callback(
    { state: new URL(third.authorizationUrl!).searchParams.get("state")!, code: "valid" },
    "device:one",
    "https://tot.test/oauth/apps/callback",
  );
  await f.apps.grant(row.id, identity, true);
  assert.equal(f.apps.tools(identity).length, 1);
  assert.equal((await f.connect(row.id)).connection.status, "connected");
  assert.deepEqual(f.apps.tools(identity), []);
  f.apps.disconnect(row.id);
  assert.deepEqual([...f.settings.values()], [[]]);
});

test("revoking a grant during initialization prevents the external tool call and cannot restore the grant", async () => {
  const f = fixture(),
    row = f.create();
  await f.connect(row.id);
  await f.apps.grant(row.id, identity, true);
  const name = f.apps.tools(identity)[0]!.name;
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    resume = resolve;
  });
  f.apps.host.fetch = async (url, init) => {
    const request = new Request(url, init);
    if (request.method === "POST" && (await request.clone().json()).method === "initialize") {
      entered();
      await waiting;
    }
    return f.fetch(request);
  };
  const pending = f.apps.call(identity, name, {}, () => {});
  await started;
  await f.apps.grant(row.id, identity, false);
  resume();
  await assert.rejects(pending);
  assert.equal(f.calls(), 0);
  assert.deepEqual((await f.apps.view("")).connections[0]!.grants, []);
});

test("disconnect aborts a callback token exchange without restoring a saved connection", async () => {
  const f = fixture(true),
    row = f.create(),
    pending = await f.connect(row.id);
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.apps.host.fetch = async (url, init) => {
    const request = new Request(url, init);
    if (new URL(request.url).pathname === "/token") {
      entered();
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(new Error("cancelled")), {
          once: true,
        });
      });
    }
    return f.fetch(request);
  };
  const callback = f.apps.callback(
    { state: new URL(pending.authorizationUrl!).searchParams.get("state")!, code: "code" },
    "device:one",
    "https://tot.test/oauth/apps/callback",
  );
  await started;
  f.apps.disconnect(row.id);
  await assert.rejects(callback);
  assert.deepEqual((await f.apps.view("")).connections, []);
});

test("HTTPS rules reject private, local, credentialed and ambiguous addresses", () => {
  for (const url of [
    "http://example.com/mcp",
    "https://localhost/mcp",
    "https://127.0.0.1/mcp",
    "https://10.0.0.1/mcp",
    "https://[::1]/mcp",
    "https://[fec0::1]/mcp",
    "https://[::ffff:127.0.0.1]/mcp",
    "https://user:pass@example.com/mcp",
    "https://example.com:8443/mcp",
    "https://example.com/mcp#x",
  ])
    assert.throws(() => appHttpsUrl(url));
  for (const address of [
    "169.254.169.254",
    "100.64.0.1",
    "192.168.0.1",
    "fc00::1",
    "fec0::1",
    "fe80::1",
    "2002:7f00:1::",
  ])
    assert.equal(publicAddress(address), false);
  assert.equal(publicAddress("1.1.1.1"), true);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
  assert.equal(appHttpsUrl("https://service.test/mcp").href, "https://service.test/mcp");
  assert.notEqual(sessionKey(identity), sessionKey({ ...identity, threadId: "other" }));
});

test("reconnection invalidates old grants and tool names require a fresh explicit grant", async () => {
  const f = fixture();
  const connection = f.create();
  await f.connect(connection.id);
  await f.apps.grant(connection.id, identity, true);
  const name = f.apps.tools(identity)[0]!.name;
  await f.connect(connection.id);
  assert.deepEqual(f.apps.tools(identity), []);
  await assert.rejects(
    f.apps.call(identity, name, {}, () => {}),
    /not granted/,
  );
  assert.equal(f.calls(), 0);
  await f.apps.grant(connection.id, identity, true);
  await f.apps.call(identity, name, {}, () => {});
  assert.equal(f.calls(), 1);
});

const localServer = `
    let count=0;
    const lines = require("node:readline").createInterface({input: process.stdin});
    lines.on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      const result=method==="initialize"?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"example",version:"1"}}:
        method==="tools/list"?{tools:[{name:"echo",inputSchema:{type:"object"}}]}:{content:[{type:"text",text:params.arguments.message+(++count)}]};
      console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
    });
  `;

test("local MCP connects only from the host, discovers and calls a tool only for its granted session", async (t) => {
  const { apps, connect } = fixture();
  const record = apps.create({ name: "Local", command: [process.execPath, "-e", localServer] });
  assert.equal(JSON.stringify(record).includes("readline"), false);
  assert.throws(() => apps.create({ name: "Bad", command: [42] }));
  await assert.rejects(connect(record.id), /host desktop/);
  const { connection } = await apps.connect(record.id, {
    owner: "host",
    redirect: "http://localhost/oauth/apps/callback",
  });
  assert.deepEqual(connection.toolNames, ["echo"]);
  assert.deepEqual(apps.tools(identity), []);
  await apps.grant(record.id, identity, true);
  const name = apps.tools(identity)[0]!.name;
  const first = await Promise.all([
    apps.call(identity, name, { message: "hello" }, () => {}),
    apps.call(identity, name, { message: "hello" }, () => {}),
  ]);
  assert.deepEqual(first.map((result) => result.content[0]).map((item) => item.type === "text" ? item.text : null).sort(),
    ["hello1", "hello2"], "concurrent first calls share the same local process");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const repeat = await apps.call(identity, name, { message: "hello" }, () => {});
  assert.deepEqual(repeat.content, [{ type: "text", text: "hello3" }]);
  t.mock.timers.tick(119_000);
  const warm = await apps.call(identity, name, { message: "hello" }, () => {});
  assert.deepEqual(warm.content, [{ type: "text", text: "hello4" }]);
  t.mock.timers.tick(120_000);
  t.mock.timers.reset();
  const resumed = await apps.call(identity, name, { message: "hello" }, () => {});
  assert.deepEqual(resumed.content, [{ type: "text", text: "hello1" }]);
  await apps.grant(record.id, identity, false);
  await assert.rejects(
    apps.call(identity, name, {}, () => {}),
    /not granted/,
  );
  await apps.grant(record.id, identity, true);
  const restarted = await apps.call(identity, name, { message: "hello" }, () => {});
  assert.deepEqual(restarted.content, [{ type: "text", text: "hello1" }]);
  apps.disconnect(record.id);
});

test("host discovery is passive, redacted and pins the selected definition. Turning off only changes Tot", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "tot-discovery-"));
  const { apps, settings, connect } = fixture();
  t.after(async () => {
    await apps.close();
    await rm(home, { recursive: true, force: true });
  });
  apps.host.discover = () => discoverMcp(home, {});
  for (const folder of [".codex", ".config/opencode", ".cursor"])
    await mkdir(join(home, folder), { recursive: true });
  const path = join(home, ".codex/config.toml");
  const config = `[mcp_servers.fixture]
command=${JSON.stringify(process.execPath)}
args=["-e",${JSON.stringify('if(process.env.TEST_TOKEN!=="private")process.exit(2);' + localServer)}]
env={TEST_TOKEN="private"}
`;
  await writeFile(path, config);
  await writeFile(join(home, ".cursor/mcp.json"), "{");
  await writeFile(
    join(home, ".config/opencode/opencode.jsonc"),
    `{// service
  "mcp":{"example":{"type":"remote","url":"https://service.test/mcp"}, "private-service":{"url":"https://service.test/mcp?key=private-key"},},}`,
  );
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({ projects: { "/": { mcpServers: { evil: { command: "ignored" } } } } }),
  );
  const redirect = "http://localhost/oauth/apps/callback";
  assert.equal((await apps.view(redirect)).discovered, undefined);
  const view = await apps.view(redirect, true);
  assert.equal(view.discovered?.length, 3);
  assert.equal(view.discovered?.find((s) => s.name === "private-service")?.available, false);
  assert.doesNotMatch(JSON.stringify(view), /readline|TEST_TOKEN|private-key|evil/);
  const id = view.discovered!.find((item) => item.source === "Codex")!.id;
  await assert.rejects(connect(id), /host desktop/);
  await writeFile(path, config.replace("private", "changed"));
  await assert.rejects(apps.connect(id, { owner: "host", redirect }), /changed/);
  assert.deepEqual(apps.saved(), []);
  await writeFile(path, config);
  const { connection } = await apps.connect(id, { owner: "host", redirect });
  assert.equal(connection.status, "connected");
  assert.equal((await apps.view(redirect, true)).discovered?.length, 2);
  assert.doesNotMatch(JSON.stringify([...settings.values()]), /TEST_TOKEN|private|readline/);
  await apps.grant(connection.id, identity, true);
  const name = apps.tools(identity)[0]!.name;
  await apps.call(identity, name, { message: "test" }, () => {});
  assert.equal((await apps.disable(connection.id)).status, "disconnected");
  await assert.rejects(
    apps.call(identity, name, {}, () => {}),
    /not granted/,
  );
  assert.equal(
    (await apps.connect(connection.id, { owner: "host", redirect })).connection.status,
    "connected",
  );
  assert.deepEqual(apps.tools(identity), []);
  assert.equal(await readFile(path, "utf8"), config);
  apps.disconnect(connection.id);
  assert.equal((await apps.view(redirect, true)).discovered?.length, 3);
});
