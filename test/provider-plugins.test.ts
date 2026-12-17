import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pluginFixture } from "./fixtures/provider-plugins.ts";
import { runNative } from "../src/provider-plugins.ts";

test("Claude discovery, install, disable, enable and removal reflect native user state", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const view = await f.manager.list("fixture", true);
  assert.deepEqual(view.entries[0], {
    id: "sample@fixture",
    kind: "plugin",
    scope: "user",
    state: "available",
    version: "1.0.0",
    actions: ["install"],
  });
  const installed = await f.manager.change(await f.request(), true);
  assert.equal(installed.outcome, "confirmed");
  assert.equal(installed.view?.entries[0]?.state, "installed");
  const command = f.calls.find((c) => c.args[1] === "install" && !c.args.includes("--help"))!;
  assert.deepEqual(command.args, [
    "plugin",
    "install",
    "sample@fixture",
    "--scope",
    "user",
    "--json",
  ]);
  assert.equal(command.env.CLAUDE_CONFIG_DIR, join(f.home, "profile"));
  assert.equal(
    (await f.manager.change(await f.request("disable"), true)).view?.entries[0]?.state,
    "disabled",
  );
  assert.equal(
    (await f.manager.change(await f.request("enable"), true)).view?.entries[0]?.state,
    "installed",
  );
  const removed = await f.manager.change(await f.request("remove"), true);
  assert.equal(removed.outcome, "confirmed");
  assert.deepEqual(
    removed.view?.entries.map((e) => e.id),
    ["test-skill"],
  );
  assert.deepEqual(
    f.calls.find((c) => c.args[1] === "uninstall" && !c.args.includes("--help"))?.args,
    ["plugin", "uninstall", "sample@fixture", "--scope", "user", "--json", "--keep-data"],
  );
});

test("Codex uses add/remove rather than a universal plugin command", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  const installed = await f.manager.change(await f.request(), true);
  assert.equal(installed.outcome, "confirmed");
  assert.deepEqual(f.calls.find((c) => c.args[1] === "add" && !c.args.includes("--help"))?.args, [
    "plugin",
    "add",
    "sample@fixture",
    "--json",
  ]);
  assert.deepEqual(installed.view?.entries[0]?.actions, ["remove"]);
  assert.equal((await f.manager.change(await f.request("remove"), true)).outcome, "confirmed");
});

test("explicit refresh reads changed native state instead of the cached listing", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  const original = await f.manager.list("fixture");
  assert.equal(
    original.entries.some((entry) => entry.kind === "plugin"),
    false,
  );
  f.setInstalled(true);
  assert.equal(await f.manager.list("fixture"), original);
  const refreshed = await f.manager.list("fixture", false, true);
  assert.equal(refreshed.entries.find((entry) => entry.kind === "plugin")?.state, "installed");
  assert.equal(await f.manager.list("fixture"), refreshed);
});

test("exit success without a state change remains unconfirmed; native failure stays a failure", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  f.setNoEffect(true);
  assert.equal((await f.manager.change(await f.request(), true)).outcome, "unconfirmed");
  f.setFailure(true);
  await assert.rejects(f.manager.change(await f.request(), true), /Native provider exit 1/);
});

test("host permission, active work, invalid scope, stale profile and identifiers fail closed", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const request = await f.request();
  await assert.rejects(f.manager.change(request, false), /host computer/);
  await assert.rejects(
    f.manager.change({ ...request, scope: "project" } as never, true),
    /user-scope/,
  );
  f.setBusy(true);
  await assert.rejects(f.manager.change(request, true), /current work/);
  f.setBusy(false);
  await assert.rejects(
    f.manager.change({ ...request, id: "--scope=project" }, true),
    /identifier|available/,
  );
  f.config.settings!.providerInstances!.fixture!.config = {
    binaryPath: "/changed",
    homePath: "/changed",
  };
  await assert.rejects(f.manager.change(request, true), /profile changed/);
  assert.equal(f.calls.filter((c) => c.args[1] === "install").length, 0);
});

test("private native environment and custom launch settings never fall back to another profile", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const instance = f.config.settings!.providerInstances!.fixture!;
  instance.environment = [{ name: "CLAUDE_CONFIG_DIR", valueRedacted: true, sensitive: true }];
  await assert.rejects(f.manager.list("fixture"), /private environment/);
  instance.environment = [];
  instance.config = { launchArgs: "--settings private.json" };
  const view = await f.manager.list("fixture");
  assert.equal(view.capabilities[0]?.support, "manual");
  assert.match(view.notice, /Custom launch/);
  assert.equal(f.calls.length, 0);
});

test("Context resolves the managed Codex rollout home without private environment values", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  const provider = f.config.providers[0]!;
  const instance = f.config.settings!.providerInstances!.fixture!;
  assert.equal(await f.manager.contextHome("fixture"), join(f.home, "profile"));
  instance.config = { homePath: join(f.home, "profile"), launchArgs: "--custom" };
  assert.equal(await f.manager.contextHome("fixture"), undefined);
  instance.environment = [{ name: "FIXTURE_PRIVATE_VALUE", valueRedacted: true, sensitive: true }];
  await assert.rejects(f.manager.contextHome("fixture"), /private environment/);
  provider.runtimePaths = {
    homePath: join(f.home, "shared"),
    shadowHomePath: join(f.home, "shadow"),
  };
  assert.equal(await f.manager.contextHome("fixture"), provider.runtimePaths.homePath);
  assert.equal(await f.manager.contextHome("another-profile"), undefined);
  provider.runtimePaths = { ...provider.runtimePaths, homePath: "relative" };
  assert.equal(await f.manager.contextHome("fixture"), undefined);
  provider.driver = "claudeAgent";
  assert.equal(await f.manager.contextHome("fixture"), undefined);
  assert.equal(f.calls.length, 0);
});

test("OpenCode config queues packages, preserves unrelated settings and removes exact references", async (t) => {
  const f = await pluginFixture("opencode");
  t.after(f.cleanup);
  const file = join(f.home, "config/opencode/opencode.json");
  await mkdir(join(f.home, "config/opencode"), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({ provider: { private: "fixture-secret" }, plugin: ["existing@1.0.0"] }),
  );
  const result = await f.manager.change(await f.request("install", "example@1.2.3"), true);
  assert.equal(result.outcome, "confirmed");
  assert.match(result.message, /configured.*install it at its next start/);
  assert.equal(result.view?.entries.find((e) => e.id === "example@1.2.3")?.state, "configured");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    provider: { private: "fixture-secret" },
    plugin: ["existing@1.0.0", "example@1.2.3"],
  });
  assert.equal(JSON.stringify(result).includes("fixture-secret"), false);
  await f.manager.change(await f.request("remove", "example@1.2.3"), true);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).plugin, ["existing@1.0.0"]);
});

test("Cursor HTTPS registration preserves secrets and never connects to the service", async (t) => {
  const f = await pluginFixture("cursor");
  t.after(f.cleanup);
  const file = join(f.home, ".cursor/mcp.json");
  await mkdir(join(f.home, ".cursor"));
  await writeFile(
    file,
    JSON.stringify({
      mcpServers: {
        existing: { url: "https://old.example/mcp", headers: { Authorization: "fixture-secret" } },
      },
      other: true,
    }),
  );
  const request = {
    ...(await f.request()),
    kind: "mcp" as const,
    id: "docs",
    url: "https://docs.example/mcp",
  };
  const result = await f.manager.change(request, true);
  assert.equal(result.outcome, "confirmed");
  assert.equal(result.view?.entries.find((e) => e.id === "docs")?.state, "configured");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).mcpServers.docs, {
    url: "https://docs.example/mcp",
  });
  assert.equal(
    JSON.parse(await readFile(file, "utf8")).mcpServers.existing.headers.Authorization,
    "fixture-secret",
  );
  assert.equal(JSON.stringify(result).includes("fixture-secret"), false);
  assert.equal(f.calls.length, 0);
  for (const url of [
    "http://unsafe.example",
    "https://user:secret@example.com/mcp",
    "https://example.com/mcp?token=secret",
    "https://example.com/mcp#secret",
  ])
    await assert.rejects(f.manager.change({ ...request, id: "other", url }, true), /HTTPS/);
});

test("JSONC and symlinked native configs are preserved", async (t) => {
  const f = await pluginFixture("opencode");
  t.after(f.cleanup);
  const dir = join(f.home, "config/opencode");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "opencode.jsonc"), "{ /* keep */ }");
  await assert.rejects(f.manager.list("fixture"), /JSONC/);
  assert.equal(await readFile(join(dir, "opencode.jsonc"), "utf8"), "{ /* keep */ }");
  const cursor = await pluginFixture("cursor");
  t.after(cursor.cleanup);
  await mkdir(join(cursor.home, ".cursor"));
  await writeFile(join(cursor.home, "other.json"), "{}");
  await symlink(join(cursor.home, "other.json"), join(cursor.home, ".cursor/mcp.json"));
  await assert.rejects(cursor.manager.list("fixture"), /regular JSON/);
});

test("unknown listing formats cannot manufacture removal success", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  f.manager.host.run = async () => "{}";
  const view = await f.manager.list("fixture");
  assert.equal(view.capabilities[0]?.support, "manual");
  assert.deepEqual(
    view.entries.map((e) => e.id),
    ["test-skill"],
  );
});

test("every pinned driver is represented; ACP never implies a universal plugin installer", async (t) => {
  const drivers = [
    "codex",
    "claudeAgent",
    "cursor",
    "grok",
    "opencode",
    "antigravity",
    "pi",
    "muse",
    "acpRegistry",
  ];
  for (const driver of drivers) {
    const f = await pluginFixture(driver);
    t.after(f.cleanup);
    const view = await f.manager.list("fixture");
    assert.equal(view.driver, driver);
    assert.deepEqual(
      view.capabilities.map((c) => c.kind),
      ["plugin", "mcp", "skill"],
    );
    if (driver === "acpRegistry") {
      assert.equal(view.capabilities[0]?.support, "manual");
      assert.deepEqual(view.capabilities[0]?.actions, []);
    }
  }
});

test("native process errors with secret output do not escape to callers", async () => {
  await assert.rejects(
    runNative({
      binary: process.execPath,
      args: ["-e", "process.stderr.write('fixture-private-token');process.exit(2)"],
      cwd: process.cwd(),
      env: {},
    }),
    (error) => {
      assert.match(String(error), /Native provider exit 2/);
      assert.equal(String(error).includes("fixture-private-token"), false);
      return true;
    },
  );
});

test("Muse and Antigravity installation reconcile qualified marketplace selectors to native IDs", async (t) => {
  for (const [driver, id] of [
    ["muse", "sample@fixture"],
    ["antigravity", "sample@antigravity-plugins-official"],
  ]) {
    const f = await pluginFixture(driver);
    t.after(f.cleanup);
    const result = await f.manager.change(await f.request("install", id), true);
    assert.equal(result.outcome, "confirmed");
    assert.equal(result.view?.entries[0]?.id, "sample");
  }
});

test("project installs stay read-only and unknown native records fail closed", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  f.manager.host.run = async (command) =>
    command.args.includes("--help")
      ? "--json --available --scope"
      : JSON.stringify([{ id: "project@fixture", scope: "project", enabled: true, version: "1" }]);
  const view = await f.manager.list("fixture");
  assert.deepEqual(view.entries[0]?.actions, []);
  assert.equal(view.entries[0]?.scope, "project");
  await assert.rejects(
    f.manager.change({ ...(await f.request("remove", "project@fixture")) }, true),
    /not manageable/,
  );
  f.manager.host.run = async (command) =>
    command.args.includes("--help") ? "--json" : JSON.stringify([{ unexpectedName: "unknown" }]);
  assert.equal((await f.manager.list("fixture")).capabilities[0]?.support, "manual");
});

test("two Tot instances sharing a native profile cannot mutate it concurrently", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const request = await f.request();
  const original = f.manager.host.run!;
  let unblock!: () => void;
  let started!: () => void;
  const inMutation = new Promise<void>((resolve) => {
    started = resolve;
  });
  const held = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  f.manager.host.run = async (command) => {
    if (command.args[1] === "install" && !command.args.includes("--help")) {
      started();
      await held;
    }
    return original(command);
  };
  const first = f.manager.change(request, true);
  await inMutation;
  try {
    await assert.rejects(f.manager.change(request, true), /Another action/);
  } finally {
    unblock();
  }
  assert.equal((await first).outcome, "confirmed");
});

test("auth overlays and relative paths require native management rather than changing scope", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  const instance = f.config.settings!.providerInstances!.fixture!;
  instance.config = {
    homePath: join(f.home, "shared"),
    shadowHomePath: join(f.home, "private-auth"),
  };
  const view = await f.manager.list("fixture");
  assert.equal(view.capabilities[0]?.support, "manual");
  assert.match(view.notice, /auth-overlay/);
  instance.config = { homePath: "relative-profile" };
  await assert.rejects(f.manager.list("fixture", false, true), /Relative provider paths/);
});

test("paired readers can inspect the manager route but cannot authorize its mutation", async (t) => {
  const { Store } = await import("../src/store.ts");
  const { Pairing } = await import("../src/pairing.ts");
  const { IncomingMessage, ServerResponse } = await import("node:http");
  const { Socket } = await import("node:net");
  const f = await pluginFixture("cursor");
  t.after(f.cleanup);
  const store = new Store(f.home);
  t.after(() => store.close());
  const pairing = new Pairing(store, { endpoint: "https://host.example", localOrigins: new Set() });
  const grant = pairing.approve({ origin: "https://client.example", access: "read" });
  const exchange = new IncomingMessage(new Socket());
  exchange.method = "POST";
  exchange.headers = {
    origin: "https://client.example",
    "x-tot-instance": pairing.instanceId,
    "content-type": "application/json",
  };
  exchange.push(JSON.stringify({ code: grant.code, deviceLabel: "Fixture reader" }));
  exchange.push(null);
  const response = new ServerResponse(exchange);
  let body = "";
  t.mock.method(response, "end", (data?: string) => {
    body = data ?? "";
    return response;
  });
  await pairing.guard(exchange, response, new URL("https://host.example/pairing/exchange"));
  const auth = JSON.parse(body);
  const req = new IncomingMessage(new Socket());
  req.method = "GET";
  req.headers = {
    origin: "https://client.example",
    "x-tot-instance": pairing.instanceId,
    authorization: `Bearer ${auth.accessToken}`,
  };
  const read = await pairing.guard(
    req,
    new ServerResponse(req),
    new URL("https://host.example/api/provider-plugins?instanceId=fixture"),
  );
  assert.equal(read?.device?.deviceId, auth.deviceId);
  req.method = "POST";
  await assert.rejects(
    pairing.guard(
      req,
      new ServerResponse(req),
      new URL("https://host.example/api/provider-plugins/action"),
    ),
    /not been approved/,
  );
});

test("Claude skills-directory and synced plugins are listed without package actions", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  f.manager.host.run = async (command) =>
    command.args.includes("--help")
      ? "--json --available"
      : JSON.stringify([
          { id: "standalone@skills-dir", scope: "user", enabled: true, version: "unknown" },
          { id: "account@synced", scope: "synced", enabled: true, version: "1" },
          { id: "real@marketplace", scope: "user", enabled: true, version: "1" },
        ]);
  const view = await f.manager.list("fixture");
  assert.deepEqual(view.entries[0]?.actions, []);
  assert.deepEqual(view.entries[1]?.actions, []);
  assert.deepEqual(view.entries[2]?.actions, ["remove", "disable", "update"]);
});

test("native HOME and explicit OpenCode config targets are the scopes shown for review", async (t) => {
  const f = await pluginFixture();
  t.after(f.cleanup);
  const alternate = join(f.home, "alternate");
  const instance = f.config.settings!.providerInstances!.fixture!;
  instance.config = { binaryPath: "/fixture/native" };
  instance.environment = [{ name: "HOME", value: alternate }];
  assert.equal((await f.manager.list("fixture")).profile, join(alternate, ".claude"));
  const oc = await pluginFixture("opencode");
  t.after(oc.cleanup);
  const file = join(oc.home, "custom.json");
  oc.config.settings!.providerInstances!.fixture!.environment = [
    { name: "OPENCODE_CONFIG", value: file },
  ];
  const view = await oc.manager.list("fixture");
  assert.equal(view.profile, file);
  await oc.manager.change(await oc.request("install", "sample@1.0.0"), true);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).plugin, ["sample@1.0.0"]);
});

test("Grok flat catalog distinguishes available, owned and inherited plugins and verifies toggles", async (t) => {
  const f = await pluginFixture("grok");
  t.after(f.cleanup);
  let enabled = true,
    installed = true;
  f.manager.host.run = async (command) => {
    if (command.args.includes("--help")) return "--json --available --keep-data";
    if (command.args[0] === "inspect")
      return JSON.stringify({
        plugins: [
          ...(installed ? [{ name: "owned", path: "/fixture/owned", scope: "user", enabled }] : []),
          { name: "inherited", path: "/claude/inherited", scope: "user", enabled: true },
        ],
      });
    const action = command.args[1];
    if (action === "list")
      return JSON.stringify([
        ...(installed
          ? [
              {
                status: "installed",
                name: "owned",
                path: "/fixture/owned",
                repo_key: "own-repo",
                version: "1",
              },
            ]
          : []),
        ...(command.args.includes("--available")
          ? [
              {
                status: "available",
                name: "vercel",
                marketplace: "xAI Official",
                description: "Native Grok deployment tools",
              },
            ]
          : []),
      ]);
    if (action === "disable") enabled = false;
    if (action === "enable") enabled = true;
    if (action === "uninstall") {
      assert.deepEqual(command.args, ["plugin", "uninstall", "owned", "--keep-data"]);
      installed = false;
    }
    return "";
  };
  const view = await f.manager.list("fixture", true);
  assert.equal(view.entries.find((e) => e.id === "vercel@xAI Official")?.state, "available");
  assert.deepEqual(view.entries.find((e) => e.id === "inherited")?.actions, []);
  const request = {
    instanceId: "fixture",
    profileKey: view.profileKey,
    kind: "plugin" as const,
    id: "owned",
    scope: "user" as const,
  };
  assert.equal(
    (await f.manager.change({ ...request, action: "disable" }, true)).outcome,
    "confirmed",
  );
  assert.equal(
    (await f.manager.change({ ...request, action: "enable" }, true)).outcome,
    "confirmed",
  );
  assert.equal(
    (await f.manager.change({ ...request, action: "remove" }, true)).outcome,
    "confirmed",
  );
  await assert.rejects(
    f.manager.change({ ...request, id: "vercel@xAI Official", action: "install" }, true),
    /trust step/,
  );
});

test("Muse discovery retains installed packages beside available marketplace entries", async (t) => {
  const f = await pluginFixture("muse");
  t.after(f.cleanup);
  f.setInstalled(true);
  const native = f.manager.host.run!;
  f.manager.host.run = async (command) =>
    command.args.includes("--available") && !command.args.includes("--help")
      ? JSON.stringify({
          available: [
            {
              name: "another",
              marketplace: "fixture",
              status: "available",
              description: "Native Muse app",
            },
          ],
        })
      : native(command);
  const view = await f.manager.list("fixture", true);
  assert.equal(view.entries.find((e) => e.id === "sample")?.state, "installed");
  assert.equal(view.entries.find((e) => e.id === "another@fixture")?.state, "available");
});

test("existing Codex account apps are listed read-only without install or login", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  f.manager.host.codexApps = async (launch) => {
    assert.equal(launch.env.CODEX_HOME, join(f.home, "profile"));
    return [
      { id: "connector_drive", runtimeName: "Google Drive", enabled: true, callable: true },
      { id: "connector_disabled", runtimeName: "Disabled app", enabled: false, callable: false },
    ];
  };
  const view = await f.manager.list("fixture");
  assert.deepEqual(
    view.entries
      .filter((entry) => entry.kind === "app")
      .map((entry) => ({
        id: entry.id,
        state: entry.state,
        callable: entry.runtimeCallable,
        actions: entry.actions,
      })),
    [
      { id: "connector_drive", state: "configured", callable: true, actions: [] },
      { id: "connector_disabled", state: "disabled", callable: false, actions: [] },
    ],
  );
  assert.ok(
    f.calls.every((call) => call.args[1] === "list"),
    "discovery runs no account mutations",
  );
  assert.ok(
    !f.calls.some((call) => call.args.includes("marketplace")),
    "installed view skips optional catalog decoration",
  );
});

test("installed Codex packages use cached display metadata and exact-name app artwork without claiming setup failed", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  f.setInstalled(true);
  const root = join(f.home, "profile/plugins/cache/fixture/sample/1.0.0/.codex-plugin");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "plugin.json"),
    JSON.stringify({
      name: "sample",
      interface: { displayName: "Sample Product", shortDescription: "Provider maintained" },
    }),
  );
  const run = f.manager.host.run!;
  f.manager.host.run = async (command) => {
    const raw = await run(command);
    if (command.args[1] !== "list" || command.args.includes("--help")) return raw;
    const value = JSON.parse(raw);
    value.installed = value.installed.map((row: Record<string, unknown>) => ({
      ...row,
      authPolicy: "ON_INSTALL",
    }));
    return JSON.stringify(value);
  };
  f.manager.host.codexApps = async () => [
    {
      id: "connected-app",
      runtimeName: "Sample Product",
      name: "Sample Product",
      icon: "https://example.com/logo.png",
      enabled: false,
      callable: false,
    },
  ];
  const view = await f.manager.list("fixture");
  const plugin = view.entries.find((entry) => entry.kind === "plugin")!;
  assert.equal(plugin.id, "sample@fixture");
  assert.equal(plugin.name, "Sample Product");
  assert.equal(plugin.icon, "https://example.com/logo.png");
  assert.equal(plugin.state, "installed");
  assert.ok(!plugin.setupRequired);
  assert.equal(view.entries.find((entry) => entry.kind === "app")?.state, "disabled");
  assert.ok(f.calls.every((call) => call.args[1] === "list"));
});

test("unavailable Codex account discovery preserves plugins and reports the failure", async (t) => {
  const f = await pluginFixture("codex");
  t.after(f.cleanup);
  f.setInstalled(true);
  f.manager.host.codexApps = async () => {
    throw new Error("private native error");
  };
  const view = await f.manager.list("fixture");
  assert.ok(
    view.entries.some((entry) => entry.id === "sample@fixture" && entry.state === "installed"),
  );
  assert.match(view.notice, /Connected Codex apps could not be read/);
  assert.ok(
    view.warnings?.some((warning) => warning.includes("Connected Codex apps could not be read")),
  );
  assert.doesNotMatch(JSON.stringify(view), /private native error/);
});
