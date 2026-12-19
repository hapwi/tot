import { commandEnvironment } from "@t3tools/shared/testProcessHandle";
import * as NodeServices from "@t3tools/shared/nodeServices";
import { expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type AntigravitySettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { HttpClient } from "effect/http";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import {
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  AntigravityKeyringChecker,
  resolveAntigravityInstanceDirectories,
} from "../antigravityAuthSupport.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ModelManifest from "../ModelManifest.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { AntigravityDriver } from "./AntigravityDriver.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

const hostPlatform = HostProcess.Platform.defaultValue();
const windowsHost = hostPlatform === "win32";
const decodeRequest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
const blockedCredentialKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
]);

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

const makeHarness = Effect.fn("makeAntigravityDriverHarness")(function* (
  options: {
    readonly config?: Partial<AntigravitySettings>;
    readonly enabled?: boolean;
    readonly antigravityThinking?: boolean;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const nodePath = yield* HostProcess.ExecutablePath;
  const baseEnv = yield* HostProcess.Environment;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-driver-" });
  const instanceId = ProviderInstanceId.make(path.basename(root));
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  const requestLog = path.join(root, "requests.jsonl");
  const directories = yield* resolveAntigravityInstanceDirectories(config.stateDir, instanceId);
  const profileDirectory = directories.profile;
  const instancePath = `${path.join(root, "instance-bin")}:${baseEnv.PATH ?? ""}`;

  const makeExecutable = Effect.fn("AntigravityDriverTest.makeExecutable")(function* (
    name: string,
    loginRequired = false,
  ) {
    const directory = path.join(root, name);
    const executablePath = path.join(directory, "agy_acp_server.par");
    const harnessPath = path.join(directory, "localharness_external");
    yield* fs.makeDirectory(directory, { recursive: true });
    const authorizationUrl =
      "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=fixture-state";
    yield* fs.writeFileString(
      executablePath,
      [
        "#!/bin/sh",
        ...(loginRequired
          ? [`printf '%s\\n' ${shellQuote(ANTIGRAVITY_AUTH_STDOUT_PREFIX + authorizationUrl)}`]
          : []),
        `exec ${shellQuote(nodePath)} ${shellQuote(mockAgentPath)} "$@"`,
        "",
      ].join("\n"),
    );
    yield* fs.writeFileString(harnessPath, "#!/bin/sh\nexit 99\n");
    yield* fs.chmod(executablePath, 0o755);
    yield* fs.chmod(harnessPath, 0o755);
    return {
      executablePath,
      harnessPath,
      source: "managed",
      version: name,
      managedVersionDirectory: directory,
    } satisfies AntigravityInstallation.AntigravityExecutable;
  });

  const first = yield* makeExecutable("runtime 'one");
  const second = yield* makeExecutable("runtime two");
  const signedOut = yield* makeExecutable("runtime signed-out", true);
  const controls = { selected: first, failResolution: false, beforeAcquire: Effect.void };
  const acquisitions: Array<{ binaryPath: string | undefined; path: string | undefined }> = [];
  const releases: Array<string | null> = [];
  const launches: Array<{
    command: string;
    args: ReadonlyArray<string>;
    cwd: string | undefined;
    extendEnv: boolean | undefined;
    profileDirectory: string | undefined;
    harnessPath: string | undefined;
    forceFileStorage: string | undefined;
    credentialKeys: ReadonlyArray<string>;
    geminiApiKey: string | undefined;
    tempDirectory: string | undefined;
    handle: ChildProcessSpawner.ChildProcessHandle;
  }> = [];

  const layerInstallation = Layer.mock(AntigravityInstallation.AntigravityInstallation)({
    managedDirectory: root,
    resolve: () =>
      Effect.gen(function* () {
        if (controls.failResolution) {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "resolve",
            detail: "Fixture resolution failed.",
          });
        }
        return controls.selected;
      }),
    acquire: (binaryPath, environment) =>
      Effect.gen(function* () {
        acquisitions.push({ binaryPath, path: environment?.PATH });
        yield* controls.beforeAcquire;
        if (controls.failResolution) {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "resolve",
            detail: "Fixture resolution failed.",
          });
        }
        const selected = controls.selected;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releases.push(selected.version);
          }),
        );
        return selected;
      }),
  });
  const observedSpawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand")
        return yield* Effect.die("Unexpected process pipeline.");
      const handle = yield* spawner.spawn(command);
      const environment = commandEnvironment(command.options.env) ?? {};
      launches.push({
        command: command.command,
        args: command.args.map(String),
        cwd: command.options.cwd,
        extendEnv: command.options.extendEnv,
        profileDirectory: environment.GEMINI_HOME,
        harnessPath: environment.ANTIGRAVITY_HARNESS_PATH,
        forceFileStorage: environment.AGY_ACP_FORCE_FILE_STORAGE,
        credentialKeys: Object.keys(environment).filter((key) =>
          blockedCredentialKeys.has(key.toUpperCase()),
        ),
        geminiApiKey: environment.GEMINI_API_KEY,
        tempDirectory:
          environment.ANTIGRAVITY_HARNESS_PATH === undefined ? undefined : environment.TMPDIR,
        handle,
      });
      return handle;
    }),
  );
  const instance = yield* AntigravityDriver.create({
    instanceId,
    displayName: "Google test account",
    enabled: options.enabled ?? true,
    config: { ...AntigravityDriver.defaultConfig(), ...options.config },
    environment: [
      { name: "PATH", value: instancePath },
      { name: "T3_ACP_ANTIGRAVITY", value: "1" },
      ...(options.antigravityThinking ? [{ name: "T3_ACP_ANTIGRAVITY_THINKING", value: "1" }] : []),
      { name: "T3_ACP_REQUEST_LOG_PATH", value: requestLog },
      { name: "GEMINI_API_KEY", value: "must-not-be-used" },
      { name: "google_api_key", value: "must-not-be-used" },
      { name: "GOOGLE_APPLICATION_CREDENTIALS", value: "/must-not-be-used.json" },
      { name: "GOOGLE_GENAI_USE_VERTEXAI", value: "true" },
      { name: "GEMINI_HOME", value: "/must-not-be-used" },
      { name: "ANTIGRAVITY_HARNESS_PATH", value: "/must-not-be-used" },
      { name: "BROWSER", value: "must-not-run" },
    ].map((variable) => ({ ...variable, sensitive: false })),
  }).pipe(
    Effect.provide(layerInstallation),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
  );
  const refresh = instance.refreshModels;
  if (!refresh) return yield* Effect.die("Antigravity does not expose model refresh.");
  const readRequests = Effect.gen(function* () {
    if (!(yield* fs.exists(requestLog))) return [];
    const text = yield* fs.readFileString(requestLog);
    return yield* Effect.forEach(text.split(/\r?\n/u).filter(Boolean), (line) =>
      decodeRequest(line),
    );
  });
  const assertClosed = Effect.gen(function* () {
    for (const launch of launches) {
      yield* launch.handle.exitCode.pipe(Effect.ignore);
      expect(yield* launch.handle.isRunning).toBe(false);
      if (launch.cwd) expect(yield* fs.exists(launch.cwd)).toBe(false);
      if (launch.tempDirectory) expect(yield* fs.exists(launch.tempDirectory)).toBe(false);
    }
  });
  return {
    instance,
    refresh,
    fs,
    path,
    profileDirectory,
    directories,
    instancePath,
    first,
    second,
    signedOut,
    controls,
    acquisitions,
    releases,
    launches,
    readRequests,
    assertClosed,
  };
});

const layerDeps = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-antigravity-driver-config-",
}).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Unexpected quota request")),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
);
const layerTest = ProviderHostLive.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(layerDeps),
);

it.layer(layerTest)("AntigravityDriver", (it) => {
  it.effect.skipIf(windowsHost)(
    "preserves the Node install message when starting a standalone provider",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toContain("Install Node.js");
        expect(h.launches).toEqual([]);
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.IsExecutable, true),
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
      ),
  );

  it.effect.skipIf(windowsHost)("does not launch a process for a disabled instance", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ enabled: false });
      const snapshot = yield* h.instance.snapshot.refresh;
      expect(snapshot.status).toBe("disabled");
      expect(h.acquisitions).toEqual([]);
      expect(h.launches).toEqual([]);
      expect(yield* h.fs.exists(h.profileDirectory)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("refreshes models after slow process startup", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const entered = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      h.controls.beforeAcquire = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(ready)),
      );
      const refresh = yield* h.refresh().pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      yield* TestClock.adjust("70 seconds");
      yield* Deferred.succeed(ready, undefined);
      yield* Fiber.join(refresh);
      const snapshot = yield* h.instance.snapshot.getSnapshot;
      expect(snapshot.auth.status).toBe("authenticated");
      expect(snapshot.models.length).toBeGreaterThan(0);
      yield* h.assertClosed;
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "refreshes through the selected executable and personal Google ACP",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.status).toBe("ready");
        expect(snapshot.auth.status).toBe("authenticated");
        expect(snapshot.models.map((model) => model.slug)).toEqual([
          "gemini-test-low",
          "gemini-test-high",
        ]);
        expect(snapshot.models[0]?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        expect(snapshot.models.every((model) => model.isLegacy !== true)).toBe(true);
        expect(snapshot.slashCommands.map((command) => command.name)).toEqual(["plan", "logout"]);
        expect(snapshot.supportsTextGeneration).toBe(true);
        h.controls.selected = h.second;
        yield* h.refresh();

        expect(h.acquisitions).toEqual([
          { binaryPath: "", path: h.instancePath },
          { binaryPath: "", path: h.instancePath },
        ]);
        const nativeLaunches = h.launches.filter((launch) => launch.harnessPath !== undefined);
        expect(nativeLaunches.map((launch) => launch.command)).toEqual([
          h.first.executablePath,
          h.second.executablePath,
        ]);
        expect(nativeLaunches.map((launch) => launch.harnessPath)).toEqual([
          h.first.harnessPath,
          h.second.harnessPath,
        ]);
        for (const launch of nativeLaunches) {
          expect(launch.args).toEqual(hostPlatform === "linux" ? ["--uid="] : []);
          expect(launch.profileDirectory).toBe(h.profileDirectory);
          expect(launch.forceFileStorage).toBe("1");
          expect(launch.extendEnv).toBe(false);
        }
        for (const launch of h.launches) expect(launch.credentialKeys).toEqual([]);
        expect(h.releases).toEqual([h.first.version, h.second.version]);
        const requests = yield* h.readRequests;
        expect(requests.map((request) => request.method)).toEqual([
          "initialize",
          "auth/login",
          "session/new",
          "session/set_config_option",
          "initialize",
          "auth/login",
          "session/new",
          "session/set_config_option",
        ]);
        expect(
          requests
            .filter((request) => request.method === "auth/login")
            .map((request) => request.params?.methodId),
        ).toEqual(["oauth-personal", "oauth-personal"]);
        expect(
          requests
            .filter((request) => request.method === "session/new")
            .map((request) => request.params?.mcpServers),
        ).toEqual([[], []]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("discovers and applies Neon thinking on its own ACP model", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ antigravityThinking: true });
      yield* h.refresh();
      const snapshot = yield* h.instance.snapshot.getSnapshot;
      const neon = snapshot.models.find((model) => model.slug === "gemini-4-neon");
      expect(neon?.capabilities?.optionDescriptors).toEqual([{
        type: "select",
        id: "thought_level",
        label: "Thinking level",
        currentValue: "low",
        options: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
      }]);
      expect(snapshot.models.find((model) => model.isDefault)?.slug).toBe("gemini-test-low");
      expect(snapshot.models.find((model) => model.isDefault)?.capabilities?.optionDescriptors).toEqual([]);
      const discovery = yield* h.readRequests;
      expect(discovery.some((request) => request.method === "session/prompt")).toBe(false);

      const instanceId = h.instance.instanceId;
      const threadId = ThreadId.make("project-bot-thinking");
      const modelSelection = {
        instanceId, model: "gemini-4-neon", options: [{ id: "thought_level", value: "high" }],
      };
      yield* Effect.scoped(Effect.gen(function* () {
        const cwd = yield* h.fs.makeTempDirectoryScoped({ prefix: "tot-neon-thinking-" });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          cwd, runtimeMode: "approval-required", interactionMode: "default",
        });
        const session = yield* h.instance.orchestrationAdapter.openSession({
          threadId, providerSessionId: ProviderSessionId.make("project-bot-thinking"), modelSelection, runtimePolicy,
        });
        yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
      }));

      expect((yield* h.readRequests).slice(discovery.length)
        .filter((request) => request.method === "session/set_config_option")
        .map((request) => [request.params?.configId, request.params?.value]))
        .toEqual([["model", "gemini-4-neon"], ["thought_level", "high"]]);
      const after = yield* h.instance.snapshot.getSnapshot;
      expect(after.models).toEqual(snapshot.models);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "authenticates with the configured API key method and labels the account by method",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          config: { authMethod: "gemini-api-key", apiKey: "fixture-gemini-key" },
        });
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth).toMatchObject({
          status: "authenticated",
          type: "gemini-api-key",
          label: "Gemini API key",
        });
        expect(snapshot.models.length).toBeGreaterThan(0);
        const nativeLaunches = h.launches.filter((launch) => launch.harnessPath !== undefined);
        expect(nativeLaunches.map((launch) => launch.geminiApiKey)).toEqual(["fixture-gemini-key"]);
        const requests = yield* h.readRequests;
        expect(
          requests
            .filter((request) => request.method === "auth/login")
            .map((request) => request.params?.methodId),
        ).toEqual(["gemini-api-key"]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("reports the missing credential before launching a process", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ config: { authMethod: "gemini-api-key" } });
      const error = yield* h.refresh().pipe(Effect.flip);
      expect(error.detail).toContain("API key");
      expect(h.launches.filter((launch) => launch.harnessPath !== undefined)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "closes refresh processes and clears account metadata when Google sign-in is required",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        h.controls.selected = h.signedOut;
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toContain("Sign in to Antigravity");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("unauthenticated");
        expect(snapshot.models).toEqual([]);
        expect(snapshot.slashCommands).toEqual([]);
        expect(snapshot.supportsTextGeneration).toBe(false);
        expect(h.acquisitions).toHaveLength(2);
        expect(h.releases).toEqual([h.first.version, h.signedOut.version]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "clears account metadata when a text helper needs Google sign-in",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        h.controls.selected = h.signedOut;
        const error = yield* h.instance.textGeneration
          .generateThreadTitle({
            cwd: h.profileDirectory,
            message: "Repair Google login",
            modelSelection: { instanceId: h.instance.instanceId, model: "gemini-test-low" },
          })
          .pipe(Effect.flip);
        expect(error._tag).toBe("TextGenerationError");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("unauthenticated");
        expect(snapshot.models).toEqual([]);
        expect(snapshot.supportsTextGeneration).toBe(false);
        expect(h.releases).toEqual([h.first.version, h.signedOut.version]);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("keeps the previous catalog when executable resolution fails", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.refresh();
      const before = yield* h.instance.snapshot.getSnapshot;
      h.controls.failResolution = true;
      const error = yield* h.refresh().pipe(Effect.flip);
      expect(error.detail).toContain("previous model list is unchanged");
      const after = yield* h.instance.snapshot.getSnapshot;
      expect(after.models).toEqual(before.models);
      expect(after.auth).toEqual(before.auth);
      expect(h.acquisitions).toHaveLength(2);
      expect(h.releases).toEqual([h.first.version]);
      yield* h.assertClosed;
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "gives each process its own temp directory and removes it when the process closes",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const tempRoot = h.directories.runtimeTemp;
        yield* h.refresh();
        yield* h.refresh();
        const directories = h.launches.flatMap((launch) =>
          launch.tempDirectory === undefined ? [] : [launch.tempDirectory],
        );
        expect(directories).toHaveLength(2);
        for (const directory of directories) {
          expect(h.path.dirname(directory)).toBe(tempRoot);
        }
        expect(new Set(directories).size).toBe(2);
        yield* h.assertClosed;
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "removes runtime temp directories left by a previous server on create",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const instanceId = ProviderInstanceId.make("antigravity-orphan-sweep");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        const legacyRoot = path.join(directories.profile, "antigravity-acp", "tmp");
        for (const root of [directories.runtimeTemp, legacyRoot]) {
          const orphan = path.join(root, "run-orphan", "_MEI123", "google3");
          yield* fs.makeDirectory(orphan, { recursive: true });
          yield* fs.writeFileString(path.join(orphan, "payload.bin"), "stale");
        }
        yield* AntigravityDriver.create({
          instanceId,
          displayName: "Sweep",
          enabled: false,
          config: AntigravityDriver.defaultConfig(),
          environment: [],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: config.stateDir,
              resolve: () => Effect.die("unused"),
              acquire: () => Effect.die("unused"),
            }),
          ),
        );
        expect(yield* fs.exists(directories.runtimeTemp)).toBe(false);
        expect(yield* fs.exists(legacyRoot)).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect("probes through installation resolution without launching a process", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ enabled: true });
      const snapshot = yield* h.instance.snapshot.refresh;
      expect(snapshot.installed).toBe(true);
      expect(snapshot.version).toBe(h.first.version);
      expect(h.launches).toEqual([]);
      expect(h.acquisitions).toEqual([]);
    }).pipe(Effect.scoped),
  );

  for (const hasKeyring of [true, false]) it.effect.skipIf(windowsHost)(
    `discovers host agy models using ${hasKeyring ? "keyring" : "quota"} sign-in without isolating the default instance keyring`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const nodePath = yield* HostProcess.ExecutablePath;
        const baseEnv = yield* HostProcess.Environment;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-host-login-" });
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const agyPath = path.join(root, "agy");
        const quota = JSON.stringify({
          status: "SUCCESS",
          command: {
            name: "usage",
            data: {
              groups: [
                {
                  name: "Gemini Models",
                  buckets: [
                    {
                      id: "gemini-weekly",
                      name: "Weekly Limit Remaining",
                      window: "weekly",
                      remaining_fraction: 0.75,
                      reset_time: "2099-01-02T00:00:00Z",
                    },
                  ],
                },
              ],
            },
          },
        });
        yield* fs.writeFileString(
          agyPath,
          [
            "#!/bin/sh",
            'if [ "$1" = usage ] && [ -n "$SSH_CONNECTION" ]; then exit 1; fi',
            `if [ "$1" = usage ] && [ "$2" = --json ]; then printf '%s\\n' ${shellQuote(quota)}; exit 0; fi`,
            `exec ${shellQuote(nodePath)} ${shellQuote(mockAgentPath)} "$@"`,
            "",
          ].join("\n"),
          { mode: 0o755 },
        );
        const cliExecutable = {
          executablePath: agyPath,
          harnessPath: null,
          source: "path",
          version: null,
          managedVersionDirectory: null,
        } satisfies AntigravityInstallation.AntigravityExecutable;
        const launches: Array<{
          args: ReadonlyArray<string>;
          env: NodeJS.ProcessEnv | undefined;
        }> = [];
        const observedSpawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (command._tag !== "StandardCommand") {
              return yield* Effect.die("Unexpected process pipeline.");
            }
            const handle = yield* spawner.spawn(command);
            launches.push({ args: command.args.map(String), env: commandEnvironment(command.options.env) });
            return handle;
          }),
        );
        const instanceId = ProviderInstanceId.make("antigravity");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        const instance = yield* AntigravityDriver.create({
          instanceId,
          displayName: "Antigravity",
          enabled: true,
          config: AntigravityDriver.defaultConfig(),
          environment: [
            { name: "PATH", value: `${root}:${baseEnv.PATH ?? ""}`, sensitive: false },
            { name: "T3_ACP_ANTIGRAVITY", value: "1", sensitive: false },
            { name: "GEMINI_API_KEY", value: "unused-test-value", sensitive: true },
          ],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: root,
              resolve: () => Effect.succeed(cliExecutable),
              acquire: () => Effect.succeed(cliExecutable),
            }),
          ),
          Effect.provideService(HostProcess.Environment, {
            HOME: baseEnv.HOME ?? root,
            PATH: `${root}:${baseEnv.PATH ?? ""}`,
          }),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
          Effect.provideService(AntigravityKeyringChecker, () => Effect.succeed(hasKeyring)),
        );

        const authenticatedUpdate = yield* instance.snapshot.streamChanges.pipe(
          Stream.filter((snapshot) => snapshot.auth.status === "authenticated" && snapshot.models.length > 0),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* instance.snapshot.refresh;
        const ready = yield* Fiber.join(authenticatedUpdate);
        expect(ready._tag).toBe("Some");
        if (ready._tag === "Some") {
          expect(ready.value.installed).toBe(true);
          expect(ready.value.status).toBe("ready");
          expect(ready.value.models.length).toBeGreaterThan(0);
          expect(ready.value.usageLimits?.windows).toEqual([
            {
              id: "gemini-weekly",
              label: "Gemini · Weekly",
              kind: "weekly",
              usedPercent: 25,
              resetsAt: "2099-01-02T00:00:00.000Z",
              windowDurationMins: 10_080,
            },
          ]);
        }
        const cliLaunches = launches.filter((launch) => launch.args[0] === "acp");
        expect(cliLaunches).toHaveLength(1);
        expect(cliLaunches[0]?.args).toEqual([
          "acp",
          "--gemini-dir",
          directories.profile,
          "--app-data-dir",
          "antigravity-acp",
        ]);
        expect(cliLaunches[0]?.env?.SSH_CONNECTION).toBeUndefined();
        expect(cliLaunches[0]?.env?.ANTIGRAVITY_HARNESS_PATH).toBeUndefined();
        expect(cliLaunches[0]?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
        const quotaLaunches = () => launches.filter((launch) => launch.args[0] === "usage");
        const quotaLaunch = quotaLaunches()[0];
        expect(quotaLaunch?.args).toEqual(["usage", "--json"]);
        expect(quotaLaunch?.env?.HOME).toBeDefined();
        expect(quotaLaunch?.env?.HOME).not.toBe(baseEnv.HOME);
        expect(quotaLaunch?.env?.GEMINI_API_KEY).toBeUndefined();
        expect(quotaLaunch?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
        const quotaLaunchCount = quotaLaunches().length;
        const profileToken = path.join(directories.profile, "antigravity-acp", "antigravity-oauth-token");
        yield* fs.writeFileString(profileToken, "fixture profile token");
        yield* Effect.addFinalizer(() => fs.remove(profileToken).pipe(Effect.ignore));
        const isolated = yield* instance.snapshot.refresh;
        expect(isolated.usageLimits?.unavailable?.reason).toBe("probeFailed");
        expect(isolated.usageLimits?.windows).toEqual([]);
        expect(quotaLaunches()).toHaveLength(quotaLaunchCount + 1);
        expect(quotaLaunches().at(-1)?.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
        expect(launches.filter((launch) => launch.args[0] === "acp")).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "isolates agy CLI keyring with SSH_CONNECTION when a profile token exists",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const nodePath = yield* HostProcess.ExecutablePath;
        const baseEnv = yield* HostProcess.Environment;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-profile-token-" });
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const agyPath = path.join(root, "agy");
        yield* fs.writeFileString(
          agyPath,
          `#!/bin/sh\nif [ "$1" = usage ]; then exit 1; fi\nexec ${shellQuote(nodePath)} ${shellQuote(mockAgentPath)} "$@"\n`,
          { mode: 0o755 },
        );
        const cliExecutable = {
          executablePath: agyPath,
          harnessPath: null,
          source: "path",
          version: null,
          managedVersionDirectory: null,
        } satisfies AntigravityInstallation.AntigravityExecutable;
        const instanceId = ProviderInstanceId.make("antigravity-profile-isolated");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        yield* fs.makeDirectory(path.join(directories.profile, "antigravity-acp"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(directories.profile, "antigravity-acp", "antigravity-oauth-token"),
          JSON.stringify({ token: { access_token: "fixture-profile-token" } }),
        );
        const launches: Array<{
          args: ReadonlyArray<string>;
          env: NodeJS.ProcessEnv | undefined;
        }> = [];
        const observedSpawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (command._tag !== "StandardCommand") {
              return yield* Effect.die("Unexpected process pipeline.");
            }
            const handle = yield* spawner.spawn(command);
            launches.push({ args: command.args.map(String), env: commandEnvironment(command.options.env) });
            return handle;
          }),
        );
        const instance = yield* AntigravityDriver.create({
          instanceId,
          displayName: "Antigravity Work",
          enabled: true,
          config: AntigravityDriver.defaultConfig(),
          environment: [
            { name: "PATH", value: `${root}:${baseEnv.PATH ?? ""}`, sensitive: false },
            { name: "T3_ACP_ANTIGRAVITY", value: "1", sensitive: false },
          ],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: root,
              resolve: () => Effect.succeed(cliExecutable),
              acquire: () => Effect.succeed(cliExecutable),
            }),
          ),
          Effect.provideService(HostProcess.Environment, {
            HOME: baseEnv.HOME ?? root,
            PATH: `${root}:${baseEnv.PATH ?? ""}`,
          }),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
          Effect.provideService(AntigravityKeyringChecker, () => Effect.succeed(false)),
        );

        const authenticatedUpdate = yield* instance.snapshot.streamChanges.pipe(
          Stream.filter((snapshot) => snapshot.auth.status === "authenticated"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* instance.snapshot.refresh;
        const ready = yield* Fiber.join(authenticatedUpdate);
        expect(ready._tag).toBe("Some");
        const cliLaunches = launches.filter((launch) => launch.args[0] === "acp");
        expect(cliLaunches).toHaveLength(1);
        expect(cliLaunches[0]?.env?.SSH_CONNECTION).toBe("127.0.0.1 0 127.0.0.1 0");
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "does not launch ACP when neither stored credentials nor quota confirm sign-in",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-signed-out-" });
        const agyPath = path.join(root, "agy");
        yield* fs.writeFileString(agyPath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        const cliExecutable = {
          executablePath: agyPath,
          harnessPath: null,
          source: "path",
          version: null,
          managedVersionDirectory: null,
        } satisfies AntigravityInstallation.AntigravityExecutable;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const observedSpawner = ChildProcessSpawner.make((command) => {
          if (command._tag !== "StandardCommand" || command.args[0] !== "usage")
            return Effect.die("Unexpected ACP launch without stored credentials.");
          return spawner.spawn(command);
        });
        const instance = yield* AntigravityDriver.create({
          instanceId: ProviderInstanceId.make("antigravity"),
          displayName: "Antigravity",
          enabled: true,
          config: AntigravityDriver.defaultConfig(),
          environment: [],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: root,
              resolve: () => Effect.succeed(cliExecutable),
              acquire: () => Effect.succeed(cliExecutable),
            }),
          ),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
          Effect.provideService(AntigravityKeyringChecker, () => Effect.succeed(false)),
        );

        const snapshot = yield* instance.snapshot.refresh;
        expect(snapshot.installed).toBe(true);
        expect(snapshot.auth.status).toBe("unknown");
        expect(snapshot.models).toEqual([]);
      }).pipe(Effect.scoped),
  );
});
