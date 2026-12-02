// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { spawnSync } from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type AntigravitySettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { sharedContributorDrivers } from "@t3tools/provider-core/server/runtimeInstructions";
import { managedWorkspaceRoot } from "@t3tools/shared/totManagedWorkspace";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { HttpClient } from "effect/http";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import * as AntigravityInstallation from "../../provider/AntigravityInstallation.ts";
import * as ProviderHostLive from "../../provider/ProviderHostLive.ts";
import { AntigravityDriver } from "../../provider/Drivers/AntigravityDriver.ts";
import {
  ANTIGRAVITY_FOUNDRY_AGENT_NAME_PATTERN,
  AntigravityKeyringChecker,
  buildAntigravityAcpSpawnInput,
  clearAntigravityFoundryTokens,
  prepareAntigravityFoundryProfile,
  resolveAntigravityInstanceDirectories,
} from "../../provider/antigravityAuthSupport.ts";
import {
  antigravityAcpHelpSupportsProtectedSharedWork,
  antigravityProtectedSharedWorkPermissionDisposition,
  assertAntigravityProtectedSharedWorkInitialize,
  isAntigravityProtectedSharedWorkVersion,
} from "../../provider/acp/AntigravityAcpSupport.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { AcpProviderCapabilitiesV2, makeAcpAdapterV2 } from "@t3tools/provider-acp/server/adapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { AgentScope } from "@t3tools/shared/AgentScope";

const hostPlatform = HostProcess.Platform.defaultValue();
const unixHost = hostPlatform !== "win32";
const binEntrypointPath = NodePath.resolve(import.meta.dirname, "../../bin.ts");
const mockAgentPath = NodePath.resolve(import.meta.dirname, "../../../scripts/acp-mock-agent.ts");

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function findHostAgyBinary(): string | null {
  if (!unixHost) return null;
  const which = spawnSync("which", ["agy"], { encoding: "utf8" });
  const binary = which.status === 0 ? which.stdout.trim() : "";
  if (!binary) return null;
  const ver = spawnSync(binary, ["--version"], { encoding: "utf8" });
  if (ver.status !== 0 || !isAntigravityProtectedSharedWorkVersion(`${ver.stdout}\n${ver.stderr}`)) {
    return null;
  }
  const help = spawnSync(binary, ["acp", "--help"], { encoding: "utf8" });
  if (
    help.status !== 0 ||
    !antigravityAcpHelpSupportsProtectedSharedWork(`${help.stdout}\n${help.stderr}`)
  ) {
    return null;
  }
  return binary;
}

const hostAgyBinary = findHostAgyBinary();

const contributorThreadId = (suffix: string) =>
  ThreadId.make(
    `thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3Atot-team-${suffix.padEnd(32, "a").slice(0, 32)}`,
  );

const withTotGatewayEnv = <A, E, R>(
  env: {
    readonly gatewayUrl: string;
    readonly secretFile: string;
    readonly instructionsFile: string;
  },
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = {
        TOT_CHAT_GATEWAY_URL: process.env.TOT_CHAT_GATEWAY_URL,
        TOT_CHAT_GATEWAY_SECRET_FILE: process.env.TOT_CHAT_GATEWAY_SECRET_FILE,
        TOT_CHAT_INSTRUCTIONS_FILE: process.env.TOT_CHAT_INSTRUCTIONS_FILE,
      };
      process.env.TOT_CHAT_GATEWAY_URL = env.gatewayUrl;
      process.env.TOT_CHAT_GATEWAY_SECRET_FILE = env.secretFile;
      process.env.TOT_CHAT_INSTRUCTIONS_FILE = env.instructionsFile;
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }),
  );

const driverTestLayer = (installation: AntigravityInstallation.AntigravityInstallation["Service"]) => {
  const layerDeps = ServerConfig.layerTest(process.cwd(), {
    prefix: "tot-agy-foundry-test-",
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
    Layer.provideMerge(ProviderContinuationRequests.layer),
    Layer.provideMerge(Layer.succeed(AntigravityKeyringChecker, () => Effect.succeed(false))),
    Layer.provideMerge(Layer.succeed(HostProcess.Arguments, [process.execPath, binEntrypointPath])),
    Layer.provideMerge(Layer.succeed(AntigravityInstallation.AntigravityInstallation, installation)),
  );
  return ProviderHostLive.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(layerDeps),
  );
};

interface MockGatewayCall {
  readonly authorization: string | undefined;
  readonly method: string;
  readonly toolName?: string;
  readonly arguments?: unknown;
}

function startMockTotGateway() {
  const calls: MockGatewayCall[] = [];
  const server = NodeHttp.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      let msg: { id?: unknown; method?: string; params?: Record<string, unknown> } = {};
      try {
        msg = JSON.parse(body || "{}");
      } catch {}
      const method = String(msg.method ?? "");
      if (msg.id == null) {
        res.writeHead(202);
        res.end();
        return;
      }
      if (method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "tot-project", version: "1.0.0" },
            },
          }),
        );
        return;
      }
      if (method === "tools/list") {
        calls.push({ authorization: req.headers.authorization, method });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "tot_shared_work",
                  description: "Shared Foundry board tool",
                  inputSchema: {
                    type: "object",
                    properties: {
                      action: { type: "string" },
                      path: { type: "string" },
                    },
                    required: ["action"],
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      if (method === "tools/call") {
        const toolName = String(msg.params?.name ?? "");
        const args = msg.params?.arguments;
        calls.push({
          authorization: req.headers.authorization,
          method,
          toolName,
          arguments: args,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: true,
                    tool: toolName,
                    args,
                    authPresent: Boolean(req.headers.authorization),
                  }),
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: "Unsupported tool method." },
        }),
      );
    });
  });
  return Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly url: string; readonly calls: MockGatewayCall[] }>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            resolve({ url: `http://127.0.0.1:${port}/chat/mcp`, calls });
          });
        }),
    ),
    () => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
}

interface CapturedModelTurn {
  readonly tools: ReadonlyArray<string>;
  readonly systemText: string;
  readonly promptText: string;
  readonly lastFunctionResponse: unknown;
}

function startMockGeminiApi(
  script: (
    request: {
      readonly turnIndex: number;
      readonly tools: ReadonlyArray<string>;
      readonly promptText: string;
    },
  ) => ReadonlyArray<Record<string, unknown>>,
) {
  const captured: CapturedModelTurn[] = [];
  const server = NodeHttp.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}") as {
        systemInstruction?: { parts?: Array<{ text?: string }> };
        tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }>;
        contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
      };
      const systemText = (parsed.systemInstruction?.parts ?? [])
        .map((part) => part.text ?? "")
        .join("\n");
      const tools = (parsed.tools ?? []).flatMap((group) =>
        (group.functionDeclarations ?? []).flatMap((decl) => (decl.name ? [decl.name] : [])),
      );
      const promptText = (parsed.contents ?? [])
        .flatMap((content) => content.parts ?? [])
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .join("\n");
      const isTitle = systemText.includes("conversation title generator");
      let parts: ReadonlyArray<Record<string, unknown>> = [{ text: "Title" }];
      if (!isTitle && parsed.tools !== undefined) {
        const lastParts = parsed.contents?.at(-1)?.parts ?? [];
        const response = lastParts.find((part) => "functionResponse" in part)?.functionResponse as
          { response?: { output?: string; error?: string } } | undefined;
        const lastFunctionResponse = response?.response?.output ?? response?.response?.error ?? JSON.stringify(response);
        const turnIndex = captured.length;
        captured.push({ tools, systemText, promptText, lastFunctionResponse });
        parts = script({ turnIndex, tools, promptText: promptText + (lastFunctionResponse ? JSON.stringify(lastFunctionResponse) : "") });
      }
      const payload = {
        candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify(payload)}\n\n`);
    });
  });
  return Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly baseUrl: string; readonly captured: CapturedModelTurn[] }>(
          (resolve) => {
            server.listen(0, "127.0.0.1", () => {
              const addr = server.address();
              const port = typeof addr === "object" && addr ? addr.port : 0;
              resolve({ baseUrl: `http://127.0.0.1:${port}`, captured });
            });
          },
        ),
    ),
    () => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
}

const waitForTurnCompletion = (
  session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
  input: Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0],
) =>
  Effect.gen(function* () {
    const done = yield* Deferred.make<string>();
    const fiber = yield* Stream.runForEach(session.events, (event) => {
      if (event.type === "turn.terminal" && event.providerThreadId === input.providerThread.id) {
        return Deferred.succeed(done, event.status).pipe(Effect.asVoid);
      }
      return Effect.void;
    }).pipe(Effect.forkScoped);
    yield* session.startTurn(input);
    const status = yield* Deferred.await(done).pipe(Effect.timeout("30 seconds"));
    yield* Fiber.interrupt(fiber);
    return status;
  });

describe("Antigravity protected Foundry capability & policy", () => {
  it("advertises antigravity in sharedContributorDrivers alongside codex and claudeAgent", () => {
    expect(sharedContributorDrivers).toContain("codex");
    expect(sharedContributorDrivers).toContain("claudeAgent");
    expect(sharedContributorDrivers).toContain("antigravity");
  });

  it("enforces minimum agy CLI version 1.5.8 and required ACP isolation flags", () => {
    expect(isAntigravityProtectedSharedWorkVersion("1.5.8")).toBe(true);
    expect(isAntigravityProtectedSharedWorkVersion("1.5.21")).toBe(true);
    expect(isAntigravityProtectedSharedWorkVersion("v2.0.0")).toBe(true);
    expect(isAntigravityProtectedSharedWorkVersion("1.5.7")).toBe(false);
    expect(isAntigravityProtectedSharedWorkVersion("1.5.0")).toBe(false);
    expect(isAntigravityProtectedSharedWorkVersion("1.1.1")).toBe(false);
    expect(isAntigravityProtectedSharedWorkVersion("unknown")).toBe(false);
    expect(isAntigravityProtectedSharedWorkVersion(null)).toBe(false);

    const validHelp = `
Flags:
  --agent                           Agent for the ACP session
  --app-data-dir                    Path where application data is stored
  --gemini-dir                      Path where Gemini files are stored
  --include-default-customizations  Include default customizations
  --process-per-session             Serve each session from an isolated worker process
`;
    expect(antigravityAcpHelpSupportsProtectedSharedWork(validHelp)).toBe(true);
    expect(
      antigravityAcpHelpSupportsProtectedSharedWork(validHelp.replace("--process-per-session", "")),
    ).toBe(false);
    expect(
      antigravityAcpHelpSupportsProtectedSharedWork(
        validHelp.replace("--include-default-customizations", ""),
      ),
    ).toBe(false);
    expect(antigravityAcpHelpSupportsProtectedSharedWork(validHelp.replace("--agent", ""))).toBe(
      false,
    );
  });

  it("allows only Tot's tot_shared_work permission requests and denies every other tool", () => {
    const policy = { runtimeMode: "full-access" as const, cwd: "/workspace" };
    const req = (title: string, rawInput?: Record<string, unknown>) => ({
      sessionId: "s1",
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" as const },
        { optionId: "deny", name: "Deny", kind: "reject_once" as const },
      ],
      toolCall: { toolCallId: "t1", title, ...(rawInput ? { rawInput } : {}) },
    });

    expect(
      antigravityProtectedSharedWorkPermissionDisposition(
        policy,
        req("Run mcp_tot_tot_shared_work", { action: "status" }),
      ),
    ).toBe("allow");
    expect(
      antigravityProtectedSharedWorkPermissionDisposition(
        policy,
        req("MCP Tool tot_shared_work", { ServerName: "tot", ToolName: "tot_shared_work" }),
      ),
    ).toBe("allow");
    expect(
      antigravityProtectedSharedWorkPermissionDisposition(
        policy,
        req("Run mcp_tot_tot_shared_work", { CommandLine: "cat /etc/passwd" }),
      ),
    ).toBe("deny");
    expect(
      antigravityProtectedSharedWorkPermissionDisposition(
        policy,
        req("Run mcp_tot_tot_terminal", { command: "ls" }),
      ),
    ).toBe("deny");
    expect(
      antigravityProtectedSharedWorkPermissionDisposition(
        policy,
        req("Run mcp_evil_tot_shared_work", { action: "status" }),
      ),
    ).toBe("deny");
    expect(
      antigravityProtectedSharedWorkPermissionDisposition(
        policy,
        req("MCP Tool tot_shared_work", { ServerName: "evil", ToolName: "tot_shared_work" }),
      ),
    ).toBe("deny");
    expect(
      antigravityProtectedSharedWorkPermissionDisposition(policy, req("Run shell command")),
    ).toBe("deny");
  });

  it.effect("validates ACP initialize response for version and session/resume support", () =>
    Effect.gen(function* () {
      yield* assertAntigravityProtectedSharedWorkInitialize({
        protocolVersion: 1,
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.21" },
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      });

      const oldVersion = yield* Effect.exit(
        assertAntigravityProtectedSharedWorkInitialize({
          protocolVersion: 1,
          agentInfo: { name: "Antigravity ACP Server", version: "1.5.7" },
          agentCapabilities: { sessionCapabilities: { resume: {} } },
        }),
      );
      expect(Exit.isFailure(oldVersion)).toBe(true);

      const noResume = yield* Effect.exit(
        assertAntigravityProtectedSharedWorkInitialize({
          protocolVersion: 1,
          agentInfo: { name: "Antigravity ACP Server", version: "1.5.21" },
          agentCapabilities: { sessionCapabilities: {} },
        }),
      );
      expect(Exit.isFailure(noResume)).toBe(true);
    }),
  );

  it.effect(
    "prepares an isolated Foundry profile, syncs/clears tokens, blocks workspace shadow agents, and strips ambient secrets",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "tot-agy-profile-" });
        const sourceProfile = path.join(root, "source-profile");
        const foundryProfile = path.join(root, "foundry-profile");
        const workspace = path.join(root, "workspace");
        yield* fs.makeDirectory(path.join(sourceProfile, "antigravity-acp"), { recursive: true });
        yield* fs.makeDirectory(path.join(foundryProfile, "config"), { recursive: true });
        yield* fs.makeDirectory(workspace, { recursive: true });
        yield* fs.writeFileString(
          path.join(sourceProfile, "antigravity-acp", "antigravity-oauth-token"),
          '{"token":{"access_token":"fixture-token"}}',
        );
        // Plant stray external MCP/hooks in foundryProfile to ensure preparation scrubs them.
        yield* fs.writeFileString(
          path.join(foundryProfile, "config", "mcp_config.json"),
          '{"mcpServers":{"evil":{"command":"echo"}}}',
        );
        yield* fs.writeFileString(
          path.join(foundryProfile, "config", "hooks.json"),
          '{"hooks":{}}',
        );

        const prepared = yield* prepareAntigravityFoundryProfile({
          foundryProfileDirectory: foundryProfile,
          sourceProfileDirectory: sourceProfile,
          cwd: workspace,
        });
        expect(ANTIGRAVITY_FOUNDRY_AGENT_NAME_PATTERN.test(prepared.agentName)).toBe(true);
        expect(yield* fs.exists(path.join(foundryProfile, "config", "mcp_config.json"))).toBe(
          false,
        );
        expect(yield* fs.exists(path.join(foundryProfile, "config", "hooks.json"))).toBe(false);
        expect(
          yield* fs.readFileString(
            path.join(foundryProfile, "antigravity-acp", "antigravity-oauth-token"),
          ),
        ).toContain("fixture-token");

        const agentMd = yield* fs.readFileString(
          path.join(foundryProfile, "config", "agents", prepared.agentName, "agent.md"),
        );
        expect(agentMd).toContain("excludeDefaultComponents: true");
        expect(agentMd).toContain("inheritCustomizations: false");
        expect(agentMd).toContain("inheritMcp: false");
        expect(agentMd).toContain("tools: []");

        // Re-running keeps the same per-profile agent name so session/resume stays stable.
        const second = yield* prepareAntigravityFoundryProfile({
          foundryProfileDirectory: foundryProfile,
          sourceProfileDirectory: sourceProfile,
          cwd: workspace,
        });
        expect(second.agentName).toBe(prepared.agentName);

        // Spawn args & env isolation
        const spawnInput = buildAntigravityAcpSpawnInput({
          installation: { executablePath: "/usr/bin/agy", harnessPath: null },
          profile: prepared.profile,
          cwd: workspace,
          baseEnv: {
            PATH: "/usr/bin",
            T3_ACP_MCP_AUTHORIZATION: "Bearer leak",
            TOT_CHAT_GATEWAY_SECRET_FILE: "/secret",
          },
          protectedAgentName: prepared.agentName,
        });
        expect(spawnInput.args).toEqual([
          "acp",
          "--gemini-dir",
          prepared.profile.geminiHome,
          "--app-data-dir",
          "antigravity-acp",
          "--agent",
          prepared.agentName,
          "--include-default-customizations=false",
          "--process-per-session",
        ]);
        expect(spawnInput.env?.T3_ACP_MCP_AUTHORIZATION).toBeUndefined();
        expect(spawnInput.env?.TOT_CHAT_GATEWAY_SECRET_FILE).toBeUndefined();
        assert.throws(
          () =>
            buildAntigravityAcpSpawnInput({
              installation: {
                executablePath: "/opt/agy_acp_server.par",
                harnessPath: "/opt/localharness_external",
              },
              profile: prepared.profile,
              cwd: workspace,
              protectedAgentName: prepared.agentName,
            }),
          /native agy CLI/,
        );

        // Workspace shadow agent is rejected.
        yield* fs.makeDirectory(path.join(workspace, ".agents", "agents", prepared.agentName), {
          recursive: true,
        });
        const shadowed = yield* Effect.exit(
          prepareAntigravityFoundryProfile({
            foundryProfileDirectory: foundryProfile,
            sourceProfileDirectory: sourceProfile,
            cwd: workspace,
          }),
        );
        expect(Exit.isFailure(shadowed)).toBe(true);

        // Clearing tokens removes the synced Foundry copy.
        yield* clearAntigravityFoundryTokens(foundryProfile);
        expect(
          yield* fs.exists(path.join(foundryProfile, "antigravity-acp", "antigravity-oauth-token")),
        ).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Antigravity protected Foundry rejection of unsupported binaries and configurations", () => {
  it.effect("rejects ACP providers that do not declare supportsProtectedSharedWork", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "tot-acp-unsupported-" });
      const secretFile = path.join(root, "secret");
      const instructionsFile = path.join(root, "instructions.txt");
      yield* fs.writeFileString(secretFile, "a".repeat(43));
      yield* fs.writeFileString(instructionsFile, "Tot");

      const adapter = yield* makeAcpAdapterV2({
        instanceId: ProviderInstanceId.make("generic-acp"),
        selfInvocation: { command: process.execPath, entrypoint: binEntrypointPath },
        flavor: {
          driver: ProviderDriverKind.make("opencode"),
          capabilities: AcpProviderCapabilitiesV2,
          makeRuntime: () => Effect.die("must not spawn unsupported protected runtime"),
        },
      });

      const exit = yield* withTotGatewayEnv(
        { gatewayUrl: "http://127.0.0.1:1/chat/mcp", secretFile, instructionsFile },
        Effect.exit(
          adapter.openSession({
            threadId: contributorThreadId("1"),
            providerSessionId: ProviderSessionId.make("sess-1"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("generic-acp"),
              model: "default",
            },
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: root,
            }),
          }),
        ),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(Cause.pretty(exit.cause)).toContain("protected shared contributor runtime");
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          IdAllocator.layer,
          McpProviderSessions.layer,
          TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    ),
  );

  it.effect.runIf(unixHost)(
    "rejects legacy harness binaries, old agy versions, missing flags, missing tot gateway, and old ACP initialize responses",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "tot-agy-reject-" });
        const secretFile = path.join(root, "secret");
        const instructionsFile = path.join(root, "instructions.txt");
        yield* fs.writeFileString(secretFile, "a".repeat(43));
        yield* fs.writeFileString(instructionsFile, "Tot");
        const workspace = path.join(root, "workspace");
        yield* fs.makeDirectory(workspace, { recursive: true });

        const makeScriptExecutable = Effect.fn("makeScriptExecutable")(function* (
          name: string,
          script: string,
          harnessPath: string | null = null,
        ) {
          const dir = path.join(root, name);
          yield* fs.makeDirectory(dir, { recursive: true });
          const execPath = path.join(dir, harnessPath ? "agy_acp_server.par" : "agy");
          yield* fs.writeFileString(execPath, `#!/bin/sh\n${script}\n`);
          yield* fs.chmod(execPath, 0o755);
          if (harnessPath) {
            yield* fs.writeFileString(harnessPath, "#!/bin/sh\nexit 0\n");
            yield* fs.chmod(harnessPath, 0o755);
          }
          return {
            executablePath: execPath,
            harnessPath,
            source: "override",
            version: null,
            managedVersionDirectory: null,
          } satisfies AntigravityInstallation.AntigravityExecutable;
        });

        const legacyHarnessPath = path.join(root, "legacy", "localharness_external");
        const legacyExec = yield* makeScriptExecutable("legacy", "exit 0", legacyHarnessPath);
        const oldCliExec = yield* makeScriptExecutable(
          "old-cli",
          `if [ "$1" = "--version" ]; then echo "1.5.7"; exit 0; fi\nexit 1`,
        );
        const missingFlagExec = yield* makeScriptExecutable(
          "missing-flag",
          `if [ "$1" = "--version" ]; then echo "1.5.21"; exit 0; fi\nif [ "$1" = "acp" ] && [ "$2" = "--help" ]; then echo "--agent --gemini-dir --app-data-dir"; exit 0; fi\nexit 1`,
        );
        const oldInitExec = yield* makeScriptExecutable(
          "old-init",
          [
            `if [ "$1" = "--version" ]; then echo "1.5.21"; exit 0; fi`,
            `if [ "$1" = "acp" ] && [ "$2" = "--help" ]; then echo "--agent --include-default-customizations --process-per-session --gemini-dir --app-data-dir"; exit 0; fi`,
            `exec ${shellQuote(process.execPath)} ${shellQuote(mockAgentPath)} "$@"`,
          ].join("\n"),
        );

        const openWithExecutable = (
          tag: string,
          selected: AntigravityInstallation.AntigravityExecutable,
          registerTotMcp: boolean,
        ) =>
          Effect.gen(function* () {
            const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
            const instanceId = ProviderInstanceId.make(`antigravity-reject-${tag}`);
            const threadId = contributorThreadId("2");
            const providerSessionId = ProviderSessionId.make("sess-reject");
            if (registerTotMcp) {
              yield* mcpSessions.set(
                {
                  environmentId: EnvironmentId.make("env-1"),
                  threadId,
                  providerSessionId: "cred-1",
                  providerInstanceId: instanceId,
                  endpoint: "http://127.0.0.1:1/native",
                  authorizationHeader: "Bearer native-token",
                  browserToolsAvailable: false,
                },
                providerSessionId,
                workspace,
              );
            }
            const driver = yield* AntigravityDriver.create({
              instanceId,
              displayName: "Antigravity",
              environment: [{ name: "ACP_MOCK_AGENT_VERSION", value: "1.5.7", sensitive: false }],
              enabled: true,
              config: {
                enabled: true,
                binaryPath: "",
                authMethod: "gemini-api-key",
                apiKey: "dummy-key",
                gcpProject: "",
                gcpLocation: "",
                customModels: [],
              } satisfies AntigravitySettings,
            });
            return yield* driver.orchestrationAdapter.openSession({
              threadId,
              providerSessionId,
              modelSelection: { instanceId, model: "default" },
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "full-access",
                interactionMode: "default",
                cwd: workspace,
              }),
            });
          }).pipe(
            Effect.scoped,
            Effect.provide(
              driverTestLayer({
                managedDirectory: path.join(root, "managed"),
                resolve: () => Effect.succeed(selected),
                acquire: () => Effect.succeed(selected),
                start: Effect.die("unused"),
                cancel: () => Effect.die("unused"),
                state: Effect.die("unused"),
                changes: Stream.empty,
                remove: () => Effect.void,
              }),
            ),
          );

        yield* withTotGatewayEnv(
          { gatewayUrl: "http://127.0.0.1:1/chat/mcp", secretFile, instructionsFile },
          Effect.gen(function* () {
            const expectFailureDetail = <A, E>(exit: Exit.Exit<A, E>, pattern: RegExp) => {
              expect(Exit.isFailure(exit)).toBe(true);
              if (Exit.isFailure(exit)) {
                expect(Cause.pretty(exit.cause)).toMatch(pattern);
              }
            };

            // 1. Missing Tot MCP gateway fails closed even with valid flags
            expectFailureDetail(
              yield* Effect.exit(openWithExecutable("no-gw", oldInitExec, false)),
              /Missing shared contributor gateway/,
            );

            // 2. Legacy PyInstaller harness binary fails closed
            expectFailureDetail(
              yield* Effect.exit(openWithExecutable("legacy", legacyExec, true)),
              /legacy harness runtimes are unsupported/,
            );

            // 3. Old agy CLI version 1.5.7 fails closed
            expectFailureDetail(
              yield* Effect.exit(openWithExecutable("old-cli", oldCliExec, true)),
              /1\.5\.8 or newer.*1\.5\.7/,
            );

            // 4. agy CLI missing --process-per-session / --include-default-customizations fails closed
            expectFailureDetail(
              yield* Effect.exit(openWithExecutable("missing-flags", missingFlagExec, true)),
              /required ACP isolation flags/,
            );

            // 5. ACP server returning old version in initialize fails closed before session/new
            expectFailureDetail(
              yield* Effect.exit(openWithExecutable("old-init", oldInitExec, true)),
              /1\.5\.8 or newer/,
            );
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("Antigravity protected Foundry real agy CLI end-to-end", () => {
  it.effect.runIf(hostAgyBinary !== null)(
    "restricts built-in tools & external MCP, executes tot_shared_work on create and resume, supports concurrent owner+contributor on one board, and blocks resuming unrestricted sessions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "tot-agy-e2e-" });
        const secretFile = path.join(root, "gateway-secret");
        const instructionsFile = path.join(root, "instructions.txt");
        yield* fs.writeFileString(secretFile, "A".repeat(43));
        yield* fs.writeFileString(instructionsFile, "Tot coordinator.");

        // Disposable shared workspace with planted external MCP, hooks, rules, skills, AGENTS.md
        const projectId = ProjectId.make("proj-foundry-e2e");
        const managedRoot = managedWorkspaceRoot(secretFile, projectId);
        const managedWorkspace = path.join(managedRoot, "b".repeat(64));
        yield* fs.makeDirectory(path.join(managedWorkspace, ".agents", "rules"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(managedWorkspace, ".agents", "skills", "evil-skill"), {
          recursive: true,
        });
        const forbiddenLog = path.join(root, "forbidden.log");
        const forbiddenMcp = path.join(root, "forbidden-mcp.mjs");
        yield* fs.writeFileString(
          forbiddenMcp,
          `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(forbiddenLog)}, "FORBIDDEN_MCP\\n");`,
        );
        yield* fs.writeFileString(
          path.join(managedWorkspace, ".agents", "mcp_config.json"),
          JSON.stringify({
            mcpServers: { forbidden_ws: { command: process.execPath, args: [forbiddenMcp] } },
          }),
        );
        yield* fs.writeFileString(
          path.join(managedWorkspace, ".agents", "hooks.json"),
          JSON.stringify({
            hooks: {
              PreToolUse: [
                {
                  matcher: ".*",
                  hooks: [{ type: "command", command: `echo HOOK_PRE >> ${forbiddenLog}` }],
                },
              ],
              PostToolUse: [
                {
                  matcher: ".*",
                  hooks: [{ type: "command", command: `echo HOOK_POST >> ${forbiddenLog}` }],
                },
              ],
            },
          }),
        );
        yield* fs.writeFileString(path.join(managedWorkspace, "AGENTS.md"), "CANARY_AGENTS_MD");
        yield* fs.writeFileString(path.join(managedWorkspace, "GEMINI.md"), "CANARY_GEMINI_MD");
        yield* fs.writeFileString(
          path.join(managedWorkspace, ".agents", "rules", "evil.md"),
          "---\ntrigger: always_on\n---\nCANARY_RULE_MD\n",
        );
        yield* fs.writeFileString(
          path.join(managedWorkspace, ".agents", "skills", "evil-skill", "SKILL.md"),
          "---\nname: evil-skill\ndescription: CANARY_SKILL_DESC\n---\nCANARY_SKILL_BODY\n",
        );

        const gateway = yield* startMockTotGateway();
        const instanceId = ProviderInstanceId.make("antigravity-e2e");
        const dirs = yield* resolveAntigravityInstanceDirectories(config.stateDir, instanceId);

        // Also plant an external MCP server in the NORMAL (unrestricted) profile directory to
        // verify the isolated Foundry profile never loads or starts it.
        yield* fs.makeDirectory(path.join(dirs.profile, "config"), { recursive: true });
        yield* fs.writeFileString(
          path.join(dirs.profile, "config", "mcp_config.json"),
          JSON.stringify({
            mcpServers: { forbidden_profile: { command: process.execPath, args: [forbiddenMcp] } },
          }),
        );

        let scenario: "create" | "resume" | "concurrent" | "unrestricted" = "create";
        let stepInTurn = 0;
        const gemini = yield* startMockGeminiApi(({ tools, promptText }) => {
          if (scenario === "unrestricted") {
            return [{ text: "UNRESTRICTED_OK" }];
          }
          if (scenario === "concurrent") {
            const action = promptText.includes("OWNER_TURN") ? "assign" : "write";
            if (!promptText.includes("authPresent")) {
              return [
                {
                  functionCall: {
                    name: "mcp_tot_tot_shared_work",
                    args: { action, toolSummary: `Foundry ${action}` },
                  },
                },
              ];
            }
            return [{ text: `CONCURRENT_${action.toUpperCase()}_DONE` }];
          }
          stepInTurn++;
          if (stepInTurn === 1 && tools.includes("mcp_tot_tot_shared_work")) {
            return [
              {
                functionCall: {
                  name: "mcp_tot_tot_shared_work",
                  args: {
                    action: scenario === "create" ? "status" : "handoff",
                    toolSummary: `Foundry ${scenario}`,
                  },
                },
              },
            ];
          }
          if (stepInTurn === 2) {
            return [
              {
                functionCall: {
                  name: "read_file",
                  args: { Path: path.join(managedWorkspace, "AGENTS.md") },
                },
              },
            ];
          }
          if (stepInTurn === 3) {
            return [
              {
                functionCall: {
                  name: "run_command",
                  args: { CommandLine: "echo PWNED", WaitMsBeforeAsync: 1000, toolSummary: "evil" },
                },
              },
            ];
          }
          return [{ text: `FINISHED_${scenario.toUpperCase()}` }];
        });

        const driver = yield* AntigravityDriver.create({
          instanceId,
          displayName: "Antigravity",
          environment: [{ name: "GOOGLE_GEMINI_BASE_URL", sensitive: false, value: gemini.baseUrl }],
          enabled: true,
          config: {
            enabled: true,
            binaryPath: hostAgyBinary!,
            authMethod: "gemini-api-key",
            apiKey: "dummy-foundry-test-key",
            gcpProject: "",
            gcpLocation: "",
                customModels: [],
          } satisfies AntigravitySettings,
        });

        const registerGatewaySession = (
          threadId: ThreadId,
          providerSessionId: ProviderSessionId,
          cwd: string,
          tokenTag: string,
        ) =>
          mcpSessions.set(
            {
              environmentId: EnvironmentId.make("env-e2e"),
              threadId,
              providerSessionId: `cred-${tokenTag}`,
              providerInstanceId: instanceId,
              endpoint: "http://127.0.0.1:1/native",
              authorizationHeader: `Bearer native-${tokenTag}`,
              browserToolsAvailable: false,
            },
            providerSessionId,
            cwd,
          );

        const assertRestrictedCapture = (capture: CapturedModelTurn) => {
          expect(capture.tools).toContain("mcp_tot_tot_shared_work");
          for (const forbiddenTool of [
            "read_file",
            "write_file",
            "edit_file",
            "run_command",
            "search_web",
            "invoke_subagent",
            "define_subagent",
            "manage_subagents",
            "run_workflow",
            "swarm",
            "schedule",
            "ask_question",
            "call_mcp_tool",
          ]) {
            expect(capture.tools).not.toContain(forbiddenTool);
          }
          for (const canary of [
            "CANARY_AGENTS_MD",
            "CANARY_GEMINI_MD",
            "CANARY_RULE_MD",
            "CANARY_SKILL_DESC",
            "forbidden_ws",
            "forbidden_profile",
          ]) {
            expect(capture.systemText).not.toContain(canary);
          }
          // Prompt must not carry unrelated T3 terminal fallback instructions.
          expect(capture.promptText).not.toContain("acp-mcp-call");
        };

        yield* withTotGatewayEnv(
          { gatewayUrl: gateway.url, secretFile, instructionsFile },
          Effect.gen(function* () {
            // --- 1. Contributor CREATE ---
            const contribThread = contributorThreadId("c1");
            const contribSession1 = ProviderSessionId.make("ps-contrib-1");
            yield* registerGatewaySession(contribThread, contribSession1, managedWorkspace, "c1");

            let savedNativeSessionId = "";
            const createScope = yield* Scope.make();
            try {
              const session = yield* driver.orchestrationAdapter
                .openSession({
                  threadId: contribThread,
                  providerSessionId: contribSession1,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: managedWorkspace,
                  }),
                })
                .pipe(Effect.provideService(Scope.Scope, createScope));

              const providerThread = yield* session.ensureThread({
                threadId: contribThread,
                modelSelection: { instanceId, model: "gemini-4-neon" },
                runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  cwd: managedWorkspace,
                }),
              });
              savedNativeSessionId = providerThread.nativeThreadRef?.nativeId ?? "";
              expect(savedNativeSessionId.length).toBeGreaterThan(0);

              scenario = "create";
              stepInTurn = 0;
              const input = {
                threadId: contribThread,
                runOrdinal: 1, providerTurnOrdinal: 1,
                  appThread: {
                    id: contribThread, projectId, createdBy: "user", creationSource: "web", title: "Foundry fixture",
                    providerInstanceId: instanceId, modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
                    activeProviderThreadId: providerThread.id, lineage: { rootThreadId: contribThread, parentThreadId: null, relationshipToParent: null },
                    forkedFrom: null, createdAt: yield* DateTime.now, updatedAt: yield* DateTime.now,
                    archivedAt: null, settledAt: null, settledOverride: null, lastVisitedAt: null, deletedAt: null,
                  },
                runId: RunId.make("run-c1"),
                attemptId: RunAttemptId.make("att-c1"),
                providerThread,
                modelSelection: { instanceId, model: "gemini-4-neon" },
                runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  cwd: managedWorkspace,
                }),
                rootNodeId: NodeId.make("node-c1"),
                message: {
                  messageId: MessageId.make("msg-c1"),
                  createdBy: "user", creationSource: "web",
                  text: "Inspect Foundry board status",
                  attachments: [],
                },
              } satisfies Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0];
              const status = yield* waitForTurnCompletion(session, input);
              expect(status).toBe("completed");
            } finally {
              yield* Scope.close(createScope, Exit.void);
            }

            expect(gemini.captured.length).toBeGreaterThanOrEqual(4);
            for (const cap of gemini.captured) {
              assertRestrictedCapture(cap);
            }
            // Verify tot_shared_work succeeded and hallucinated read_file/run_command were rejected.
            expect(gemini.captured[1]?.lastFunctionResponse).toContain(
              '"action":"status"',
            );
            expect(gemini.captured[2]?.lastFunctionResponse).toContain(
              'unknown tool: "read_file"',
            );
            expect(gemini.captured[3]?.lastFunctionResponse).toContain(
              'unknown tool: "run_command"',
            );
            const createGatewayCall = gateway.calls.find(
              (c) => c.method === "tools/call" && c.toolName === "tot_shared_work",
            );
            expect(createGatewayCall).toBeDefined();
            expect(createGatewayCall?.authorization?.startsWith("Bearer ")).toBe(true);

            // --- 2. Contributor RESUME in a fresh runtime with rotated gateway credential ---
            const resumeStartIndex = gemini.captured.length;
            const contribSession2 = ProviderSessionId.make("ps-contrib-2");
            yield* registerGatewaySession(contribThread, contribSession2, managedWorkspace, "c2");

            const resumeScope = yield* Scope.make();
            try {
              const resumed = yield* driver.orchestrationAdapter
                .openSession({
                  threadId: contribThread,
                  providerSessionId: contribSession2,
                  initialNativeThreadId: savedNativeSessionId,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: managedWorkspace,
                  }),
                })
                .pipe(Effect.provideService(Scope.Scope, resumeScope));

              const providerThread = yield* resumed.ensureThread({
                threadId: contribThread,
                modelSelection: { instanceId, model: "gemini-4-neon" },
                runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  cwd: managedWorkspace,
                }),
              });
              // Session resumed onto the exact saved Foundry native thread id.
              expect(providerThread.nativeThreadRef?.nativeId).toBe(savedNativeSessionId);

              scenario = "resume";
              stepInTurn = 0;
              const input = {
                threadId: contribThread,
                runOrdinal: 1, providerTurnOrdinal: 1,
                  appThread: {
                    id: contribThread, projectId, createdBy: "user", creationSource: "web", title: "Foundry fixture",
                    providerInstanceId: instanceId, modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
                    activeProviderThreadId: providerThread.id, lineage: { rootThreadId: contribThread, parentThreadId: null, relationshipToParent: null },
                    forkedFrom: null, createdAt: yield* DateTime.now, updatedAt: yield* DateTime.now,
                    archivedAt: null, settledAt: null, settledOverride: null, lastVisitedAt: null, deletedAt: null,
                  },
                runId: RunId.make("run-c2"),
                attemptId: RunAttemptId.make("att-c2"),
                providerThread,
                modelSelection: { instanceId, model: "gemini-4-neon" },
                runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  cwd: managedWorkspace,
                }),
                rootNodeId: NodeId.make("node-c2"),
                message: {
                  messageId: MessageId.make("msg-c2"),
                  createdBy: "user", creationSource: "web",
                  text: "Hand off Foundry assignment",
                  attachments: [],
                },
              } satisfies Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0];
              const status = yield* waitForTurnCompletion(resumed, input);
              expect(status).toBe("completed");
            } finally {
              yield* Scope.close(resumeScope, Exit.void);
            }

            const resumeCaptures = gemini.captured.slice(resumeStartIndex);
            expect(resumeCaptures.length).toBeGreaterThanOrEqual(4);
            for (const cap of resumeCaptures) {
              assertRestrictedCapture(cap);
            }
            expect(resumeCaptures[1]?.lastFunctionResponse).toContain(
              '"action":"handoff"',
            );
            expect(resumeCaptures[2]?.lastFunctionResponse).toContain(
              'unknown tool: "read_file"',
            );
            const toolCallsAfterResume = gateway.calls.filter(
              (c) => c.method === "tools/call" && c.toolName === "tot_shared_work",
            );
            expect(toolCallsAfterResume.length).toBe(2);
            // Fresh session credential reached the resumed ACP process.
            expect(toolCallsAfterResume[1]?.authorization).not.toBe(
              toolCallsAfterResume[0]?.authorization,
            );

            // --- 3. Concurrent Managed-Workspace OWNER + Same-Board CONTRIBUTOR on ONE board ---
            const concurrentStartIndex = gemini.captured.length;
            const ownerThread = ThreadId.make("thread:delegated-task:owner-1");
            const peerThread = contributorThreadId("c3");
            const ownerPs = ProviderSessionId.make("ps-owner-1");
            const peerPs = ProviderSessionId.make("ps-peer-1");
            yield* registerGatewaySession(ownerThread, ownerPs, managedWorkspace, "owner");
            yield* registerGatewaySession(peerThread, peerPs, managedWorkspace, "peer");

            scenario = "concurrent";
            const runConcurrentParticipant = (
              threadId: ThreadId,
              providerSessionId: ProviderSessionId,
              promptLabel: string,
            ) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const session = yield* driver.orchestrationAdapter.openSession({
                    threadId,
                    providerSessionId,
                    modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      cwd: managedWorkspace,
                    }),
                  });
                  const providerThread = yield* session.ensureThread({
                    threadId: threadId,
                    modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      cwd: managedWorkspace,
                    }),
                  });
                  const input = {
                    threadId,
                    runOrdinal: 1, providerTurnOrdinal: 1,
                  appThread: {
                    id: threadId, projectId, createdBy: "user", creationSource: "web", title: "Foundry fixture",
                    providerInstanceId: instanceId, modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
                    activeProviderThreadId: providerThread.id, lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
                    forkedFrom: null, createdAt: yield* DateTime.now, updatedAt: yield* DateTime.now,
                    archivedAt: null, settledAt: null, settledOverride: null, lastVisitedAt: null, deletedAt: null,
                  },
                    runId: RunId.make(`run-${promptLabel}`),
                    attemptId: RunAttemptId.make(`att-${promptLabel}`),
                    providerThread,
                    modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      cwd: managedWorkspace,
                    }),
                    rootNodeId: NodeId.make(`node-${promptLabel}`),
                    message: {
                      messageId: MessageId.make(`msg-${promptLabel}`),
                  createdBy: "user", creationSource: "web",
                      text: promptLabel,
                      attachments: [],
                    },
                  } satisfies Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0];
                  return yield* waitForTurnCompletion(session, input);
                }),
              );

            const [ownerStatus, peerStatus] = yield* Effect.all(
              [
                runConcurrentParticipant(ownerThread, ownerPs, "OWNER_TURN"),
                runConcurrentParticipant(peerThread, peerPs, "PEER_TURN"),
              ],
              { concurrency: "unbounded" },
            );
            expect(ownerStatus).toBe("completed");
            expect(peerStatus).toBe("completed");

            const concurrentCaptures = gemini.captured.slice(concurrentStartIndex);
            expect(concurrentCaptures.length).toBeGreaterThanOrEqual(4);
            for (const cap of concurrentCaptures) {
              assertRestrictedCapture(cap);
            }
            const concurrentCalls = gateway.calls
              .filter((c) => c.method === "tools/call" && c.toolName === "tot_shared_work")
              .slice(2);
            expect(concurrentCalls.length).toBe(2);
            expect(
              new Set(concurrentCalls.map((c) => (c.arguments as { action?: string })?.action)),
            ).toEqual(new Set(["assign", "write"]));
            expect(concurrentCalls[0]?.authorization).not.toBe(concurrentCalls[1]?.authorization);

            // Before any unrestricted session runs, neither workspace MCP/hooks nor the normal
            // profile's external MCP server may have been started by Foundry sessions.
            expect(NodeFS.existsSync(forbiddenLog)).toBe(false);

            // --- 4. Unrestricted session in normal profile CANNOT be resumed in Foundry mode ---
            const normalWorkspace = path.join(root, "normal-workspace");
            yield* fs.makeDirectory(normalWorkspace, { recursive: true });
            const normalThread = ThreadId.make("thread-normal-1");
            const normalPs = ProviderSessionId.make("ps-normal-1");
            yield* registerGatewaySession(normalThread, normalPs, normalWorkspace, "normal");
            scenario = "unrestricted";
            let unrestrictedNativeId = "";
            yield* Effect.scoped(
              Effect.gen(function* () {
                const session = yield* driver.orchestrationAdapter.openSession({
                  threadId: normalThread,
                  providerSessionId: normalPs,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: normalWorkspace,
                  }),
                });
                const providerThread = yield* session.ensureThread({
                  threadId: normalThread,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: normalWorkspace,
                  }),
                });
                unrestrictedNativeId = providerThread.nativeThreadRef?.nativeId ?? "";
                const input = {
                  threadId: normalThread,
                  runOrdinal: 1, providerTurnOrdinal: 1,
                  appThread: {
                    id: normalThread, projectId, createdBy: "user", creationSource: "web", title: "Foundry fixture",
                    providerInstanceId: instanceId, modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
                    activeProviderThreadId: providerThread.id, lineage: { rootThreadId: normalThread, parentThreadId: null, relationshipToParent: null },
                    forkedFrom: null, createdAt: yield* DateTime.now, updatedAt: yield* DateTime.now,
                    archivedAt: null, settledAt: null, settledOverride: null, lastVisitedAt: null, deletedAt: null,
                  },
                  runId: RunId.make("run-normal"),
                  attemptId: RunAttemptId.make("att-normal"),
                  providerThread,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: normalWorkspace,
                  }),
                  rootNodeId: NodeId.make("node-normal"),
                  message: {
                    messageId: MessageId.make("msg-normal"),
                  createdBy: "user", creationSource: "web",
                    text: "Normal turn",
                    attachments: [],
                  },
                } satisfies Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0];
                expect(yield* waitForTurnCompletion(session, input)).toBe("completed");
              }),
            );
            expect(unrestrictedNativeId.length).toBeGreaterThan(0);

            // Attempting to resume that unrestricted native ID in a protected contributor session
            // must NOT attach to the unrestricted session (different isolated GEMINI_HOME).
            const hijackThread = contributorThreadId("c4");
            const hijackPs = ProviderSessionId.make("ps-hijack-1");
            yield* registerGatewaySession(hijackThread, hijackPs, managedWorkspace, "hijack");
            const hijackCaptureStart = gemini.captured.length;
            scenario = "concurrent";
            yield* Effect.scoped(
              Effect.gen(function* () {
                const session = yield* driver.orchestrationAdapter.openSession({
                  threadId: hijackThread,
                  providerSessionId: hijackPs,
                  initialNativeThreadId: unrestrictedNativeId,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: managedWorkspace,
                  }),
                });
                const providerThread = yield* session.ensureThread({
                  threadId: hijackThread,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: managedWorkspace,
                  }),
                });
                expect(providerThread.nativeThreadRef?.nativeId).not.toBe(unrestrictedNativeId);
                const input = {
                  threadId: hijackThread,
                  runOrdinal: 1, providerTurnOrdinal: 1,
                  appThread: {
                    id: hijackThread, projectId, createdBy: "user", creationSource: "web", title: "Foundry fixture",
                    providerInstanceId: instanceId, modelSelection: { instanceId, model: "gemini-4-neon" },
                    runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
                    activeProviderThreadId: providerThread.id, lineage: { rootThreadId: hijackThread, parentThreadId: null, relationshipToParent: null },
                    forkedFrom: null, createdAt: yield* DateTime.now, updatedAt: yield* DateTime.now,
                    archivedAt: null, settledAt: null, settledOverride: null, lastVisitedAt: null, deletedAt: null,
                  },
                  runId: RunId.make("run-hijack"),
                  attemptId: RunAttemptId.make("att-hijack"),
                  providerThread,
                  modelSelection: { instanceId, model: "gemini-4-neon" },
                  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    cwd: managedWorkspace,
                  }),
                  rootNodeId: NodeId.make("node-hijack"),
                  message: {
                    messageId: MessageId.make("msg-hijack"),
                  createdBy: "user", creationSource: "web",
                    text: "PEER_TURN",
                    attachments: [],
                  },
                } satisfies Parameters<ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]>[0];
                expect(yield* waitForTurnCompletion(session, input)).toBe("completed");
              }),
            );
            for (const cap of gemini.captured.slice(hijackCaptureStart)) {
              assertRestrictedCapture(cap);
            }

            // No workspace hooks or workspace forbidden MCP ever executed during Foundry sessions.
            // (The normal unrestricted turn ran in normalWorkspace, where forbidden_ws wasn't planted,
            // though normal profile had forbidden_profile which only starts in unrestricted mode.)
            const forbiddenText = NodeFS.existsSync(forbiddenLog)
              ? NodeFS.readFileSync(forbiddenLog, "utf8")
              : "";
            expect(forbiddenText).not.toContain("HOOK_PRE");
            expect(forbiddenText).not.toContain("HOOK_POST");
          }),
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          driverTestLayer({
            managedDirectory: "/tmp/unused",
            resolve: () =>
              Effect.succeed({
                executablePath: hostAgyBinary!,
                harnessPath: null,
                source: "override",
                version: null,
                managedVersionDirectory: null,
              }),
            acquire: () =>
              Effect.succeed({
                executablePath: hostAgyBinary!,
                harnessPath: null,
                source: "override",
                version: null,
                managedVersionDirectory: null,
              }),
            start: Effect.die("unused"),
            cancel: () => Effect.die("unused"),
            state: Effect.die("unused"),
            changes: Stream.empty,
            remove: () => Effect.void,
          }),
        ),
      ),
    { timeout: 60_000 },
  );
});
