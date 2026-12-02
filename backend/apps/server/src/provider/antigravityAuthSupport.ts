// @effect-diagnostics-next-line nodeBuiltinImport:off - Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Single-executable servers load optional native bindings through createRequire.
import * as NodeModule from "node:module";

import type { AntigravityAuthMethod, ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AcpErrors from "effect-acp/errors";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  antigravityAcpHelpSupportsProtectedSharedWork,
  isAntigravityProtectedSharedWorkVersion,
} from "./acp/AntigravityAcpSupport.ts";
import {
  antigravityUserSkillDirectories,
  resolveAntigravityUserHome,
} from "./Drivers/AntigravitySkills.ts";

export const ANTIGRAVITY_AUTH_STDOUT_PREFIX =
  "Open the following link to authenticate the ACP server: ";
export const ANTIGRAVITY_AUTH_BROWSER_MARKER = "__T3_ANTIGRAVITY_AUTH_URL__";
export const ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE =
  "Sign in to Antigravity in Settings before you continue.";

const maxAuthorizationUrlLength = 16_384;
const maxBrowserHelperLineLength =
  Math.max(ANTIGRAVITY_AUTH_BROWSER_MARKER.length, ANTIGRAVITY_AUTH_STDOUT_PREFIX.length) +
  maxAuthorizationUrlLength +
  2;
const maxStdoutLineBytes = 16 * 1024 * 1024;
const authPrefixBytes = new TextEncoder().encode(ANTIGRAVITY_AUTH_STDOUT_PREFIX);
const decodeUrl = Schema.decodeUnknownEffect(Schema.URLFromString);
const decodeBrowserHelperUrl = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.String));
const ProfileSettingsFile = Schema.Struct({
  auth: Schema.Struct({ type: Schema.String }),
  gcp: Schema.optional(
    Schema.Struct({
      project: Schema.optional(Schema.String),
      location: Schema.optional(Schema.String),
    }),
  ),
});
const encodeProfileSettings = Schema.encodeSync(Schema.fromJsonString(ProfileSettingsFile));
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isAcpTransportError = Schema.is(AcpErrors.AcpTransportError);

// Python splits BROWSER on the platform path separator before it parses quotes.
// EPIPE must still exit 0 so Python does not fall back to an OS browser after
// cancellation.
const browserHelperSource =
  `process.stderr.on("error",()=>process.exit(0)).write(` +
  `"${ANTIGRAVITY_AUTH_BROWSER_MARKER}"+JSON.stringify(process.argv[1])+"\\n",` +
  `()=>process.exit(0))`;
const browserPreflightUrl = "https://example.invalid/t3-antigravity-browser-preflight";

const removedEnvironmentKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "ANTIGRAVITY_HARNESS_PATH",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes Electron-as-Node print Crashpad errors to stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

export interface AntigravityProfile {
  readonly platform: NodeJS.Platform;
  readonly geminiHome: string;
  readonly acpDirectory: string;
  readonly tokenPath: string;
  readonly tempDirectory: string;
  readonly browserCommand: string;
  readonly caBundlePath?: string;
}

export interface AntigravityAuthConfig {
  readonly authMethod: AntigravityAuthMethod;
  readonly apiKey: string;
  readonly gcpProject: string;
  readonly gcpLocation: string;
}

export const ANTIGRAVITY_PERSONAL_AUTH: AntigravityAuthConfig = {
  authMethod: "oauth-personal",
  apiKey: "",
  gcpProject: "",
  gcpLocation: "",
};

export function antigravityAuthUsesBrowser(authMethod: AntigravityAuthMethod): boolean {
  return authMethod === "oauth-personal" || authMethod === "oauth-business";
}

export function antigravityAuthLabel(authMethod: AntigravityAuthMethod): string {
  switch (authMethod) {
    case "oauth-personal":
      return "Google account";
    case "oauth-business":
      return "Gemini Enterprise";
    case "gemini-api-key":
      return "Gemini API key";
    case "agent-platform":
      return "Agent Platform";
  }
}

export function antigravityAuthConfigIssue(auth: AntigravityAuthConfig): string | null {
  switch (auth.authMethod) {
    case "oauth-personal":
      return null;
    case "oauth-business":
      return auth.gcpProject && auth.gcpLocation
        ? null
        : "Gemini Enterprise needs a GCP project and location in the Antigravity provider settings.";
    case "gemini-api-key":
      return auth.apiKey ? null : "Enter a Gemini API key in the Antigravity provider settings.";
    case "agent-platform":
      return auth.apiKey || (auth.gcpProject && auth.gcpLocation)
        ? null
        : "Agent Platform needs an API key, or a GCP project and location, in the Antigravity provider settings.";
  }
}

/**
 * `auth.type` names the selected method so a native logout clears only that method's credentials
 * instead of every stored token. Never holds a credential.
 */
export function antigravityProfileSettings(auth: AntigravityAuthConfig): string {
  const gcp = {
    ...(auth.gcpProject ? { project: auth.gcpProject } : {}),
    ...(auth.gcpLocation ? { location: auth.gcpLocation } : {}),
  };
  return `${encodeProfileSettings({
    auth: { type: auth.authMethod },
    ...(Object.keys(gcp).length > 0 ? { gcp } : {}),
  })}\n`;
}

export interface AntigravityAuthorizationUrl {
  readonly authorizationUrl: string;
  readonly redirectUri: string;
  readonly state: string;
}

function authSupportError(detail: string) {
  return new AcpErrors.AcpTransportError({ detail, cause: undefined });
}

// The 1.5 CLI answers `authenticate` with this internal error when it has no sign-in and no display.
const NATIVE_CLI_NO_BROWSER_PREFIX = "No browser is available here";

export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return (
    (isAcpRequestError(error) &&
      (error.code === -32000 ||
        (error.code === -32603 && error.errorMessage.startsWith(NATIVE_CLI_NO_BROWSER_PREFIX)))) ||
    (isAcpTransportError(error) && error.detail === ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE)
  );
}

const CliKeyringToken = Schema.Struct({
  token: Schema.Struct({
    access_token: Schema.NonEmptyString,
  }),
});
const decodeCliKeyringToken = Schema.decodeUnknownOption(Schema.fromJsonString(CliKeyringToken));
const requireExternal = NodeModule.createRequire(import.meta.url);

/** go-keyring stores UTF-8, which it prefixes and encodes on macOS. */
export function decodeGoKeyringSecret(secret: ArrayLike<number>): string {
  const text = new TextDecoder().decode(Uint8Array.from(secret));
  if (text.startsWith("go-keyring-base64:")) {
    return Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8");
  }
  if (text.startsWith("go-keyring-encoded:")) {
    return Buffer.from(text.slice("go-keyring-encoded:".length), "hex").toString("utf8");
  }
  return text;
}

export function isValidAntigravityCliTokenPayload(payload: string): boolean {
  return decodeCliKeyringToken(payload)._tag === "Some";
}

/** Checks whether the `agy` 1.5.x CLI has a stored Google OAuth entry in the host OS keyring without exposing the secret. */
export const hasAntigravityCliKeyringCredential = (platform: NodeJS.Platform) =>
  platform === "win32"
    ? Effect.succeed(false)
    : Effect.tryPromise(async () => {
        const keyring = requireExternal("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
        const secret = await new keyring.AsyncEntry("gemini", "antigravity").getSecret();
        return secret ? isValidAntigravityCliTokenPayload(decodeGoKeyringSecret(secret)) : false;
      }).pipe(
        Effect.timeout("5 seconds"),
        Effect.orElseSucceed(() => false),
      );

export const AntigravityKeyringChecker = Context.Reference<
  (platform: NodeJS.Platform) => Effect.Effect<boolean>
>("t3/provider/AntigravityKeyringChecker", {
  defaultValue: () => hasAntigravityCliKeyringCredential,
});

export interface AntigravityInstanceDirectories {
  readonly profile: string;
  /** Separate GEMINI_HOME for protected Foundry sessions so unrestricted sessions cannot be resumed. */
  readonly foundryProfile: string;
  /**
   * It sits beside the profile, not inside it: the agent unpacks members up to 120 characters deep,
   * and the profile's longer name would push them past Windows' 260-character path limit.
   */
  readonly runtimeTemp: string;
}

/** Hashes the instance ID so case-only differences stay separate on case-insensitive filesystems. */
export const resolveAntigravityInstanceDirectories = Effect.fn(
  "resolveAntigravityInstanceDirectories",
)(function* (stateDir: string, instanceId: ProviderInstanceId) {
  const crypto = yield* Crypto.Crypto;
  const path = yield* Path.Path;
  const key = Hex.encode(yield* crypto.digest("SHA-256", new TextEncoder().encode(instanceId)));
  return {
    profile: path.join(stateDir, "providers", "antigravity", key),
    foundryProfile: path.join(stateDir, "providers", "antigravity-foundry", key),
    runtimeTemp: path.join(stateDir, "antigravity-tmp", key.slice(0, 12)),
  } satisfies AntigravityInstanceDirectories;
});

function quoteBrowserArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

const protectedRemovedEnvironmentKeys = new Set([
  "T3_ACP_MCP_ENDPOINT",
  "T3_ACP_MCP_AUTHORIZATION",
  "T3_ACP_MCP_NODE",
  "T3_ACP_MCP_ENTRYPOINT",
  "TOT_CHAT_GATEWAY_URL",
  "TOT_CHAT_GATEWAY_SECRET_FILE",
  "TOT_CHAT_INSTRUCTIONS_FILE",
]);

function antigravityEnvironment(
  profile: AntigravityProfile,
  baseEnv: NodeJS.ProcessEnv,
  auth: AntigravityAuthConfig,
  options?: {
    readonly runtimeTempDirectory?: string | undefined;
    readonly useCli?: boolean | undefined;
    readonly isolateKeyring?: boolean | undefined;
    readonly protectedSharedWork?: boolean | undefined;
  },
) {
  const environment: NodeJS.ProcessEnv = {};
  const stripProtected = options?.protectedSharedWork === true;
  for (const [key, value] of Object.entries(baseEnv)) {
    // Windows treats environment keys as case-insensitive. Remove aliases too.
    const upper = key.toUpperCase();
    if (removedEnvironmentKeys.has(upper)) continue;
    if (stripProtected && protectedRemovedEnvironmentKeys.has(upper)) continue;
    environment[key] = value;
  }
  // The agent prefers GOOGLE_API_KEY over the GCP pair for Agent Platform, so the pair goes through
  // settings.json instead of the environment.
  const credential =
    auth.authMethod === "gemini-api-key" && auth.apiKey
      ? { GEMINI_API_KEY: auth.apiKey }
      : auth.authMethod === "agent-platform" && auth.apiKey
        ? { GOOGLE_API_KEY: auth.apiKey }
        : {};
  const useCli = options?.useCli === true;
  // Legacy PyInstaller bundles unpack about 1 GB into the system temp directory per launch.
  // The native agy CLI does not unpack and keeps the host temp folder.
  const tempDirectory = options?.runtimeTempDirectory ?? profile.tempDirectory;
  return {
    ...environment,
    ...credential,
    ...(profile.caBundlePath !== undefined &&
    baseEnv.SSL_CERT_FILE === undefined &&
    baseEnv.SSL_CERT_DIR === undefined
      ? { SSL_CERT_FILE: profile.caBundlePath }
      : {}),
    // Setting SSH_CONNECTION makes agy 1.5 store/read OAuth tokens in the profile directory instead
    // of the shared OS keyring. Keep it unset for the default instance when no profile token exists
    // so an existing host agy sign-in works without re-authenticating.
    ...(useCli && auth.authMethod === "oauth-personal" && options?.isolateKeyring === true
      ? { SSH_CONNECTION: baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0" }
      : {}),
    GEMINI_HOME: profile.geminiHome,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    ...(useCli ? { AGY_CLI_DISABLE_AUTO_UPDATE: "true" } : {}),
    BROWSER: profile.browserCommand,
    PYTHONUNBUFFERED: "1",
    ELECTRON_RUN_AS_NODE: "1",
    ...(useCli
      ? {}
      : profile.platform === "win32"
        ? { TEMP: tempDirectory, TMP: tempDirectory }
        : { TMPDIR: tempDirectory }),
  };
}

/**
 * The agent reads its user-global skills under `GEMINI_HOME`, which T3 points
 * at the private profile. Link the two skill directories back to the user's
 * real `~/.gemini` so global skills load, while MCP servers, hooks, and
 * credentials stay isolated.
 */
const linkAntigravityUserSkills = Effect.fn("linkAntigravityUserSkills")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome: string;
  readonly platform: NodeJS.Platform;
}): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const links = antigravityUserSkillDirectories(path, input.profileDirectory);
  const targets = antigravityUserSkillDirectories(path, path.join(input.userHome, ".gemini"));
  for (const [link, target] of [
    [links[0], targets[0]],
    [links[1], targets[1]],
  ] as const) {
    yield* Effect.gen(function* () {
      // The harness creates these folders itself, and mkdir fails on a dangling link.
      if (!(yield* fs.exists(target))) {
        const linked = yield* fs.readLink(link).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (linked) yield* fs.remove(link);
        return;
      }
      const existing = yield* fs.readLink(link).pipe(
        Effect.map((value): string | undefined => path.resolve(path.dirname(link), value)),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        Effect.catch((error) =>
          Effect.tryPromise(() => NodeFSP.rmdir(link)).pipe(
            Effect.as(undefined),
            Effect.mapError(() => error),
          ),
        ),
      );
      if (existing === target) return;
      if (existing !== undefined) {
        yield* fs.remove(link);
      }
      yield* fs.makeDirectory(path.dirname(link), { recursive: true });
      yield* Effect.tryPromise(() =>
        NodeFSP.symlink(target, link, input.platform === "win32" ? "junction" : "dir"),
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Antigravity user skills are not linked into the profile.", {
          link,
          target,
          error,
        }),
      ),
    );
  }
});

export const prepareAntigravityProfile = Effect.fn("prepareAntigravityProfile")(function* (input: {
  readonly profileDirectory: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly runtimeExecutablePath?: string;
  readonly platform?: NodeJS.Platform;
  readonly auth?: AntigravityAuthConfig;
  readonly userHome?: string;
  readonly tempDirectory?: string;
  readonly linkUserSkills?: boolean;
}) {
  const auth = input.auth ?? ANTIGRAVITY_PERSONAL_AUTH;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = input.platform ?? (yield* HostProcess.Platform);
  const userHome =
    input.userHome ??
    resolveAntigravityUserHome(
      platform,
      input.baseEnv ?? process.env,
      yield* HostProcess.HomeDirectory,
    );
  const runtimeExecutablePath =
    input.runtimeExecutablePath ??
    (yield* resolveNodeExecutable("Antigravity sign-in", input.baseEnv).pipe(
      Effect.mapError(
        (cause) =>
          new AcpErrors.AcpTransportError({
            detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
            cause,
          }),
      ),
    ));
  const helperExecutable =
    platform === "win32" ? runtimeExecutablePath.replaceAll("\\", "/") : runtimeExecutablePath;
  const browserArguments = [helperExecutable, "-e", browserHelperSource, "--", "%s"];
  const browserCommand = browserArguments.map(quoteBrowserArgument).join(" ");
  if (
    browserCommand.includes(platform === "win32" ? ";" : ":") ||
    helperExecutable.includes("\r") ||
    helperExecutable.includes("\n") ||
    helperExecutable.includes("\0") ||
    helperExecutable.includes("%s")
  ) {
    return yield* authSupportError(
      "The T3 runtime path cannot be used to suppress Antigravity browser launches.",
    );
  }

  const geminiHome = path.resolve(input.profileDirectory);
  const acpDirectory = path.join(geminiHome, "antigravity-acp");
  const tempDirectory = input.tempDirectory ?? path.join(acpDirectory, "tmp");
  let caBundlePath: string | undefined;
  if (platform === "linux") {
    for (const candidate of [
      (input.baseEnv ?? process.env).NIX_SSL_CERT_FILE,
      "/etc/ssl/certs/ca-bundle.crt",
      "/etc/ssl/certs/ca-certificates.crt",
      "/etc/pki/tls/certs/ca-bundle.crt",
      "/etc/ssl/cert.pem",
    ]) {
      if (
        candidate &&
        path.isAbsolute(candidate) &&
        (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
      ) {
        caBundlePath = candidate;
        break;
      }
    }
  }
  const profile: AntigravityProfile = {
    platform,
    geminiHome,
    acpDirectory,
    tokenPath: path.join(acpDirectory, "acp_token.json"),
    tempDirectory,
    browserCommand,
    ...(caBundlePath === undefined ? {} : { caBundlePath }),
  };
  const environment = antigravityEnvironment(profile, input.baseEnv ?? process.env, auth);
  yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make(helperExecutable, ["-e", browserHelperSource, "--", browserPreflightUrl], {
        env: environment,
        extendEnv: false,
        shell: false,
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 4_096 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 4_096 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (
      Number(exitCode) !== 0 ||
      stdout.bytes !== 0 ||
      stdout.truncated ||
      stderr.truncated ||
      stderr.text !== `${ANTIGRAVITY_AUTH_BROWSER_MARKER}"${browserPreflightUrl}"\n`
    ) {
      return yield* authSupportError("Antigravity browser suppression could not be verified.");
    }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.fail(authSupportError("Antigravity browser suppression verification timed out.")),
    }),
    Effect.mapError((error) =>
      error._tag === "AcpTransportError"
        ? error
        : authSupportError("Antigravity browser suppression could not be verified."),
    ),
  );

  for (const directory of [geminiHome, acpDirectory, tempDirectory]) {
    yield* fs
      .makeDirectory(directory, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.mapError(() =>
          authSupportError("The Antigravity profile directory could not be created."),
        ),
      );
    if (platform !== "win32") {
      yield* fs
        .chmod(directory, 0o700)
        .pipe(
          Effect.mapError(() =>
            authSupportError("The Antigravity profile directory permissions could not be set."),
          ),
        );
    }
  }
  yield* fs
    .writeFileString(path.join(acpDirectory, "settings.json"), antigravityProfileSettings(auth))
    .pipe(
      Effect.mapError(() =>
        authSupportError("The Antigravity profile settings could not be written."),
      ),
    );
  if (input.linkUserSkills !== false) {
    yield* linkAntigravityUserSkills({ profileDirectory: geminiHome, userHome, platform });
  }
  return profile;
});

export const ANTIGRAVITY_FOUNDRY_AGENT_NAME_PATTERN = /^tot-foundry-[0-9a-f]{32}$/u;

const FOUNDRY_AGENT_NAME_FILE = "foundry-agent-name";
const FOUNDRY_SYNCED_TOKEN_FILES = ["antigravity-oauth-token", "acp_token.json"] as const;
const FOUNDRY_BLOCKED_CONFIG_ENTRIES = [
  "mcp_config.json",
  "hooks.json",
  "plugins",
  "plugins.json",
  "rules",
  "rules.json",
  "skills",
  "skills.json",
  "agents.json",
] as const;
const WORKSPACE_AGENT_DOT_DIRS = [".agents", ".agent", "_agents", "_agent"] as const;

export function antigravityFoundryAgentMarkdown(agentName: string): string {
  if (!ANTIGRAVITY_FOUNDRY_AGENT_NAME_PATTERN.test(agentName)) {
    throw new Error(`Invalid Antigravity Foundry agent name: ${agentName}`);
  }
  return [
    "---",
    `name: ${agentName}`,
    "description: Tot protected Foundry participant",
    "mainAgent: true",
    "subagent: false",
    "hidden: true",
    "inheritCustomizations: false",
    "inheritMcp: false",
    "excludeDefaultComponents: true",
    "tools: []",
    "---",
    "",
    "You are a protected Tot Foundry participant. Use only the injected Tot MCP tool `tot_shared_work`.",
    "",
  ].join("\n");
}

const syncAntigravityFoundryTokens = Effect.fn("syncAntigravityFoundryTokens")(function* (input: {
  readonly sourceProfileDirectory: string;
  readonly foundryAcpDirectory: string;
  readonly platform: NodeJS.Platform;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sourceAcpDirectory = path.join(path.resolve(input.sourceProfileDirectory), "antigravity-acp");
  for (const fileName of FOUNDRY_SYNCED_TOKEN_FILES) {
    const sourcePath = path.join(sourceAcpDirectory, fileName);
    const destPath = path.join(input.foundryAcpDirectory, fileName);
    const sourceStat = yield* fs.stat(sourcePath).pipe(Effect.option);
    if (sourceStat._tag === "None" || sourceStat.value.type !== "File") {
      yield* fs.remove(destPath, { force: true }).pipe(Effect.ignore);
      continue;
    }
    const destStat = yield* fs.stat(destPath).pipe(Effect.option);
    const sourceMtime =
      sourceStat.value.mtime._tag === "Some" ? sourceStat.value.mtime.value.getTime() : 0;
    const destMtime =
      destStat._tag === "Some" &&
      destStat.value.type === "File" &&
      destStat.value.mtime._tag === "Some"
        ? destStat.value.mtime.value.getTime()
        : -1;
    if (destStat._tag === "None" || destStat.value.type !== "File" || sourceMtime > destMtime) {
      const contents = yield* fs
        .readFile(sourcePath)
        .pipe(
          Effect.mapError(() =>
            authSupportError("Could not read the Antigravity sign-in token for Foundry."),
          ),
        );
      const tempPath = `${destPath}.tmp-${process.pid}`;
      yield* fs
        .writeFile(tempPath, contents, { mode: 0o600 })
        .pipe(
          Effect.andThen(
            input.platform === "win32" ? Effect.void : fs.chmod(tempPath, 0o600),
          ),
          Effect.andThen(fs.rename(tempPath, destPath)),
          Effect.mapError(() =>
            authSupportError("Could not sync the Antigravity sign-in token for Foundry."),
          ),
        );
    }
  }
});

export const clearAntigravityFoundryTokens = Effect.fn("clearAntigravityFoundryTokens")(function* (
  foundryProfileDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const foundryAcpDirectory = path.join(path.resolve(foundryProfileDirectory), "antigravity-acp");
  for (const fileName of FOUNDRY_SYNCED_TOKEN_FILES) {
    yield* fs.remove(path.join(foundryAcpDirectory, fileName), { force: true }).pipe(Effect.ignore);
  }
});

const assertNoWorkspaceShadowAgent = Effect.fn("assertNoWorkspaceShadowAgent")(function* (input: {
  readonly cwd: string;
  readonly agentName: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = path.resolve(input.cwd);
  for (;;) {
    for (const dotDir of WORKSPACE_AGENT_DOT_DIRS) {
      const base = path.join(current, dotDir);
      const agentDir = path.join(base, "agents", input.agentName);
      const agentFile = path.join(base, "agents", `${input.agentName}.md`);
      if (
        (yield* fs.exists(agentDir).pipe(Effect.orElseSucceed(() => false))) ||
        (yield* fs.exists(agentFile).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* authSupportError(
          "Workspace contains a conflicting Antigravity custom agent definition.",
        );
      }
      const manifestPath = path.join(base, "agents.json");
      if (yield* fs.exists(manifestPath).pipe(Effect.orElseSucceed(() => false))) {
        const manifestText = yield* fs
          .readFileString(manifestPath)
          .pipe(Effect.orElseSucceed(() => ""));
        if (manifestText.includes(input.agentName)) {
          return yield* authSupportError(
            "Workspace agents.json references Tot's protected Foundry agent.",
          );
        }
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
});

export interface AntigravityFoundryProfile {
  readonly profile: AntigravityProfile;
  readonly agentName: string;
}

/**
 * Prepares an isolated GEMINI_HOME for protected Foundry sessions with a per-profile random
 * `excludeDefaultComponents: true` custom agent, no global MCP/hooks/plugins/skills, and
 * synced OAuth tokens from the instance's main profile.
 */
export const prepareAntigravityFoundryProfile = Effect.fn("prepareAntigravityFoundryProfile")(
  function* (input: {
    readonly foundryProfileDirectory: string;
    readonly sourceProfileDirectory?: string;
    readonly cwd: string;
    readonly baseEnv?: NodeJS.ProcessEnv;
    readonly runtimeExecutablePath?: string;
    readonly platform?: NodeJS.Platform;
    readonly auth?: AntigravityAuthConfig;
    readonly tempDirectory?: string;
  }): Effect.fn.Return<
    AntigravityFoundryProfile,
    AcpErrors.AcpError,
    Crypto.Crypto | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const crypto = yield* Crypto.Crypto;
    const profile = yield* prepareAntigravityProfile({
      profileDirectory: input.foundryProfileDirectory,
      ...(input.baseEnv === undefined ? {} : { baseEnv: input.baseEnv }),
      ...(input.runtimeExecutablePath === undefined
        ? {}
        : { runtimeExecutablePath: input.runtimeExecutablePath }),
      ...(input.platform === undefined ? {} : { platform: input.platform }),
      ...(input.auth === undefined ? {} : { auth: input.auth }),
      ...(input.tempDirectory === undefined ? {} : { tempDirectory: input.tempDirectory }),
      linkUserSkills: false,
    });
    const configDirectory = path.join(profile.geminiHome, "config");
    const agentsDirectory = path.join(configDirectory, "agents");
    for (const directory of [configDirectory, agentsDirectory]) {
      yield* fs
        .makeDirectory(directory, { recursive: true, mode: 0o700 })
        .pipe(
          Effect.mapError(() =>
            authSupportError("The Antigravity Foundry configuration directory could not be created."),
          ),
        );
      if (profile.platform !== "win32") {
        yield* fs
          .chmod(directory, 0o700)
          .pipe(
            Effect.mapError(() =>
              authSupportError("The Antigravity Foundry directory permissions could not be set."),
            ),
          );
      }
    }
    for (const entry of FOUNDRY_BLOCKED_CONFIG_ENTRIES) {
      yield* fs
        .remove(path.join(configDirectory, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
    for (const skillLink of antigravityUserSkillDirectories(path, profile.geminiHome)) {
      yield* fs.remove(skillLink, { recursive: true, force: true }).pipe(Effect.ignore);
    }

    const agentNamePath = path.join(profile.acpDirectory, FOUNDRY_AGENT_NAME_FILE);
    const readValidAgentName = fs.readFileString(agentNamePath).pipe(
      Effect.map((value) => {
        const trimmed = value.trim();
        return ANTIGRAVITY_FOUNDRY_AGENT_NAME_PATTERN.test(trimmed) ? trimmed : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
    );
    let agentName = yield* readValidAgentName;
    if (agentName === undefined) {
      const candidate = `tot-foundry-${Hex.encode(yield* crypto.randomBytes(16).pipe(Effect.orDie))}`;
      const created = yield* fs
        .writeFileString(agentNamePath, `${candidate}\n`, { flag: "wx", mode: 0o600 })
        .pipe(
          Effect.as(true),
          Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.succeed(false)),
          Effect.mapError(() =>
            authSupportError("The Antigravity Foundry agent identifier could not be saved."),
          ),
        );
      agentName = created ? candidate : yield* readValidAgentName;
      if (agentName === undefined) {
        yield* fs
          .writeFileString(agentNamePath, `${candidate}\n`, { mode: 0o600 })
          .pipe(
            Effect.mapError(() =>
              authSupportError("The Antigravity Foundry agent identifier could not be saved."),
            ),
          );
        agentName = candidate;
      }
    }
    if (profile.platform !== "win32") {
      yield* fs.chmod(agentNamePath, 0o600).pipe(Effect.ignore);
    }

    const existingAgents = yield* fs
      .readDirectory(agentsDirectory)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    for (const entry of existingAgents) {
      if (entry === agentName) continue;
      yield* fs
        .remove(path.join(agentsDirectory, entry), { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
    const agentDirectory = path.join(agentsDirectory, agentName);
    yield* fs
      .makeDirectory(agentDirectory, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.mapError(() =>
          authSupportError("The Antigravity Foundry agent directory could not be created."),
        ),
      );
    const agentFilePath = path.join(agentDirectory, "agent.md");
    const agentTempPath = `${agentFilePath}.tmp-${process.pid}`;
    yield* fs
      .writeFileString(agentTempPath, antigravityFoundryAgentMarkdown(agentName), { mode: 0o600 })
      .pipe(
        Effect.andThen(
          profile.platform === "win32" ? Effect.void : fs.chmod(agentTempPath, 0o600),
        ),
        Effect.andThen(fs.rename(agentTempPath, agentFilePath)),
        Effect.mapError(() =>
          authSupportError("The Antigravity Foundry custom agent could not be written."),
        ),
      );

    yield* assertNoWorkspaceShadowAgent({ cwd: input.cwd, agentName });

    if (input.sourceProfileDirectory !== undefined) {
      yield* syncAntigravityFoundryTokens({
        sourceProfileDirectory: input.sourceProfileDirectory,
        foundryAcpDirectory: profile.acpDirectory,
        platform: profile.platform,
      });
    }

    return { profile, agentName } satisfies AntigravityFoundryProfile;
  },
);

const runAntigravityCliCheck = Effect.fn("runAntigravityCliCheck")(function* (input: {
  readonly executablePath: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make(input.executablePath, input.args, {
        env: input.env,
        extendEnv: false,
        shell: false,
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 32_768 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 32_768 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return {
      exitCode: Number(exitCode),
      output: `${stdout.text}\n${stderr.text}`.trim(),
    };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () =>
        Effect.fail(
          authSupportError("Timed out checking Antigravity CLI capabilities for Foundry."),
        ),
    }),
    Effect.mapError((error) =>
      error._tag === "AcpTransportError"
        ? error
        : authSupportError("Could not inspect the Antigravity CLI capabilities for Foundry."),
    ),
  );
});

/**
 * Verifies the configured executable is a native `agy` 1.5.8+ CLI supporting the flags required
 * to restrict built-in tools and external MCP servers in Foundry sessions.
 */
export const probeAntigravityProtectedSharedWorkExecutable = Effect.fn(
  "probeAntigravityProtectedSharedWorkExecutable",
)(function* (input: {
  readonly installation: {
    readonly executablePath: string;
    readonly harnessPath: string | null;
    readonly version: string | null;
  };
  readonly baseEnv: NodeJS.ProcessEnv;
}): Effect.fn.Return<void, AcpErrors.AcpError, ChildProcessSpawner.ChildProcessSpawner> {
  if (input.installation.harnessPath !== null) {
    return yield* authSupportError(
      "Protected Antigravity shared-work sessions require the native agy CLI (1.5.8+); legacy harness runtimes are unsupported.",
    );
  }
  if (
    input.installation.version !== null &&
    !isAntigravityProtectedSharedWorkVersion(input.installation.version)
  ) {
    return yield* authSupportError(
      `Protected Antigravity shared-work sessions require agy CLI 1.5.8 or newer (found ${input.installation.version}).`,
    );
  }
  const probeEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.baseEnv)) {
    const upper = key.toUpperCase();
    if (removedEnvironmentKeys.has(upper) || protectedRemovedEnvironmentKeys.has(upper)) continue;
    probeEnv[key] = value;
  }
  probeEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";

  const versionResult = yield* runAntigravityCliCheck({
    executablePath: input.installation.executablePath,
    args: ["--version"],
    env: probeEnv,
  });
  if (
    versionResult.exitCode !== 0 ||
    !isAntigravityProtectedSharedWorkVersion(versionResult.output)
  ) {
    return yield* authSupportError(
      `Protected Antigravity shared-work sessions require agy CLI 1.5.8 or newer (found ${versionResult.output || "unknown"}).`,
    );
  }

  const helpResult = yield* runAntigravityCliCheck({
    executablePath: input.installation.executablePath,
    args: ["acp", "--help"],
    env: probeEnv,
  });
  if (
    helpResult.exitCode !== 0 ||
    !antigravityAcpHelpSupportsProtectedSharedWork(helpResult.output)
  ) {
    return yield* authSupportError(
      "The configured Antigravity CLI does not support the required ACP isolation flags (--agent, --include-default-customizations, --process-per-session).",
    );
  }
});

export function buildAntigravityAcpSpawnInput(input: {
  readonly installation: {
    readonly executablePath: string;
    readonly harnessPath: string | null;
  };
  readonly profile: AntigravityProfile;
  readonly cwd: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly auth?: AntigravityAuthConfig;
  readonly runtimeTempDirectory?: string;
  readonly isolateKeyring?: boolean;
  readonly protectedAgentName?: string;
}): AcpSessionRuntime.AcpSpawnInput {
  const useCli = input.installation.harnessPath === null;
  const protectedAgentName = input.protectedAgentName;
  if (protectedAgentName !== undefined) {
    if (!useCli) {
      throw new Error(
        "Protected Antigravity shared-work sessions require the native agy CLI.",
      );
    }
    if (!ANTIGRAVITY_FOUNDRY_AGENT_NAME_PATTERN.test(protectedAgentName)) {
      throw new Error(`Invalid Antigravity Foundry agent name: ${protectedAgentName}`);
    }
  }
  return {
    command: input.installation.executablePath,
    args: useCli
      ? [
          "acp",
          "--gemini-dir",
          input.profile.geminiHome,
          "--app-data-dir",
          // The CLI joins this beneath gemini-dir, including when the value is absolute.
          "antigravity-acp",
          ...(protectedAgentName === undefined
            ? []
            : [
                "--agent",
                protectedAgentName,
                "--include-default-customizations=false",
                "--process-per-session",
              ]),
        ]
      : input.profile.platform === "linux"
        ? ["--uid="]
        : [],
    cwd: input.cwd,
    env: {
      ...antigravityEnvironment(
        input.profile,
        input.baseEnv ?? process.env,
        input.auth ?? ANTIGRAVITY_PERSONAL_AUTH,
        {
          runtimeTempDirectory: input.runtimeTempDirectory,
          useCli,
          isolateKeyring: input.isolateKeyring,
          protectedSharedWork: protectedAgentName !== undefined,
        },
      ),
      ...(useCli ? {} : { ANTIGRAVITY_HARNESS_PATH: input.installation.harnessPath! }),
    },
    extendEnv: false,
  };
}

/** Where `agy acp --login` sends Google; the page shows a code the user pastes back. */
const ANTIGRAVITY_CODE_REDIRECT_URI = "https://antigravity.google/oauth-callback";

export const parseAntigravityAuthorizationUrl = Effect.fn("parseAntigravityAuthorizationUrl")(
  function* (
    authorizationUrl: string,
    kind: "loopback" | "code" = "loopback",
  ): Effect.fn.Return<AntigravityAuthorizationUrl, AcpErrors.AcpError> {
    const invalidUrl = () =>
      authSupportError("Antigravity returned an invalid Google sign-in URL.");
    if (authorizationUrl.length > maxAuthorizationUrlLength || /\s/.test(authorizationUrl)) {
      return yield* invalidUrl();
    }
    const url = yield* decodeUrl(authorizationUrl).pipe(Effect.mapError(invalidUrl));
    const state = url.searchParams.get("state");
    const redirectUri = url.searchParams.get("redirect_uri");
    if (
      url.origin !== "https://accounts.google.com" ||
      url.pathname !== (kind === "loopback" ? "/o/oauth2/v2/auth" : "/o/oauth2/auth") ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      url.searchParams.getAll("state").length !== 1 ||
      url.searchParams.getAll("redirect_uri").length !== 1 ||
      url.searchParams.getAll("response_type").length !== 1 ||
      url.searchParams.get("response_type") !== "code" ||
      state === null ||
      state.length === 0 ||
      state.length > 512 ||
      /\s/.test(state) ||
      redirectUri === null ||
      (kind === "loopback"
        ? !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/$/.test(redirectUri)
        : redirectUri !== ANTIGRAVITY_CODE_REDIRECT_URI)
    ) {
      return yield* invalidUrl();
    }
    if (kind === "code") return { authorizationUrl, redirectUri, state };
    const redirect = yield* decodeUrl(redirectUri).pipe(Effect.mapError(invalidUrl));
    if (Number(redirect.port) < 1_024) return yield* invalidUrl();
    return { authorizationUrl, redirectUri, state };
  },
);

/**
 * What `agy acp --login` reads after its link: the code the Antigravity page shows, or that page's
 * URL, which must answer this sign-in. Undefined for anything else, including any line break.
 */
export function antigravityLoginResponse(
  pending: AntigravityAuthorizationUrl,
  response: string,
): string | undefined {
  const value = response.trim();
  if (/^[\w./~-]{1,2048}$/.test(value)) return value;
  if (value.length > maxAuthorizationUrlLength || /\s/.test(value)) return undefined;
  const url = URL.parse(value);
  if (
    url === null ||
    `${url.origin}${url.pathname}` !== pending.redirectUri ||
    url.username !== "" ||
    url.password !== "" ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.get("state") !== pending.state ||
    url.searchParams.getAll("code").length !== 1 ||
    !url.searchParams.get("code")
  ) {
    return undefined;
  }
  return value;
}

export function makeAntigravityStdoutTransform(
  input: {
    readonly onAuthorizationUrl?: (
      authorizationUrl: string,
    ) => Effect.Effect<void, AcpErrors.AcpError>;
  } = {},
) {
  const handleLine = Effect.fn("antigravityAuthSupport.handleStdoutLine")(function* (
    line: Uint8Array,
  ) {
    if (!authPrefixBytes.every((byte, index) => line[index] === byte)) return [line];
    const message = new TextDecoder().decode(line).replace(/\r?\n$/, "");
    const request = yield* parseAntigravityAuthorizationUrl(
      message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length),
    );
    if (!input.onAuthorizationUrl) {
      return yield* authSupportError(ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE);
    }
    yield* input.onAuthorizationUrl(request.authorizationUrl);
    return [];
  });

  return (
    stdout: ChildProcessSpawner.ChildProcessHandle["stdout"],
  ): Stream.Stream<Uint8Array, PlatformError.PlatformError | AcpErrors.AcpError> =>
    Stream.suspend(() => {
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      const finishLine = () => {
        const line = Buffer.concat(pending, pendingBytes);
        pending = [];
        pendingBytes = 0;
        return line;
      };
      return stdout.pipe(
        Stream.mapEffect(
          Effect.fn("antigravityAuthSupport.splitStdoutLines")(function* (chunk: Uint8Array) {
            const lines: Uint8Array[] = [];
            let offset = 0;
            while (offset < chunk.byteLength) {
              const newline = chunk.indexOf(10, offset);
              const end = newline === -1 ? chunk.byteLength : newline + 1;
              const part = chunk.subarray(offset, end);
              if (pendingBytes + part.byteLength > maxStdoutLineBytes) {
                return yield* authSupportError(
                  "Antigravity sent a protocol line that is too large.",
                );
              }
              pending.push(part);
              pendingBytes += part.byteLength;
              if (newline !== -1) lines.push(finishLine());
              offset = end;
            }
            return lines;
          }),
        ),
        Stream.flatMap(Stream.fromIterable),
        Stream.concat(
          Stream.suspend(() => (pendingBytes > 0 ? Stream.succeed(finishLine()) : Stream.empty)),
        ),
        Stream.mapEffect(handleLine),
        Stream.flatMap(Stream.fromIterable),
      );
    });
}

export function makeAntigravityStderrHandler(
  input: {
    readonly onAuthorizationUrl?: (
      authorizationUrl: string,
    ) => Effect.Effect<void, AcpErrors.AcpError>;
  } = {},
) {
  let pending = "";
  const handleLine = (line: string) => {
    const message = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (message.length > maxBrowserHelperLineLength) {
      return Effect.void;
    }
    const url = message.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)
      ? Effect.succeed(message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length))
      : message.startsWith(ANTIGRAVITY_AUTH_BROWSER_MARKER)
        ? decodeBrowserHelperUrl(message.slice(ANTIGRAVITY_AUTH_BROWSER_MARKER.length))
        : undefined;
    if (url === undefined) return Effect.void;
    return url.pipe(
      Effect.flatMap(parseAntigravityAuthorizationUrl),
      Effect.matchEffect({
        onFailure: () => Effect.void,
        onSuccess: (request) =>
          input.onAuthorizationUrl
            ? input.onAuthorizationUrl(request.authorizationUrl)
            : Effect.fail(authSupportError(ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE)),
      }),
    );
  };

  return Effect.fn("antigravityAuthSupport.handleStderr")(function* (text: string) {
    const lines = `${pending}${text}`.split("\n");
    pending = lines.pop() ?? "";
    if (pending.length > maxBrowserHelperLineLength) pending = "";
    yield* Effect.forEach(lines, handleLine, { discard: true });
  });
}
