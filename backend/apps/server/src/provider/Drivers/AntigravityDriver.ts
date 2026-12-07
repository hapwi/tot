import { withAgentDeviceEnvironment } from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  AntigravitySettings,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderSetupError,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import {
  NodeRuntimeUnavailableError,
  nodeRuntimeUnavailableMessage,
} from "@t3tools/shared/nodeRuntime";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type { AcpError } from "effect-acp/errors";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  isAntigravityTextGenerationAvailable,
  makeAntigravityTextGeneration,
} from "../../textGeneration/AntigravityTextGeneration.ts";
import { makeAntigravityAuth, type AntigravityAuth } from "../AntigravityAuth.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import * as AntigravityUsage from "./AntigravityUsage.ts";
import {
  AntigravityKeyringChecker,
  antigravityAuthConfigIssue,
  antigravityAuthLabel,
  antigravityAuthUsesBrowser,
  buildAntigravityAcpSpawnInput,
  isAntigravitySignInRequiredError,
  prepareAntigravityProfile,
  resolveAntigravityInstanceDirectories,
  type AntigravityAuthConfig,
} from "../antigravityAuthSupport.ts";
import {
  antigravitySessionMode,
  makeAntigravityAcpRuntime,
  type AntigravityAcpRuntimeInput,
} from "../acp/AntigravityAcpSupport.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  removeAntigravityRuntimeTempDirs,
  removeAntigravitySessionFiles,
} from "../acp/AntigravitySessionFiles.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makeAntigravityAdapterV2 } from "../../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { ProviderDriverError } from "../Errors.ts";
import { buildAntigravityModelsFromSession, makeAntigravityProvider } from "../AntigravityProvider.ts";
import { readAntigravityCliQuota } from "../antigravityUsageLimits.ts";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "../providerStatusCache.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { discoverAntigravitySkills, resolveAntigravityUserHome } from "./AntigravitySkills.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(DRIVER);
const decodeSettings = Schema.decodeSync(AntigravitySettings);
const isNodeRuntimeUnavailableError = Schema.is(NodeRuntimeUnavailableError);

export type AntigravityDriverEnv =
  | AntigravityInstallation.AntigravityInstallation
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

export const AntigravityDriver: ProviderDriver<
  AntigravitySettings,
  AntigravityDriverEnv,
  AntigravityUsage.AntigravityUsage
> = {
  driverKind: DRIVER,
  metadata: { displayName: "Antigravity", supportsMultipleInstances: true },
  configSchema: AntigravitySettings,
  defaultConfig: () => decodeSettings({}),
  usage: AntigravityUsage.antigravityUsageReader,
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const host = yield* ProviderHost.ProviderHost;
      const driverScope = yield* Effect.scope;
      const platform = yield* HostProcess.Platform;
      const keyringChecker = yield* AntigravityKeyringChecker;
      const selfInvocation = yield* resolveSelfInvocation();
      const installation = yield* AntigravityInstallation.AntigravityInstallation;
      const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const modelCatalog = yield* ModelCatalog.ModelCatalog;
      const currentCatalog = modelCatalog.current(DRIVER);
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const settings = { ...config, enabled } satisfies AntigravitySettings;
      const auth: AntigravityAuthConfig = {
        authMethod: settings.authMethod,
        apiKey: settings.apiKey,
        gcpProject: settings.gcpProject,
        gcpLocation: settings.gcpLocation,
      };
      const authConfigIssue = antigravityAuthConfigIssue(auth);
      const processEnvironment = yield* mergeProviderInstanceEnvironment(
        environment,
        yield* HostProcess.Environment,
      );
      const userHome = resolveAntigravityUserHome(
        platform,
        processEnvironment,
        yield* HostProcess.HomeDirectory,
      );
      const directories = yield* resolveAntigravityInstanceDirectories(
        host.paths.stateDir,
        instanceId,
      ).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: "Could not resolve the Antigravity profile directory.",
              cause,
            }),
        ),
      );
      const profileDirectory = directories.profile;
      const acpDirectory = path.join(profileDirectory, "antigravity-acp");
      // The health check does not run a PATH agy, so start from the version and commands last saved.
      const cachedStatus = yield* resolveProviderStatusCachePath({
        cacheDir: host.paths.providerStatusCacheDir,
        instanceId,
      }).pipe(
        Effect.flatMap(readProviderStatusCache),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      const rememberedMetadata =
        cachedStatus?.instanceId === instanceId &&
        cachedStatus.driver === DRIVER &&
        cachedStatus.auth.type === auth.authMethod
          ? { version: cachedStatus.version, slashCommands: cachedStatus.slashCommands }
          : undefined;
      for (const directory of [directories.runtimeTemp, path.join(acpDirectory, "tmp")]) {
        yield* removeAntigravityRuntimeTempDirs(directory).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        );
      }
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        instanceId,
        driverKind: DRIVER,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const classifyModels = (draft: ServerProviderDraft) =>
        currentCatalog.pipe(
          Effect.map((catalog) => stampIdentity(ModelCatalog.applyModelCatalog(draft, catalog))),
        );

      const hasProfileCliToken = fileSystem
        .exists(path.join(acpDirectory, "antigravity-oauth-token"))
        .pipe(Effect.orElseSucceed(() => false));
      const hasLegacyToken = fileSystem
        .exists(path.join(acpDirectory, "acp_token.json"))
        .pipe(Effect.orElseSucceed(() => false));
      const shouldIsolateKeyring = Effect.gen(function* () {
        if (auth.authMethod !== "oauth-personal") return false;
        if (instanceId !== DEFAULT_INSTANCE_ID) return true;
        return yield* hasProfileCliToken;
      });
      const hasStoredCredential = (executable: AntigravityInstallation.AntigravityExecutable) =>
        Effect.gen(function* () {
          if (auth.authMethod !== "oauth-personal" && auth.authMethod !== "oauth-business") {
            return false;
          }
          if ((yield* hasLegacyToken) || (yield* hasProfileCliToken)) return true;
          if (executable.harnessPath !== null) return false;
          if (
            auth.authMethod === "oauth-personal" &&
            (instanceId !== DEFAULT_INSTANCE_ID || processEnvironment.SSH_CONNECTION)
          ) {
            return false;
          }
          return yield* keyringChecker(platform);
        });

      const prepareSpawn = Effect.fn("AntigravityDriver.prepareSpawn")(function* (
        cwd: string,
        baseEnv: NodeJS.ProcessEnv,
        options?: { readonly isolateKeyring?: boolean },
      ): Effect.fn.Return<
        {
          readonly executable: AntigravityInstallation.AntigravityExecutable;
          readonly spawn: AcpSessionRuntime.AcpSpawnInput;
        },
        AcpError | ProviderSetupError,
        Scope.Scope
      > {
        if (authConfigIssue !== null) {
          return yield* new ProviderSetupError({
            instanceId,
            operation: "configure",
            detail: authConfigIssue,
          });
        }
        const executable = yield* installation
          .acquire(settings.binaryPath, processEnvironment)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSetupError({
                  instanceId,
                  operation: "resolve",
                  detail: cause.detail,
                  cause,
                }),
            ),
          );
        const mapProfileError = (cause: AcpError) =>
          isNodeRuntimeUnavailableError(cause.cause)
            ? new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
                cause,
              })
            : cause;
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          baseEnv: processEnvironment,
          auth,
          userHome,
          tempDirectory: directories.runtimeTemp,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError(mapProfileError),
        );
        // Only legacy PyInstaller runtimes unpack into a per-process temp directory.
        const runtimeTempDirectory =
          executable.harnessPath === null
            ? undefined
            : yield* Effect.acquireRelease(
                fileSystem
                  .makeTempDirectory({ directory: profile.tempDirectory, prefix: "run-" })
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new ProviderSetupError({
                          instanceId,
                          operation: "start",
                          detail: "Could not create an Antigravity runtime temp directory.",
                          cause,
                        }),
                    ),
                  ),
                (directory) =>
                  fileSystem
                    .remove(directory, { recursive: true, force: true })
                    .pipe(
                      Effect.catch(() =>
                        Effect.logWarning("Could not remove an Antigravity runtime temp directory."),
                      ),
                    ),
              );
        const isolateKeyring =
          options?.isolateKeyring ??
          (executable.harnessPath === null ? yield* shouldIsolateKeyring : undefined);
        return {
          executable,
          spawn: buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd,
            baseEnv,
            auth,
            ...(runtimeTempDirectory === undefined ? {} : { runtimeTempDirectory }),
            ...(isolateKeyring === undefined ? {} : { isolateKeyring }),
          }),
        };
      });

      const makeRuntime = Effect.fn("AntigravityDriver.makeRuntime")(function* (
        input: Omit<AntigravityAcpRuntimeInput, "spawn" | "childProcessSpawner">,
      ): Effect.fn.Return<
        AcpSessionRuntime.AcpSessionRuntime["Service"],
        AcpError | ProviderSetupError,
        Scope.Scope
      > {
        const { executable, spawn } = yield* prepareSpawn(
          input.cwd,
          withAgentDeviceEnvironment(processEnvironment, input),
        );
        const runtime = yield* makeAntigravityAcpRuntime({
          ...input,
          authMethod: auth.authMethod,
          childProcessSpawner: spawner,
          spawn,
        }).pipe(Effect.provideService(Crypto.Crypto, crypto));
        return {
          ...runtime,
          ...(executable.harnessPath === null
            ? {
                setMode: (modeId: string) =>
                  runtime.getModeState.pipe(
                    Effect.flatMap((modeState) =>
                      runtime.setMode(antigravitySessionMode(modeId, modeState)),
                    ),
                  ),
              }
            : {}),
          start: () =>
            runtime.start().pipe(
              Effect.tapError((cause): Effect.Effect<void> =>
                input.onAuthorizationUrl === undefined && isAntigravitySignInRequiredError(cause)
                  ? provider.onAuthRequired
                  : Effect.void,
              ),
            ),
        };
      });

      const makeDisposableRuntime = Effect.fn("AntigravityDriver.makeDisposableRuntime")(function* (
        input: Pick<AntigravityAcpRuntimeInput, "onAuthorizationUrl">,
      ) {
        const cwd = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3-antigravity-setup-" })
          .pipe(
            Effect.mapError(
              () =>
                new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: "Could not create an Antigravity setup workspace.",
                }),
            ),
          );
        let sessionId: string | undefined;
        yield* Effect.addFinalizer(() =>
          removeAntigravitySessionFiles({
            profileDirectory,
            sessionId,
            cwd,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          ),
        );
        const runtime = yield* makeRuntime({
          cwd,
          mcpServers: [],
          ...(input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {}),
        });
        return {
          ...runtime,
          start: () =>
            runtime.start().pipe(
              Effect.tap((started) =>
                Effect.sync(() => {
                  sessionId = started.sessionId;
                }),
              ),
            ),
        };
      });

      // The agy CLI ignores T3's browser helper during ACP `authenticate`, so explicit Google
      // sign-in runs its remote-friendly `--login` into this profile.
      const codeLogin = Effect.fn("AntigravityDriver.codeLogin")(function* (input: {
        readonly onAuthorizationUrl: (url: string) => Effect.Effect<void, AcpError>;
      }) {
        if (auth.authMethod !== "oauth-personal") return undefined;
        const resolved = yield* installation
          .resolve(settings.binaryPath, processEnvironment)
          .pipe(Effect.option);
        if (Option.isSome(resolved) && resolved.value.harnessPath !== null) return undefined;
        const cwd = yield* fileSystem
          .makeTempDirectoryScoped({ prefix: "t3-antigravity-login-" })
          .pipe(
            Effect.mapError(
              () =>
                new ProviderSetupError({
                  instanceId,
                  operation: "start",
                  detail: "Could not create an Antigravity setup workspace.",
                }),
            ),
          );
        const { executable, spawn } = yield* prepareSpawn(cwd, processEnvironment, {
          isolateKeyring: true,
        });
        if (executable.harnessPath !== null) return undefined;
        const failed = (detail: string, cause?: unknown) =>
          new ProviderSetupError({ instanceId, operation: "start", detail, cause });
        // Without a display it prints the link only, instead of opening a browser on this machine.
        const { DISPLAY: _display, WAYLAND_DISPLAY: _wayland, ...env } = spawn.env ?? {};
        const child = yield* spawner
          .spawn(
            ChildProcess.make(spawn.command, [...spawn.args, "--login"], {
              cwd,
              env,
              extendEnv: false,
              shell: false,
            }),
          )
          .pipe(Effect.mapError((cause) => failed("Could not start Antigravity sign-in.", cause)));
        const code = yield* Deferred.make<string>();
        yield* Stream.fromEffect(Deferred.await(code)).pipe(
          Stream.map((response) => `${response}\n`),
          Stream.encodeText,
          Stream.run(child.stdin),
          Effect.ignore,
          Effect.forkScoped,
        );
        const output = yield* child.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.map((line) => line.trim()),
          Stream.runForEach((line) =>
            line.startsWith("https://accounts.google.com/")
              ? input.onAuthorizationUrl(line)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);
        return {
          submit: (response: string) => Deferred.succeed(code, response).pipe(Effect.asVoid),
          completed: Effect.gen(function* () {
            yield* Fiber.join(output).pipe(
              Effect.mapError((cause) =>
                failed("Antigravity returned an invalid Google sign-in link.", cause),
              ),
            );
            const exitCode = yield* child.exitCode.pipe(
              Effect.mapError((cause) =>
                failed("Antigravity sign-in stopped unexpectedly.", cause),
              ),
            );
            if (Number(exitCode) !== 0) {
              return yield* failed(
                "Antigravity could not finish Google sign-in. Start sign-in again.",
              );
            }
          }),
        };
      });

      const publishCatalog = (
        started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
        runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"],
          "getEvents" | "drainEvents" | "getConfigOptions" | "setModel">,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const startupOptions = yield* runtime.getConfigOptions;
          const setup = startupOptions.length
            ? { ...started.sessionSetupResult, configOptions: startupOptions }
            : started.sessionSetupResult;
          const initialModels = buildAntigravityModelsFromSession(setup);
          let models = initialModels;
          // Antigravity reports thinking choices for the selected model only. As in T3 Code
          // (MIT), sample each model in the disposable session without sending a prompt.
          for (const model of initialModels) {
            if (model.isDefault) continue;
            const switched = yield* runtime.setModel(model.slug).pipe(Effect.option);
            if (Option.isNone(switched)) continue;
            const configOptions = yield* runtime.getConfigOptions;
            const reported = buildAntigravityModelsFromSession({ configOptions })
              .find((entry) => entry.isDefault && entry.slug === model.slug);
            if (reported) {
              models = models.map((entry) => entry.slug === model.slug
                ? { ...entry, capabilities: reported.capabilities }
                : entry);
            }
          }
          yield* provider.onSessionStarted({ ...started, sessionSetupResult: setup }, undefined, models);
          yield* authFlow.onSignedInElsewhere;
          yield* Stream.runForEach(runtime.getEvents(), (event) => {
            if (event._tag === "EventStreamBarrier") {
              return Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid);
            }
            return event._tag === "AvailableCommandsUpdated"
              ? provider.onAvailableCommands(event.availableCommands)
              : Effect.void;
          }).pipe(Effect.forkScoped);
          yield* runtime.drainEvents;
        }).pipe(Effect.scoped);

      const authFlow: AntigravityAuth = yield* makeAntigravityAuth({
        instanceId,
        makeRuntime: makeDisposableRuntime,
        onAuthenticated: publishCatalog,
        // Older installations copied the instance tokens to a separate profile.
        onSignedOut: Effect.forEach(
          ["antigravity-oauth-token", "acp_token.json"],
          (name) => fileSystem.remove(path.join(directories.retiredProfile, "antigravity-acp", name),
            { force: true }).pipe(Effect.ignore),
          { discard: true },
        ).pipe(Effect.andThen(Effect.suspend(() => provider.onSignedOut))),
        usesBrowser: antigravityAuthUsesBrowser(auth.authMethod),
        codeLogin,
      });

      let autoDiscoveryAttempted =
        cachedStatus?.instanceId === instanceId &&
        cachedStatus.driver === DRIVER &&
        cachedStatus.auth.type === auth.authMethod &&
        cachedStatus.auth.status === "authenticated" &&
        cachedStatus.models.length > 0;
      let pendingAutoDiscovery: AntigravityInstallation.AntigravityExecutable | undefined;
      let triggerAutoDiscovery:
        | ((executable: AntigravityInstallation.AntigravityExecutable) => Effect.Effect<void>)
        | undefined;

      // The probe must not spawn on every health check. When an existing host or profile sign-in
      // is detected while auth is still unchecked, it schedules one background verification pass.
      const probe = Effect.gen(function* () {
        yield* modelCatalog.refreshInBackground;
        if (authConfigIssue !== null) {
          return yield* new ProviderSetupError({
            instanceId,
            operation: "configure",
            detail: authConfigIssue,
          });
        }
        const executable = yield* installation
          .resolve(settings.binaryPath, processEnvironment)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSetupError({
                  instanceId,
                  operation: "resolve",
                  detail: cause.detail,
                  cause,
                }),
            ),
          );
        if (!autoDiscoveryAttempted) {
          if (triggerAutoDiscovery) {
            yield* triggerAutoDiscovery(executable);
          } else {
            pendingAutoDiscovery = executable;
          }
        }
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true, embeddedContext: true },
            sessionCapabilities: { list: {}, resume: {} },
          },
          authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
          agentInfo: {
            name: "antigravity-acp",
            title: "Google Antigravity",
            version: executable.version ?? "unknown",
          },
        };
      });

      const probeUsage = Effect.gen(function* () {
        const unavailable = (reason: "unsupported" | "probeFailed", message: string) =>
          DateTime.now.pipe(
            Effect.map((at) =>
              makeUnavailableUsageLimits({ checkedAt: DateTime.formatIso(at), reason, message }),
            ),
          );
        if (auth.authMethod === "oauth-business") {
          return yield* unavailable(
            "probeFailed",
            "Antigravity CLI does not report limits for Tot's Gemini Enterprise sign-in.",
          );
        }
        if (auth.authMethod !== "oauth-personal") {
          return yield* unavailable("unsupported", "This sign-in has no Antigravity subscription quota.");
        }
        // The usage subcommand cannot select an ACP profile. Never substitute the
        // host keyring's quota for a separate or file-based sign-in.
        if (
          instanceId !== DEFAULT_INSTANCE_ID ||
          processEnvironment.SSH_CONNECTION ||
          /^(?:1|true)$/i.test(processEnvironment.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? "") ||
          /^(?:1|true)$/i.test(processEnvironment.AGY_ADC_AUTH ?? "") ||
          (yield* fileSystem.exists(path.join(acpDirectory, "antigravity-oauth-token"))) ||
          (yield* fileSystem.exists(path.join(acpDirectory, "acp_token.json")))
        ) {
          return yield* unavailable(
            "probeFailed",
            "Antigravity CLI cannot report limits for this separate sign-in.",
          );
        }
        const executable = yield* installation.acquire(settings.binaryPath, processEnvironment);
        if (executable.harnessPath !== null) {
          return yield* unavailable(
            "probeFailed",
            "This Antigravity executable cannot report limits. The agy CLI 1.5.22 or later is required.",
          );
        }
        return yield* readAntigravityCliQuota(executable.executablePath, processEnvironment).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
      }).pipe(
        Effect.scoped,
        Effect.catch(() =>
          DateTime.now.pipe(
            Effect.map((at) =>
              makeUnavailableUsageLimits({
                checkedAt: DateTime.formatIso(at),
                reason: "probeFailed",
                message: "Could not read limits for the configured Antigravity sign-in.",
              }),
            ),
          ),
        ),
      );

      const provider = yield* makeAntigravityProvider(settings, {
        stampIdentity: classifyModels,
        probe,
        probeUsage,
        auth: { type: auth.authMethod, label: antigravityAuthLabel(auth.authMethod) },
        ...(rememberedMetadata ? { rememberedMetadata } : {}),
        supportsTextGeneration: isAntigravityTextGenerationAvailable(profileDirectory).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.orElseSucceed(() => false),
        ),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: "Could not prepare the Antigravity provider status.",
              cause,
            }),
        ),
      );
      const defaultModel = currentCatalog.pipe(Effect.map((catalog) => catalog?.defaultChatModel));
      const orchestrationAdapter = yield* makeAntigravityAdapterV2({
        instanceId,
        profileDirectory,
        selfInvocation,
        makeRuntime,
        withProcess: authFlow.withProcess,
        defaultModel,
        onSessionStarted: provider.onSessionStarted,
        onSessionEvent: (event) => {
          if (event._tag === "ConfigOptionsUpdated") {
            return provider.onConfigOptionsUpdated(event.configOptions);
          }
          return event._tag === "AvailableCommandsUpdated"
            ? provider.onAvailableCommands(event.availableCommands)
            : Effect.void;
        },
        continuationRequests,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: loggers.native,
            provider: DRIVER,
            threadId,
          }),
      });
      const textGeneration = yield* makeAntigravityTextGeneration({
        profileDirectory,
        defaultModel,
        withProcess: authFlow.withProcess,
        makeRuntime: (cwd) =>
          makeRuntime({
            cwd,
            mcpServers: [],
          }),
      });

      const refreshModels = Effect.fn("AntigravityDriver.refreshModels")(
        function* () {
          const processScope = yield* Scope.make();
          yield* Effect.addFinalizer((exit) => Scope.close(processScope, exit));
          yield* authFlow
            .withProcess(
              Scope.close(processScope, Exit.void),
              Effect.gen(function* () {
                const runtime = yield* makeDisposableRuntime({});
                const started = yield* runtime.start();
                yield* publishCatalog(started, runtime);
              }),
            )
            .pipe(Effect.provideService(Scope.Scope, processScope));
        },
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: "90 seconds",
          orElse: () =>
            Effect.fail(
              new ProviderDriverError({
                driver: DRIVER,
                instanceId,
                detail: "Antigravity model refresh timed out. Try again or check Google sign-in.",
              }),
            ),
        }),
        Effect.tapError((cause) =>
          isAntigravitySignInRequiredError(cause) ? provider.onAuthRequired : Effect.void,
        ),
        Effect.mapError((cause) =>
          cause._tag === "ProviderDriverError"
            ? cause
            : new ProviderDriverError({
                driver: DRIVER,
                instanceId,
                detail: isAntigravitySignInRequiredError(cause)
                  ? "Sign in to Antigravity in provider settings before refreshing models."
                  : cause._tag === "ProviderSetupError" &&
                      (cause.operation === "configure" || cause.operation === "start")
                    ? cause.detail
                    : "Could not refresh Antigravity models. The previous model list is unchanged.",
                cause,
              }),
        ),
      );

      triggerAutoDiscovery = (executable) =>
        Effect.gen(function* () {
          if (autoDiscoveryAttempted) return;
          const current = yield* provider.snapshot.getSnapshot;
          if (current.auth.status !== "unknown") {
            autoDiscoveryAttempted = true;
            return;
          }
          if (!(yield* hasStoredCredential(executable))) return;
          autoDiscoveryAttempted = true;
          yield* refreshModels().pipe(Effect.ignore, Effect.forkIn(driverScope));
        });
      if (pendingAutoDiscovery) {
        const executable = pendingAutoDiscovery;
        pendingAutoDiscovery = undefined;
        yield* triggerAutoDiscovery(executable);
      }

      return {
        instanceId,
        driverKind: DRIVER,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot: provider.snapshot,
        snapshotForCwd: (cwd) =>
          !enabled
            ? provider.snapshot.getSnapshot
            : discoverAntigravitySkills({ cwd, userHome }).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                Effect.flatMap((skills) => provider.snapshotForCwd(cwd, skills)),
                Effect.mapError(
                  (cause) =>
                    new ProviderDriverError({
                      driver: DRIVER,
                      instanceId,
                      detail: "Could not read Antigravity workspace skills.",
                      cause,
                    }),
                ),
              ),
        orchestrationAdapter,
        textGeneration,
        auth: authFlow.controller,
        refreshModels,
      } satisfies ProviderInstance;
    }),
};
