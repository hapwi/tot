import test from "node:test";
import assert from "node:assert/strict";
import { AUTOMATIC_CHECK_MS, ProviderMaintenance } from "../src/provider-maintenance.ts";
import type { ProviderMaintenanceHost } from "../src/provider-maintenance.ts";
import {
  noticeRows,
  noticeTitle,
  providerGroups,
  rememberDismissed,
  updateKey,
  updateOutcome,
  type ProviderMaintenanceView,
  type ProviderRow,
} from "../src/shared/provider-maintenance.ts";

type Calls = { tag: string; payload: any; options?: any }[];
function native(
  instanceId: string,
  extra: Record<string, unknown> = {},
  advisory: Record<string, unknown> | null = {
    status: "behind_latest",
    currentVersion: "2.1.300",
    latestVersion: "2.1.308",
    updateCommand: "npm i -g claude",
    canUpdate: true,
    canInstallVersion: true,
    checkedAt: "2026-10-21T00:00:00Z",
    message: null,
  },
) {
  return {
    instanceId,
    driver: instanceId.split("_")[0],
    displayName: instanceId === "claudeAgent" ? "Claude" : instanceId,
    enabled: true,
    installed: true,
    version: "2.1.300",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-21T00:00:00Z",
    models: [],
    ...(advisory ? { versionAdvisory: advisory } : {}),
    compatibilityAdvisory: {
      status: "graceful",
      latestVersionStatus: "supported",
      recommendedVersion: "2.1.308",
      recommendedRange: null,
      message: null,
    },
    ...extra,
  };
}
function fixture(
  providers = [native("claudeAgent")],
  options: {
    busy?: boolean;
    legacyMirrored?: string[];
    instances?: Record<string, unknown>;
    checks?: boolean;
    checkedProviders?: ReturnType<typeof native>[];
  } = {},
) {
  const calls: Calls = [];
  const values = new Map<string, unknown>();
  if (options.legacyMirrored)
    values.set("chat-provider-source", { mirrored: options.legacyMirrored });
  let now = Date.parse("2026-10-21T12:00:00Z");
  let failure: Error | null = null;
  const host = {
    store: {
      get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => values.set(key, value),
    },
    rpc: {
      config: async () => ({
        environment: { environmentId: "env-1" },
        providers,
        settings: {
          enableProviderUpdateChecks: options.checks,
          providerInstances: options.instances ?? {
            claudeAgent: {
              driver: "claudeAgent",
              config: { binaryPath: "claude", customModels: [{ id: "x" }] },
              environment: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
            },
          },
        },
      }),
      request: async (tag: string, payload: unknown, opts: unknown) => {
        calls.push({ tag, payload, options: opts });
        if (failure && tag === "server.updateProvider") throw failure;
        return {
          providers:
            tag === "server.refreshProviders" ? (options.checkedProviders ?? providers) : providers,
        };
      },
    },
    hostName: "linux-host",
    inUse: () => ["codex"],
    busy: () => options.busy ?? false,
    notify: () => {},
    now: () => now,
  } as unknown as ProviderMaintenanceHost;
  return {
    calls,
    maintenance: new ProviderMaintenance(host),
    advance: (ms: number) => (now += ms),
    failWith: (error: Error) => (failure = error),
  };
}
const ready = (view: ProviderMaintenanceView) => {
  assert.ok(view.available);
  return view;
};

test("update results use Tot branding and clear a stale warning after the installer channel is current", async () => {
  const updateState = {
    status: "unchanged",
    startedAt: null,
    finishedAt: null,
    output: "up to date",
    message: "Update command completed, but T3 Code still detects an outdated provider version.",
  };
  const behind = ready(await fixture([native("claudeAgent", { updateState })]).maintenance.view());
  assert.match(behind.providers[0]!.update!.message!, /Tot still detects/);
  assert.doesNotMatch(behind.providers[0]!.update!.message!, /T3 Code/);
  const current = ready(
    await fixture([
      native(
        "claudeAgent",
        { updateState },
        {
          status: "current",
          latestVersion: "2.1.300",
          currentVersion: "2.1.300",
          canUpdate: true,
        },
      ),
    ]).maintenance.view(),
  );
  assert.equal(current.providers[0]!.behindLatest, false);
  assert.equal(
    current.providers[0]!.update!.message,
    "Already up to date for this provider's update channel.",
  );
});

test("rows carry the exact instance, versions and kept settings", async () => {
  const { maintenance } = fixture([native("claudeAgent"), native("codex", {}, null)], {
    legacyMirrored: ["codex"],
  });
  const view = ready(await maintenance.view());
  const claude = view.providers[0]!;
  assert.equal(claude.instanceId, "claudeAgent");
  assert.equal(claude.latestVersion, "2.1.308");
  assert.equal(claude.canUpdate, true);
  assert.deepEqual(claude.config?.environment, ["TOKEN"]);
  assert.equal(claude.config?.customModels, 1);
  assert.equal(view.providers[1]!.managedBy, null);
  assert.equal(view.providers[1]!.inUse, true);
  assert.equal(view.host.name, "linux-host");
});

test("provider auth method and verified labels stay scoped to the reporting instance", async () => {
  const { maintenance, calls } = fixture([
    native("codex_work", {
      auth: { status: "authenticated", type: "chatgpt", label: "Work account" },
    }),
    native("codex_personal", {
      auth: {
        status: "unknown",
        type: "chatgpt",
        label: "Stale label",
        email: "fixture@example.invalid",
      },
    }),
    native("claudeAgent", { auth: { status: "unauthenticated", type: "oauth" } }),
    native("antigravity_oauth", {
      status: "warning",
      auth: { status: "unknown", type: "oauth-personal" },
    }),
    native("antigravity_api", {
      status: "warning",
      auth: { status: "unknown", type: "api-key" },
    }),
    native("opencode", { auth: { status: "unknown" } }),
  ]);
  const view = ready(await maintenance.view());
  assert.deepEqual(
    view.providers.map(({ instanceId, auth, authType, authLabel }) => [
      instanceId,
      auth,
      authType,
      authLabel,
    ]),
    [
      ["codex_work", "authenticated", "chatgpt", "Work account"],
      ["codex_personal", "unknown", "chatgpt", null],
      ["claudeAgent", "unauthenticated", "oauth", null],
      ["antigravity_oauth", "unknown", "oauth-personal", null],
      ["antigravity_api", "unknown", "api-key", null],
      ["opencode", "unknown", null, null],
    ],
  );
  assert.deepEqual(calls, [
    { tag: "server.refreshProviders", payload: { fresh: false }, options: undefined },
  ]);
});

test("a check never installs and honors the host's own spacing and toggle", async () => {
  const first = fixture();
  await first.maintenance.check(true);
  await first.maintenance.check(true);
  first.advance(AUTOMATIC_CHECK_MS + 1);
  await first.maintenance.check(true);
  assert.deepEqual(
    first.calls.map((call) => call.tag),
    ["server.refreshProviders", "server.refreshProviders"],
  );
  const off = fixture([native("claudeAgent")], { checks: false });
  assert.equal(ready(await off.maintenance.check(true)).updateChecks, false);
  assert.equal(off.calls.length, 0);
  assert.equal(ready(await off.maintenance.check(false)).updateChecks, false);
  assert.deepEqual(
    off.calls.map((call) => call.tag),
    ["server.refreshProviders"],
  );
  assert.equal(
    off.calls.some(
      (call) => call.tag === "server.updateSettings" || call.tag === "server.updateProvider",
    ),
    false,
  );
});

test("manual checks remain visible with automatic checks off and expire when the installed version changes", async () => {
  const providers = [native("claudeAgent", {}, null)];
  const f = fixture(providers, { checks: false, checkedProviders: [native("claudeAgent")] });
  const checked = ready(await f.maintenance.check(false));
  assert.equal(checked.providers[0]!.latestVersion, "2.1.308");
  assert.equal(checked.updateChecks, false);
  assert.equal(ready(await f.maintenance.view()).providers[0]!.latestVersion, "2.1.308");
  providers[0]!.version = "2.1.308";
  assert.equal(ready(await f.maintenance.view()).providers[0]!.latestVersion, null);
});

test("a recent automatic check cannot suppress the first manual check after automatic checks are disabled", async () => {
  const options = { checks: true };
  const f = fixture([native("claudeAgent")], options);
  await f.maintenance.check(true);
  options.checks = false;
  assert.equal(ready(await f.maintenance.check(false)).updateChecks, false);
  assert.deepEqual(
    f.calls.map((call) => call.tag),
    ["server.refreshProviders", "server.refreshProviders"],
  );
});

test("Update runs the native update for exactly the clicked instance and version", async () => {
  const { maintenance, calls } = fixture();
  await maintenance.update("claudeAgent", "2.1.308");
  assert.deepEqual(calls[1]!.tag, "server.updateProvider");
  assert.deepEqual(calls[1]!.payload, {
    provider: "claudeAgent",
    instanceId: "claudeAgent",
    targetVersion: "2.1.308",
  });
  assert.ok(calls[1]!.options.timeoutMs > 5 * 60_000);
});

test("Update refuses stale, busy, unsupported and incompatible requests without installing", async () => {
  const refuse = async (
    setup: ReturnType<typeof fixture>,
    version = "2.1.308",
    pattern: RegExp,
  ) => {
    await assert.rejects(() => setup.maintenance.update("claudeAgent", version), pattern);
    assert.ok(setup.calls.every((call) => call.tag === "server.refreshProviders"));
  };
  await refuse(fixture(), "2.1.400", /different version/);
  await refuse(
    fixture([
      native("claudeAgent", {
        updateState: {
          status: "running",
          startedAt: null,
          finishedAt: null,
          message: "x",
          output: null,
        },
      }),
    ]),
    "2.1.308",
    /already running/,
  );
  await refuse(
    fixture([
      native(
        "claudeAgent",
        {},
        {
          status: "behind_latest",
          currentVersion: "2.1.300",
          latestVersion: "2.1.308",
          updateCommand: null,
          canUpdate: false,
          checkedAt: null,
          message: null,
        },
      ),
    ]),
    "2.1.308",
    /tool that installed/,
  );
  await refuse(
    fixture([
      native("claudeAgent", {
        compatibilityAdvisory: {
          status: "supported",
          latestVersionStatus: "broken",
          message: "Broken.",
          recommendedVersion: null,
          recommendedRange: null,
        },
      }),
    ]),
    "2.1.308",
    /Broken/,
  );
});

test("a forced refresh whose latest version is still resolving cannot make the first Update click report current", async () => {
  const provider = native("claudeAgent");
  provider.compatibilityAdvisory.status = "supported";
  const enriched = provider.versionAdvisory!;
  const unenriched = {
    ...enriched,
    status: "unknown",
    latestVersion: null,
    updateCommand: null,
    canUpdate: false,
  };
  const { maintenance, calls } = fixture([provider]);
  // The launch notice saw the resolved advisory.
  assert.equal(ready(await maintenance.view()).providers[0]!.behindLatest, true);
  // The native refresh publishes the probed snapshot before its latest-version lookup finishes.
  const original = maintenance.host.rpc.request;
  maintenance.host.rpc.request = async (...args) => {
    if (args[0] === "server.refreshProviders") provider.versionAdvisory = unenriched as never;
    return original(...args);
  };
  const during = ready(await maintenance.check(false)).providers[0]!;
  assert.equal(during.behindLatest, true);
  assert.equal(during.latestVersion, "2.1.308");
  await maintenance.update("claudeAgent", "2.1.308");
  await Promise.all(maintenance.inflight.values());
  assert.equal(calls.filter((c) => c.tag === "server.updateProvider").length, 1);
  assert.deepEqual(calls.at(-1)!.payload, { provider: "claudeAgent", instanceId: "claudeAgent" });

  // A different installed version never inherits the old advisory.
  provider.version = "2.1.308";
  const after = ready(await maintenance.view()).providers[0]!;
  assert.equal(after.behindLatest, false);
  assert.equal(after.latestVersion, null);
  await assert.rejects(() => maintenance.update("claudeAgent", "2.1.308"), /already up to date/);
});

test("a provider the running chat uses waits for the turn", async () => {
  const { maintenance, calls } = fixture([native("codex")], { busy: true });
  await assert.rejects(() => maintenance.update("codex", "2.1.308"), /working with this provider/);
  assert.ok(calls.every((call) => call.tag === "server.refreshProviders"));
});

test("a rejected native update is reported as that provider's failure", async () => {
  const { maintenance, failWith } = fixture();
  failWith(new Error("Provider update failed for claudeAgent: permission denied"));
  await maintenance.update("claudeAgent", "2.1.308");
  await Promise.all(maintenance.inflight.values());
  const row = ready(await maintenance.view()).providers[0]!;
  assert.equal(row.update?.status, "failed");
  assert.match(row.update?.message ?? "", /permission denied/);
});

test("settings edits keep models and environment, including legacy copies from T3", async () => {
  const { maintenance, calls } = fixture([native("claudeAgent"), native("codex_work", {}, null)], {
    legacyMirrored: ["codex_work"],
    instances: {
      claudeAgent: {
        driver: "claudeAgent",
        displayName: "Claude",
        config: { binaryPath: "claude", customModels: [{ id: "x" }] },
        environment: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
      },
      codex_work: { driver: "codex" },
    },
  });
  await maintenance.configure(
    { instanceId: "claudeAgent", homePath: "/data/claude", binaryPath: "" },
    true,
  );
  const mutation = calls[0]!.payload.providerInstanceMutation;
  assert.equal(mutation.operation, "upsert");
  assert.deepEqual(mutation.instance.config, {
    customModels: [{ id: "x" }],
    homePath: "/data/claude",
  });
  assert.deepEqual(mutation.instance.environment, [
    { name: "TOKEN", value: "", sensitive: true, valueRedacted: true },
  ]);
  await assert.rejects(
    () => maintenance.configure({ instanceId: "claudeAgent", binaryPath: "/bin/sh" }, false),
    /on its host computer/,
  );
  await maintenance.configure({ instanceId: "codex_work", enabled: false }, true);
  assert.deepEqual(
    calls.filter((call) => call.tag === "server.updateSettings")[1]!.payload
      .providerInstanceMutation,
    {
      operation: "upsert",
      instanceId: "codex_work",
      instance: { driver: "codex", enabled: false },
    },
  );
  await maintenance.remove("codex_work", true);
  assert.deepEqual(
    calls.filter((call) => call.tag === "server.updateSettings")[2]!.payload
      .providerInstanceMutation,
    {
      operation: "remove",
      instanceId: "codex_work",
    },
  );
  await assert.rejects(() => maintenance.remove("claudeAgent", true), /Built-in/);
  assert.equal(calls.filter((call) => call.tag === "server.updateSettings").length, 3);
});

test("notice logic offers each version once and tells stale results from new ones", () => {
  const row = (maintenance: ProviderRow["update"] = null) =>
    ({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      name: "Claude",
      enabled: true,
      installed: true,
      behindLatest: true,
      latestVersion: "2.1.308",
      canUpdate: true,
      incompatible: false,
      update: maintenance,
    }) as ProviderRow;
  const key = updateKey("env-1", row());
  assert.equal(noticeRows("env-1", [row()], new Set(), new Set()).length, 1);
  assert.equal(noticeRows("env-1", [row()], new Set([key]), new Set()).length, 0);
  assert.equal(noticeRows("env-1", [row()], new Set(), new Set([key])).length, 0);
  assert.equal(noticeTitle([row()]), "Update Available: Claude v2.1.308");
  assert.deepEqual(rememberDismissed(["a"], ["a", "b"]), ["a", "b"]);
  const since = Date.parse("2026-10-21T12:00:00Z");
  const old = {
    status: "failed",
    startedAt: null,
    finishedAt: "2026-10-21T11:00:00Z",
    message: "old",
    output: null,
  } as const;
  assert.equal(updateOutcome(row(old), since), "waiting");
  assert.equal(
    updateOutcome(row({ ...old, finishedAt: "2026-10-21T12:00:30Z", status: "succeeded" }), since),
    "succeeded",
  );
  assert.equal(
    updateOutcome(row({ ...old, status: "running", finishedAt: null }), since),
    "running",
  );
});

test("Claude uses the recommendation rather than latest and refuses unsupported exact installers", async () => {
  const provider = native("claudeAgent");
  provider.versionAdvisory!.latestVersion = "2.1.400";
  const { maintenance, calls } = fixture([provider]);
  assert.equal(ready(await maintenance.view()).providers[0]!.latestVersion, "2.1.400");
  assert.equal(ready(await maintenance.view()).providers[0]!.targetVersion, "2.1.308");
  await maintenance.update("claudeAgent", "2.1.308");
  await Promise.all(maintenance.inflight.values());
  assert.equal(
    calls.find((call) => call.tag === "server.updateProvider")!.payload.targetVersion,
    "2.1.308",
  );
  provider.versionAdvisory!.canInstallVersion = false;
  assert.equal(ready(await maintenance.view()).providers[0]!.canUpdate, false);
  await assert.rejects(
    maintenance.update("claudeAgent", "2.1.308"),
    /cannot install a specific version/,
  );
  assert.equal(calls.filter((c) => c.tag === "server.updateProvider").length, 1);
});

test("Retry refreshes the catalog and rejects a changed recommendation without installing", async () => {
  const provider = native("claudeAgent");
  const { maintenance, calls } = fixture([provider]);
  const original = maintenance.host.rpc.request;
  maintenance.host.rpc.request = async (...args) => {
    if (args[0] === "server.refreshProviders")
      provider.compatibilityAdvisory.recommendedVersion = "2.1.309";
    return original(...args);
  };
  await assert.rejects(maintenance.update("claudeAgent", "2.1.308"), /different version/);
  assert.deepEqual(
    calls.map((c) => c.tag),
    ["server.refreshProviders"],
  );
  assert.equal(ready(await maintenance.view()).providers[0]!.targetVersion, "2.1.309");
  await maintenance.update("claudeAgent", "2.1.309");
  await Promise.all(maintenance.inflight.values());
  assert.equal(calls.at(-1)!.payload.targetVersion, "2.1.309");
});

test("ordinary supported provider updates use T3 latest action without requiring an exact installer", async () => {
  const provider = native("claudeAgent");
  provider.compatibilityAdvisory.status = "supported";
  provider.versionAdvisory!.canInstallVersion = false;
  const { maintenance, calls } = fixture([provider]);
  assert.equal(ready(await maintenance.view()).providers[0]!.canUpdate, true);
  await maintenance.update("claudeAgent", "2.1.308");
  await Promise.all(maintenance.inflight.values());
  assert.deepEqual(calls.at(-1)!.payload, { provider: "claudeAgent", instanceId: "claudeAgent" });
});

test("implicit bootstrap migration waits for idle and changes only the launcher", async () => {
  const instance = {
    driver: "codex",
    enabled: true,
    config: {
      binaryPath: "/mise/installs/codex/0.163.0/bin/codex",
      homePath: "/user/.codex",
      launchArgs: "",
      customModels: [{ id: "custom" }],
      extraOption: true,
    },
    environment: [{ name: "CUSTOM", value: "preserved" }],
  };
  const options = { busy: true, instances: { codex: instance } };
  const { maintenance, calls } = fixture([native("codex")], options);
  maintenance.host.store.set("provider-config", {
    executable: instance.config.binaryPath,
    executableSha256: "bootstrap-hash",
    home: instance.config.homePath,
    launchArgv: [],
    customModels: instance.config.customModels,
    source: {
      kind: "t3-public-settings",
      settingsMode: "implicit-default",
      providerInstanceId: "codex",
    },
  });
  maintenance.host.store.set("chat-config", {
    providerId: "codex",
    source: "existing-Tot-authorized-CLI-profile",
    executableSha256: "bootstrap-hash",
  });
  await maintenance.view();
  assert.equal(
    calls.some((c) => c.tag === "server.updateSettings"),
    false,
  );
  options.busy = false;
  await maintenance.view();
  const edits = calls.filter((c) => c.tag === "server.updateSettings");
  assert.equal(edits.length, 1);
  const next = edits[0]!.payload.providerInstanceMutation.instance;
  assert.notEqual(next.config.binaryPath, instance.config.binaryPath);
  assert.deepEqual({ ...next.config, binaryPath: instance.config.binaryPath }, instance.config);
  assert.deepEqual(next.environment, instance.environment);
  await maintenance.view();
  assert.equal(calls.filter((c) => c.tag === "server.updateSettings").length, 1);
  assert.equal(
    calls.some((c) => c.tag === "server.updateProvider"),
    false,
  );
});

test("settings return saved provider status while a readiness probe is pending", async () => {
  const { maintenance, calls } = fixture();
  const original = maintenance.host.rpc.request;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  maintenance.host.rpc.request = async (...args) => {
    if (args[0] === "server.refreshProviders") await pending;
    return original(...args);
  };
  const view = await maintenance.view();
  assert.equal(ready(view).providers[0]!.instanceId, "claudeAgent");
  assert.equal(ready(view).refreshing, true);
  assert.equal(calls.length, 0, "readiness probe has not completed");
  finish();
  await pending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ready(await maintenance.view()).refreshing, false);
  assert.equal(calls.length, 1);
});

test("a failed background status probe reports that the visible provider status is saved", async () => {
  const { maintenance } = fixture();
  maintenance.host.rpc.request = async () => {
    throw new Error("private native failure");
  };
  assert.equal(ready(await maintenance.view()).providers[0]!.instanceId, "claudeAgent");
  await new Promise((resolve) => setImmediate(resolve));
  const view = ready(await maintenance.view());
  assert.equal(view.refreshing, false);
  assert.match(view.refreshError!, /Saved status is shown/);
  assert.doesNotMatch(view.refreshError!, /private native failure/);
});

test("settings list enabled providers first, installed ahead of missing, and keep disabled ones apart", () => {
  const row = (instanceId: string, enabled: boolean, installed = true) =>
    ({ instanceId, enabled, installed }) as ProviderRow;
  const groups = providerGroups([
    row("cursor", false),
    row("pi", true, false),
    row("claudeAgent", true),
    row("grok", false, false),
    row("codex", true),
  ]);
  assert.deepEqual(
    groups.enabled.map((r) => r.instanceId),
    ["claudeAgent", "codex", "pi"],
  );
  assert.deepEqual(
    groups.disabled.map((r) => r.instanceId),
    ["cursor", "grok"],
  );
});
