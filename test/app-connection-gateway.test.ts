import { mintWorkerCapability } from "../src/worker-capability.ts";
import { WorkerGateway } from "../src/worker-gateway.ts";
import { T3 } from "../src/t3.ts";
import { Store } from "../src/store.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { prepareConnectBackend } from "../scripts/prepare-connect-benchmark.ts";
import {
  appConnectionGateway,
  appSessions,
  oauthCallbackPage,
  supportsAppConnections,
} from "../src/chat/app-connection-gateway.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { AppConnections } from "../src/app-connections.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Pairing, PAIRING_SCOPES } from "../src/pairing.ts";

test("project gateway preserves native tools and enforces signed environment, provider session, active run and compatibility", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-app-gateway-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secret = randomBytes(32).toString("base64url"),
    secretFile = join(directory, "secret");
  await writeFile(secretFile, secret);
  const original = {
    environmentId: "host",
    threadId: "project",
    providerInstanceId: "codex-one",
    runtimeProviderSessionId: "provider-session",
    kind: "project-apps",
  };
  let enabled = true,
    availability = "available";
  let driver = "codex",
    runStatus = "running",
    runtimeSession = "provider-session",
    nativeValid = true,
    externalCalls = 0;
  let duringCall = () => {};
  let configReads = 0;
  let providerConfigUnavailable = false;
  const nativeCalls: string[] = [];
  const pulls = [3, 4, 5].map(number => ({ host: "github.com", repository: "org/repo", number,
    url: "https://github.com/org/repo/pull/" + number, source: "agent" }));
  let originId = "ask-1";
  const browserCalls: string[] = [];
  let browserCatalog = false;
  let activeProviderThreadId: string | null = "provider-thread";
  let queueCatalog = false;
  const queueCalls: unknown[] = [];
  const native = {
    rpc: async (method: string, params?: { name?: string }) => {
      nativeCalls.push(method);
      if (queueCatalog && method === "tools/call") queueCalls.push(params);
      if (!nativeValid) throw new Error("revoked");
      if (params?.name === "link_pull_request") return { structuredContent: pulls[0] };
      if (params?.name === "link_pull_requests") return { structuredContent: {
        linked: [{ host: "github.com", repository: "org/repo", numbers: [4] }],
        alreadyLinked: [{ host: "github.com", repository: "org/repo", numbers: [3] }],
        invalidUrls: ["invalid"],
      } };
      return method === "tools/list"
        ? {
            tools: [
              { name: "native_tool" },
              ...(browserCatalog ? [{ name: "preview_open" }] : []),
              ...(queueCatalog
                ? ["list", "read", "edit", "cancel", "reorder", "promote_to_steer"].map((op) => ({
                    name: "t3_queue_" + op,
                    inputSchema: { type: "object", properties: {} },
                  }))
                : []),
            ],
          }
        : { content: [{ type: "text", text: "native result" }] };
    },
  };
  let store = new Store(directory);
  t.after(() => store.close());
  const chat = {
    rpc: {
      runtime: () => ({ environmentId: "host", secretFile }),
      config: async () => {
        configReads++;
        if (providerConfigUnavailable) throw new Error("Provider configuration unavailable");
        return { providers: [{ instanceId: "codex-one", driver, enabled, installed: true, availability }] };
      },
      request: async () => ({
        thread: { id: "project", projectId: "repo", activeProviderThreadId, pullRequests: pulls },
        providerThreads: [
          {
            id: "provider-thread",
            providerSessionId: runtimeSession,
            providerInstanceId: "codex-one",
            driver,
          },
        ],
        runs: [{ id: "run", providerThreadId: "provider-thread", status: runStatus }],
      }),
    },
    store,
    nativeMcp: {
      projectRequestOrigin: async () => ({ originId, projectId: "repo" }),
      client: () => native,
      projectBrowserCall: async (
        _claims: unknown,
        _projection: unknown,
        name: string,
        _args: unknown,
        current: () => void,
        verify: () => Promise<void>,
        runId?: string,
      ) => {
        current();
        await verify();
        browserCalls.push(name);
        // The exact active run selects its accepted request's acting-for browser binding.
        assert.equal(runId, "run");
        return { content: [{ type: "text", text: "Exact device browser" }] };
      },
    },
  } as unknown as T3ChatCoordinator;
  const apps = {
    tools: () => [{ name: "app_fixture_lookup" }],
    call: async (_identity: unknown, _name: string, _args: unknown, guard: () => Promise<void>) => {
      await guard();
      duringCall();
      await guard();
      externalCalls++;
      return { content: [{ type: "text", text: "app result" }] };
    },
  } as unknown as AppConnections;
  async function request(
    method: string,
    name?: string,
    changes = {},
    args: Record<string, unknown> = {},
  ) {
    const claims = Buffer.from(JSON.stringify({ ...original, ...changes })).toString("base64url");
    const req = {
      method: "POST",
      headers: {
        authorization: `Bearer ${claims}.${createHmac("sha256", secret).update(claims).digest("base64url")}`,
      },
    } as IncomingMessage;
    let status = 0,
      result: any;
    const res = {
      writeHead: (code: number) => {
        status = code;
      },
      end: (bytes: string) => {
        result = bytes ? JSON.parse(bytes) : null;
      },
    } as unknown as ServerResponse;
    const gateway = new WorkerGateway(store, new T3(store), directory, () => null);
    await appConnectionGateway(
      chat,
      apps,
      req,
      res,
      {
        id: 1,
        method,
        ...(name ? { params: { name, arguments: args } } : {}),
      },
      gateway,
    );
    return { status, ...result };
  }
  for (const claims of [
    { sealedWorkspaceCredential: "retired" },
    { threadId: "thread:delegated-task:command%3Amcp%3Aold%3Adelegate-task%3Atot-team-" + "a".repeat(32) },
  ]) {
    assert.equal((await request("tools/call", "native_tool", claims)).status, 403);
  }
  assert.deepEqual(
    (await request("tools/list")).result.tools.map((tool: { name: string }) => tool.name),
    [
      "native_tool",
      "tot_report",
      "tot_proof",
      "tot_routine",
      "tot_project_board",
      "tot_pr_read",
      "tot_office",
      "tot_terminal",
      "tot_skills",
      "tot_shadcn_skill",
      "tot_shadcn_registry",
      "list_issues",
      "read_issue",
      "list_thread_issues",
      "app_fixture_lookup",
    ],
  );
  assert.equal(
    (await request("tools/call", "native_tool")).result.content[0].text,
    "native result",
  );
  assert.deepEqual(
    nativeCalls,
    ["tools/list", "tools/call"],
    "native operations authenticate in their own RPC",
  );
  await request("tools/call", "link_pull_request", {}, { url: pulls[0]!.url });
  originId = "ask-2";
  await request("tools/call", "link_pull_requests", {}, { urls: [pulls[0]!.url, pulls[1]!.url, "invalid"] });
  originId = "observer";
  await request("tools/call", "list_thread_pull_requests");
  await request("tools/call", "link_pull_request", {}, { threadId: "another", url: pulls[0]!.url });
  nativeValid = false;
  await request("tools/call", "link_pull_request", {}, { url: pulls[0]!.url });
  nativeValid = true;
  assert.deepEqual(store.get("pull-request-cards", []).map(card =>
    [card.number, card.associations?.map(link => link.workId)]), [[3, ["ask-1", "ask-2"]], [4, ["ask-2"]]]);
  const skill = await request("tools/call", "tot_shadcn_skill");
  assert.equal(skill.result.structuredContent.document, "SKILL.md");
  assert.match(skill.result.content[0].text, /shadcn\/ui/);
  const reference = await request("tools/call", "tot_shadcn_skill", {}, {
    document: "rules/forms.md",
  });
  assert.match(reference.result.content[0].text, /FieldGroup/);
  assert.equal(
    (await request("tools/call", "tot_shadcn_skill", {}, { document: "../../package.json" }))
      .result.isError,
    true,
  );
  const invalidRegistry = await request(
    "tools/call",
    "tot_shadcn_registry",
    {},
    { item: "https://example.com/component.json" },
  );
  assert.match(invalidRegistry.result.content[0].text, /one public shadcn registry item name/);
  assert.equal(
    (await request("tools/call", "app_fixture_lookup")).result.content[0].text,
    "app result",
  );
  assert.equal(externalCalls, 1);
  assert.deepEqual(
    JSON.parse((await request("tools/call", "list_issues")).result.content[0].text),
    { issues: [], nextOffset: null },
  );
  assert.equal((await request("tools/call", "create_issue")).result.isError, true);
  // A new host instance serves the accepted assignment without a private listener or an earlier tools/list.
  store.set("connection", {
    owner: "tot",
    environmentId: "host",
    endpoint: "http://127.0.0.1:4000",
  });
  store.set("discovery", {
    projects: [{ id: "repo", title: "Repo", workspaceRoot: directory }],
  } as never);
  const at = new Date().toISOString();
  store.put("work", {
    id: "work",
    project_id: "repo",
    coordinator_id: "tot",
    request: "Review",
    prompt: "",
    status: "waiting_for_workers",
    created_at: at,
    updated_at: at,
  });
  const token = mintWorkerCapability(store, {
    workId: "work",
    projectId: "repo",
    environmentId: "host",
    scope: "brief",
  });
  store.set("work-worker-environment:work", "host");
  store.set("workers:work", [
    {
      threadId: "project",
      runId: "run",
      environmentId: "host",
      projectId: "repo",
      status: "running",
      routingReceipt: "native-mcp:receipt",
    },
  ]);
  store.set("native-mcp:receipt", {
    phase: "accepted",
    accepted: { threadId: "project", runId: "run" },
    brief: { message: token },
  } as never);
  store.close();
  store = new Store(directory);
  chat.store = store;
  const payload = {
    capability: token,
    kind: "progress",
    summary: "Verified the requested change.",
  };
  activeProviderThreadId = null;
  const startingTools = (await request("tools/list")).result.tools.map((tool: { name: string }) => tool.name);
  assert.ok(startingTools.includes("tot_report"));
  assert.ok(startingTools.includes("tot_proof"));
  assert.ok(!startingTools.includes("app_fixture_lookup"));
  assert.equal((await request("tools/call", "tot_report", {}, payload)).result.isError, true);
  activeProviderThreadId = "provider-thread";
  // Task reconciliation is retired: project workers report on their own thread instead.
  assert.ok(!startingTools.includes("tot_lifecycle"));
  assert.equal(
    (await request("tools/call", "tot_report", {}, payload)).result.structuredContent.kind,
    "progress",
  );
  assert.equal(
    (await request("tools/call", "tot_report", {}, { ...payload, threadId: "sibling" })).result
      .isError,
    true,
  );
  runtimeSession = "retired";
  assert.equal((await request("tools/call", "tot_report", {}, payload)).result.isError, true);
  runtimeSession = "provider-session";
  queueCatalog = true;
  const queueList = await request("tools/list");
  assert.ok(queueList.result.tools.some((tool: { name: string }) => tool.name === "tot_queue"));
  assert.ok(!queueList.result.tools.some((tool: { name: string }) => tool.name === "t3_queue"));
  await request(
    "tools/call",
    "tot_queue",
    {},
    { action: "promote_to_steer", queuedRunId: "queued", targetRunId: "active" },
  );
  assert.deepEqual(queueCalls, [
    {
      name: "t3_queue_promote_to_steer",
      arguments: { queuedRunId: "queued", targetRunId: "active" },
    },
  ]);
  queueCatalog = false;
  browserCatalog = true;
  const browserNames = (await request("tools/list")).result.tools.map(
    (tool: { name: string }) => tool.name,
  );
  assert.ok(browserNames.includes("tot_browser_open"));
  assert.ok(browserNames.includes("tot_browser_claim"));
  assert.ok(browserNames.includes("tot_browser_release"));
  const beforeBrowser = configReads;
  assert.equal(browserNames.includes("preview_open"), false);
  assert.equal(
    (await request("tools/call", "tot_browser_open")).result.content[0].text,
    "Exact device browser",
  );
  assert.equal(configReads, beforeBrowser, "browser calls check the run without reloading unrelated provider configuration");
  assert.equal(
    (await request("tools/call", "preview_open")).result.content[0].text,
    "Exact device browser",
  );
  runStatus = "completed";
  assert.equal((await request("tools/call", "tot_browser_open")).result.isError, true);
  runtimeSession = "replacement";
  runStatus = "running";
  assert.equal((await request("tools/call", "tot_browser_open")).result.isError, true);
  assert.deepEqual(
    browserCalls,
    ["tot_browser_open", "preview_open"],
    "legacy aliases cannot bypass device routing or session checks",
  );
  runtimeSession = "provider-session";
  browserCatalog = false;
  assert.equal(
    (await request("tools/list", undefined, { environmentId: "elsewhere" })).status,
    403,
  );
  runtimeSession = "replacement";
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  runtimeSession = "provider-session";
  runStatus = "completed";
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  runStatus = "running";
  driver = "unknown";
  assert.deepEqual(
    (await request("tools/list")).result.tools.map((tool: { name: string }) => tool.name),
    [
      "native_tool",
      "tot_report",
      "tot_proof",
      "tot_routine",
      "tot_project_board",
      "tot_pr_read",
      "tot_office",
      "tot_terminal",
      "tot_skills",
      "tot_shadcn_skill",
      "tot_shadcn_registry",
      "list_issues",
      "read_issue",
      "list_thread_issues",
    ],
  );
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  driver = "codex";
  nativeValid = false;
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  assert.equal((await request("tools/call", "tot_shadcn_skill")).result.isError, true);
  assert.equal((await request("tools/call", "tot_shadcn_registry")).result.isError, true);
  assert.equal(externalCalls, 1);
  nativeValid = true;
  for (const supported of [
    "codex",
    "claudeAgent",
    "opencode",
    "cursor",
    "pi",
    "muse",
    "grok",
    "antigravity",
    "acpRegistry",
  ]) {
    driver = supported;
    const tools = (await request("tools/list")).result.tools.map(
      (tool: { name: string }) => tool.name,
    );
    assert.ok(tools.includes("tot_shadcn_registry"), supported);
    assert.ok(tools.includes("app_fixture_lookup"), supported);
    assert.equal(
      (await request("tools/call", "app_fixture_lookup")).result.content[0].text,
      "app result",
      supported,
    );
  }
  const count = externalCalls;
  enabled = false;
  const disabledTools = (await request("tools/list")).result.tools.map(
    (tool: { name: string }) => tool.name,
  );
  assert.ok(disabledTools.includes("tot_shadcn_registry"));
  assert.ok(!disabledTools.includes("app_fixture_lookup"));
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  enabled = true;
  providerConfigUnavailable = true;
  const builtInTools = (await request("tools/list")).result.tools.map(
    (tool: { name: string }) => tool.name,
  );
  assert.ok(builtInTools.includes("native_tool"));
  assert.ok(builtInTools.includes("tot_shadcn_registry"));
  assert.ok(!builtInTools.includes("app_fixture_lookup"));
  providerConfigUnavailable = false;
  availability = "unavailable";
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  availability = "available";
  duringCall = () => {
    enabled = false;
  };
  assert.equal((await request("tools/call", "app_fixture_lookup")).result.isError, true);
  assert.equal(externalCalls, count);
  enabled = true;
  runtimeSession = "replacement";
  assert.equal((await request("tools/list")).result.isError, true);
  assert.equal(externalCalls, count);
  assert.ok(nativeCalls.includes("ping"));
});

test("session choices exclude private coordination and children and label unsupported providers", async () => {
  const rows = [
    { id: "tot", providerInstanceId: "codex-one", title: "Main", archivedAt: null, lineage: {} },
    { id: "project", providerInstanceId: "pi", title: "Project", archivedAt: null, lineage: {} },
    {
      id: "child",
      providerInstanceId: "codex-one",
      archivedAt: null,
      lineage: { relationshipToParent: "subagent" },
    },
    { id: "tot-background:private", archivedAt: null, lineage: {} },
  ];
  const chat = {
    active: () => true,
    session: () => ({ threadId: "tot" }),
    rpc: {
      runtime: () => ({ environmentId: "host" }),
      shellSnapshot: async () => ({ threads: rows }),
      config: async () => ({
        providers: [
          { instanceId: "codex-one", driver: "codex", enabled: true, installed: true },
          { instanceId: "pi", driver: "unknown", enabled: true, installed: true },
        ],
      }),
    },
  } as unknown as T3ChatCoordinator;
  const sessions = await appSessions(chat);
  assert.deepEqual(
    sessions.map((row) => [row.title, row.supported]),
    [
      ["Tot conversation", true],
      ["Project", false],
    ],
  );
  assert.match(sessions[1]!.reason, /does not have a verified/);
  assert.equal(supportsAppConnections("unknown"), false);
  assert.equal(supportsAppConnections("cursor"), true);
});

test("paired remote lifecycle routes retain exact device identity, settings scope and revocation checks", async () => {
  const token = randomBytes(32).toString("base64url");
  const { createHash } = await import("node:crypto");
  const device = {
    deviceId: "phone-one",
    instanceId: "host-one",
    endpoint: "https://tot.test",
    origin: "https://tot.test",
    label: "Phone",
    deviceLabel: "Phone",
    scopes: PAIRING_SCOPES,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    revokedAt: null as number | null,
    tokenHash: createHash("sha256").update(token).digest("hex"),
  };
  const values = new Map<string, unknown>([
    ["pairing:instanceId", "host-one"],
    ["pairing:devices", [device]],
  ]);
  const store = {
    get: (key: string, fallback = null) => values.get(key) ?? fallback,
    set: (key: string, value: unknown) => values.set(key, value),
  } as unknown as Store;
  const pairing = new Pairing(store, {
    endpoint: "https://tot.test",
    localOrigins: new Set(["http://127.0.0.1:4317"]),
  });
  pairing.requireRemoteDevices = true;
  const res = { setHeader() {} } as unknown as ServerResponse<IncomingMessage> & {
    req: IncomingMessage;
  };
  for (const path of ["create", "connect", "disconnect", "grant", "callback"]) {
    const req = {
      method: "POST",
      headers: {
        host: "tot.test",
        origin: "https://tot.test",
        "sec-fetch-site": "same-origin",
        cookie: `tot-device=${token}`,
      },
    } as IncomingMessage;
    const url = new URL(`/api/app-connections/${path}`, "https://tot.test");
    assert.equal((await pairing.guard(req, res, url))!.device!.deviceId, "phone-one");
    device.revokedAt = Date.now();
    await assert.rejects(pairing.guard(req, res, url), /Approve this device/);
    device.revokedAt = null;
    const original = device.scopes;
    device.scopes = ["read"];
    await assert.rejects(pairing.guard(req, res, url), /not been approved/);
    device.scopes = original;
  }
});

test("pinned backend patch applies with zero fuzz and routes exact project identities without changing the native credential", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "tot-app-pin-check-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = prepareConnectBackend(join(directory, "source"), true);
  const secret = randomBytes(32).toString("base64url"),
    secretFile = join(directory, "secret");
  await writeFile(secretFile, secret);
  const prior = { ...process.env };
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:4317/chat/mcp";
  process.env.TOT_CHAT_GATEWAY_SECRET_FILE = secretFile;
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = join(directory, "instructions");
  t.after(() => {
    for (const key of [
      "TOT_CHAT_GATEWAY_URL",
      "TOT_CHAT_GATEWAY_SECRET_FILE",
      "TOT_CHAT_INSTRUCTIONS_FILE",
    ]) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
  });
  const policy = await import(
    pathToFileURL(join(root, "packages/provider-core/src/server/runtimeInstructions.ts")).href
  );
  let source = await readFile(
    join(root, "packages/provider-core/src/server/McpProviderSessions.ts"),
    "utf8",
  );
  source = source.replace(/^import.*;\n/gm, "").replace(/^export /gm, "");
  const Effect = {
    gen: (fn: () => Generator) => {
      const gen = fn();
      let step = gen.next();
      while (!step.done) step = gen.next(step.value);
      return step.value;
    },
  };
  const Ref = {
    // eslint-disable-next-line require-yield -- mirrors Effect's Ref.make, which is consumed with yield* and returns without yielding
    make: function* (value: unknown) {
      return { value };
    },
    update: (ref: { value: unknown }, fn: (value: unknown) => unknown) => {
      ref.value = fn(ref.value);
    },
  };
  const Context = {
    Service: () => () =>
      class {
        static of(value: unknown) {
          return value;
        }
      },
  };
  const Layer = { effect: (_tag: unknown, value: unknown) => value };
  const layer = new Function(
    "createHmac",
    "readFileSync",
    "isTotConversationThread",
    "Effect",
    "Ref",
    "Context",
    "Layer",
    stripTypeScriptTypes(source) + "\nreturn layer;",
  )(
    createHmac,
    (await import("node:fs")).readFileSync,
    policy.isTotConversationThread,
    Effect,
    Ref,
    Context,
    Layer,
  );
  const config = {
    environmentId: "host",
    threadId: "project",
    providerSessionId: "credential",
    providerInstanceId: "codex-one",
    endpoint: "http://127.0.0.1:1234/mcp",
    authorizationHeader: "Bearer original-native-private",
    browserToolsAvailable: true,
  };
  // Read the map passed through the actual patched Ref.update rather than matching patch text.
  let saved: any;
  Ref.update = (ref, fn) => {
    ref.value = fn(ref.value);
    saved = (ref.value as Map<string, unknown>).get(config.threadId);
  };
  layer.set(config, "runtime-session", "/project");
  assert.equal(saved.endpoint, "http://127.0.0.1:4317/chat/apps-mcp");
  const [payload, signature] = saved.authorizationHeader.slice(7).split(".");
  assert.equal(signature, createHmac("sha256", secret).update(payload).digest("base64url"));
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  assert.deepEqual(claims, {
    kind: "project-apps",
    environmentId: "host",
    threadId: "project",
    mcpCredentialId: "credential",
    nativeAuthorizationHeader: config.authorizationHeader,
    runtimeProviderSessionId: "runtime-session",
    providerInstanceId: "codex-one",
  });
  assert.equal(saved.browserToolsAvailable, true);
  assert.equal(saved.nativeAuthorizationHeader, config.authorizationHeader);
  layer.set(saved, "runtime-session", "/project");
  assert.equal(saved.nativeAuthorizationHeader, config.authorizationHeader);
  assert.equal(
    JSON.parse(
      Buffer.from(saved.authorizationHeader.slice(7).split(".")[0], "base64url").toString(),
    ).nativeAuthorizationHeader,
    config.authorizationHeader,
  );
  layer.set(config, "runtime-session", join(directory, "workspace"));
  assert.equal(saved.endpoint, "http://127.0.0.1:4317/chat/mcp");
  delete process.env.TOT_CHAT_GATEWAY_URL;
  layer.set(config, "runtime-session", "/project");
  assert.deepEqual(saved, config);
});

test("OAuth landing page submits a same-origin callback without exposing its query", () => {
  const callback = oauthCallbackPage();
  assert.ok(callback.html.includes("credentials:'same-origin'"));
  assert.ok(callback.html.includes("'x-tot-request':'1'"));
  assert.ok(callback.html.includes("history.replaceState"));
});
