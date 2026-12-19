import { localSkills } from "./local-skills.ts";
import {
  marketplacePresentation,
  packagePresentation,
  pluginPresentation,
  cachedPluginPresentation,
} from "./provider-plugin-metadata.ts";
import {
  codexCatalog,
  codexPluginDetail,
  codexInstalledApps,
  type CodexInstalledApp,
  type CodexCatalog,
} from "./codex-app-server.ts";
import { pluginSetup, SESSION_PLUGIN_NOTICE } from "./plugin-setup.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import type { T3ChatClient } from "./chat/t3-client.ts";
import { automaticLauncher } from "./provider/executable-policy.ts";
import type {
  ExtensionAction,
  ExtensionCapability,
  ExtensionKind,
  ExtensionRequest,
  ExtensionResult,
  ExtensionScope,
  PluginManagerView,
  ProviderExtension,
  PluginDetail,
  PluginSessionRefresh,
} from "./shared/provider-plugins.ts";

const exec = promisify(execFile);
type Config = Awaited<ReturnType<T3ChatClient["config"]>>;
type NativeProvider = Config["providers"][number];
export type NativeCommand = { binary: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };
export type CommandRunner = (command: NativeCommand) => Promise<string>;
export type PluginHost = {
  config: () => Promise<Config>;
  busy: () => boolean;
  run?: CommandRunner;
  codexApps?: (launch: NativeCommand) => Promise<CodexInstalledApp[]>;
  home?: string;
  env?: NodeJS.ProcessEnv;
  refreshSession?: (instanceId: string) => Promise<PluginSessionRefresh>;
};
type Profile = {
  provider: NativeProvider;
  binary: string;
  cwd: string;
  home: string;
  env: NodeJS.ProcessEnv;
  launchBlocked: boolean;
};
const SELECTOR = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}@[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const NPM =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)?$/;
const ACTIONS: ExtensionAction[] = ["install", "remove", "enable", "disable", "update"];
const kinds: ExtensionKind[] = ["plugin", "mcp", "skill"];
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
function parse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    fail(
      502,
      "The native provider returned an unsupported listing. Refresh or manage it with its CLI.",
    );
  }
}
const expand = (value: string, home: string) =>
  value === "~" ? home : value.startsWith("~/") ? join(home, value.slice(2)) : value;
function scope(value: unknown): ExtensionScope {
  return ["user", "project", "local", "managed", "session"].includes(str(value))
    ? (value as ExtensionScope)
    : "unknown";
}
const DOCS: Record<string, string> = {
  codex: "https://learn.chatgpt.com/docs/cli/reference",
  claudeAgent: "https://code.claude.com/docs/en/plugins/cli-reference",
  cursor: "https://cursor.com/docs/cli/mcp",
  grok: "https://docs.x.ai/build/features/skills-plugins-marketplaces",
  opencode: "https://opencode.ai/docs/plugins/",
  antigravity: "https://www.antigravity.google/docs/plugins?tab=cli",
  pi: "https://pi.dev/docs/latest/packages",
  muse: "https://meta-models.github.io/muse-code-sdk/next/guides/plugins/reference/cli/",
  acpRegistry: "https://agentclientprotocol.com/protocol/session-setup",
};
const BINARIES: Record<string, string> = {
  codex: "codex",
  claudeAgent: "claude",
  grok: "grok",
  pi: "pi",
  muse: "muse",
  antigravity: "agy",
  cursor: "cursor-agent",
  opencode: "opencode",
};
const PLUGIN_ACTIONS: Record<string, ExtensionAction[]> = {
  codex: ["install", "remove"],
  claudeAgent: ACTIONS,
  muse: ACTIONS,
  grok: ["remove", "enable", "disable", "update"],
  antigravity: ["install", "enable", "disable", "remove"],
  pi: ["install", "remove"],
  opencode: ["install", "remove"],
};
const NOTICE =
  "Changes apply to this host's provider profile and can affect other apps using it. Complete configuration, sign-in and tool approvals in the provider. Use Refresh conversation tools to request a supported native refresh in the existing conversation. Tot does not restart sessions. MCP registration and a queued refresh do not confirm authenticated access.";

/** Native output is deliberately kept off HTTP responses and logs, including errors and MCP headers. */
export const runNative: CommandRunner = async ({ binary, args, cwd, env }) => {
  try {
    const result = await exec(binary, args, {
      cwd,
      env,
      timeout: 90_000,
      maxBuffer: 16 * 1024 * 1024,
      killSignal: "SIGTERM",
    });
    return result.stdout;
  } catch (error) {
    const cause = obj(error);
    const code = cause.killed
      ? "timeout"
      : cause.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        ? "output exceeded the 16 MB limit"
        : typeof cause.code === "number"
          ? `exit ${cause.code}`
          : ["ENOENT", "EACCES"].includes(str(cause.code))
            ? str(cause.code)
            : "launch failure";
    fail(
      502,
      `Native provider ${code}. Its change may be incomplete. Refresh the list before retrying. Use the provider CLI on the host for diagnostics or interactive approval. Native output is withheld because it may contain credentials.`,
    );
  }
};

/** A single owner for native profile access. No regular T3 worker settings or credential store is read. */
const LISTING_FRESH_MS = 60_000;
export class ProviderPlugins {
  host: PluginHost;
  locks = new Set<string>();
  constructor(host: PluginHost) {
    this.host = host;
  }
  async profile(instanceId: string): Promise<Profile> {
    const config = await this.host.config();
    const provider = config.providers.find((p) => p.instanceId === instanceId);
    if (!provider) fail(404, "This provider instance is not configured on the Tot host.");
    return this.resolveProfile(config, provider);
  }
  async contextHome(instanceId: string): Promise<string | undefined> {
    const config = await this.host.config();
    const provider = config.providers.find((p) => p.instanceId === instanceId);
    if (provider?.driver !== "codex") return;
    // Managed Codex reports its shared rollout directory, including when the
    // process runs with an isolated login. No private environment values are needed.
    if (provider.runtimePaths) {
      const home = provider.runtimePaths.homePath;
      return isAbsolute(home) ? home : undefined;
    }
    const profile = this.resolveProfile(config, provider);
    return profile.launchBlocked ? undefined : profile.home;
  }
  private resolveProfile(config: Config, provider: NativeProvider): Profile {
    const instance = config.settings?.providerInstances?.[provider.instanceId];
    const settings = obj(instance?.config);
    const baseHome = this.host.home ?? homedir();
    const env = { ...(this.host.env ?? process.env) };
    for (const variable of instance?.environment ?? []) {
      if (variable.valueRedacted || variable.value == null)
        fail(
          409,
          "This provider has private environment overrides. Its native management must run in the provider backend, which does not yet expose that API. Use the native CLI with the same profile.",
        );
      env[variable.name] = ["CODEX_HOME", "CLAUDE_CONFIG_DIR"].includes(variable.name)
        ? expand(variable.value, baseHome)
        : variable.value;
    }
    const explicit = str(settings.homePath);
    if (env.HOME && !isAbsolute(env.HOME))
      fail(409, "The native HOME override must be absolute. Manage this profile natively.");
    const cliHome = env.HOME || baseHome;
    const configuredPaths = [explicit, str(settings.shadowHomePath)];
    const binaryPath = str(settings.binaryPath);
    const envHome =
      provider.driver === "codex"
        ? env.CODEX_HOME
        : provider.driver === "claudeAgent"
          ? env.CLAUDE_CONFIG_DIR
          : provider.driver === "pi"
            ? env.PI_CODING_AGENT_DIR
            : provider.driver === "opencode"
              ? env.OPENCODE_CONFIG_DIR
              : undefined;
    if (
      configuredPaths.some((value) => value && !isAbsolute(expand(value, baseHome))) ||
      (envHome && !isAbsolute(envHome)) ||
      (binaryPath.includes("/") && !isAbsolute(expand(binaryPath, baseHome)))
    )
      fail(
        409,
        "Relative provider paths depend on the backend working directory. Use native management or an absolute configured path.",
      );
    let home = explicit ? resolve(expand(explicit, baseHome)) : baseHome;
    switch (provider.driver) {
      case "codex":
        home = explicit ? home : resolve(env.CODEX_HOME || join(cliHome, ".codex"));
        env.CODEX_HOME = home;
        break;
      case "claudeAgent":
        home = explicit ? home : resolve(env.CLAUDE_CONFIG_DIR || join(cliHome, ".claude"));
        env.CLAUDE_CONFIG_DIR = home;
        break;
      case "pi":
        home = resolve(env.PI_CODING_AGENT_DIR || join(cliHome, ".pi/agent"));
        break;
      case "opencode":
        home = resolve(
          env.OPENCODE_CONFIG_DIR ||
            join(env.XDG_CONFIG_HOME || join(cliHome, ".config"), "opencode"),
        );
        break;
      case "cursor":
        home = resolve(join(env.HOME || baseHome, ".cursor"));
        break;
      case "muse":
        home = resolve(
          join(env.XDG_DATA_HOME || join(env.HOME || baseHome, ".local/share"), "muse"),
        );
        break;
      case "antigravity":
        home = resolve(join(env.HOME || baseHome, ".gemini/antigravity-cli"));
        break;
      case "grok":
        home = resolve(join(env.HOME || baseHome, ".grok"));
        break;
    }
    env.DISABLE_AUTOUPDATER = "1";
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
    env.MUSE_NO_AUTO_UPDATE = "1";
    env.PI_OFFLINE = "1";
    return {
      provider,
      env,
      home,
      cwd: baseHome,
      binary: expand(
        str(settings.binaryPath) ||
          automaticLauncher(BINARIES[provider.driver] || provider.driver, baseHome, env.PATH),
        baseHome,
      ),
      launchBlocked: Boolean(
        str(settings.launchArgs).trim() ||
        str(settings.shadowHomePath).trim() ||
        str(settings.serverUrl) ||
        (provider.driver === "opencode" &&
          (env.OPENCODE_CONFIG_CONTENT ||
            (env.OPENCODE_CONFIG && !isAbsolute(env.OPENCODE_CONFIG)))),
      ),
    };
  }
  command(p: Profile, args: string[]) {
    return (this.host.run ?? runNative)({ binary: p.binary, args, cwd: p.cwd, env: p.env });
  }
  profileKey(p: Profile) {
    return createHash("sha256")
      .update(
        JSON.stringify([
          p.provider.instanceId,
          p.provider.driver,
          p.provider.version,
          p.binary,
          p.home,
          p.env,
        ]),
      )
      .digest("hex");
  }
  nativeId(p: Profile, id: string) {
    return ["muse", "antigravity"].includes(p.provider.driver) ? id.split("@")[0]! : id;
  }
  profilePath(p: Profile) {
    return p.provider.driver === "opencode" && p.env.OPENCODE_CONFIG
      ? p.env.OPENCODE_CONFIG
      : p.home;
  }
  async help(p: Profile, args: string[], flags: string[]) {
    const output = await this.command(p, [...args, "--help"]);
    // Native CLI help uses substring matching, not membership in an array.
    // react-doctor-disable-next-line react-doctor/js-set-map-lookups
    if (flags.some((flag) => !output.includes(flag)))
      fail(
        409,
        "This provider version does not expose the required native command flags. Use its CLI or choose a compatible version in Providers.",
      );
  }
  /**
   * A read-only listing: probe its flags and run it at the same time instead of one CLI start after
   * the other. A failed probe still decides the error, so an old provider reports the missing flag
   * rather than the listing's own failure. Mutations keep probing first.
   */
  async readChecked(p: Profile, helpArgs: string[], flags: string[], args: string[]) {
    const [checked, output] = await Promise.allSettled([
      this.help(p, helpArgs, flags),
      this.command(p, args),
    ]);
    if (checked.status === "rejected") throw checked.reason;
    if (output.status === "rejected") throw output.reason;
    return output.value;
  }
  capabilities(p: Profile): ExtensionCapability[] {
    const driver = p.provider.driver;
    const actions = PLUGIN_ACTIONS[driver] ?? [];
    const details: Record<string, string> = {
      codex:
        "Native marketplace packages. Install and remove with the Codex CLI; enable/disable remains in native config. Browse may contact configured marketplaces.",
      claudeAgent:
        "Native marketplace packages. User-scope install, enable, disable, update and remove. Native dependencies and policy checks still apply. Removal preserves saved data.",
      grok: "Browse native marketplaces and inspect inherited plugins. Manage Grok-owned installs; inherited entries stay read-only. New installations require Grok’s native trust step, which Tot does not bypass.",
      muse: "Native marketplace packages. Hooks and MCP capabilities require separate native review even after installation. Built-ins cannot be changed here.",
      antigravity:
        "Installed plugin list and official marketplace installs through agy. No machine-readable discovery API was verified; enter an official plugin ID.",
      pi: "Pi npm package declarations. Only npm sources can be installed here. Existing local/git declarations are read-only. Packages can execute extension code.",
      opencode:
        "npm package configuration. Adding a reference queues native installation at the next OpenCode start. It does not prove a package downloaded or loaded. JSONC configs require manual editing.",
      cursor:
        "Manage plugin packages in Cursor's Customize page. This CLI exposes marketplace commands but no verified plugin install/list API.",
      acpRegistry:
        "ACP Registry agents have provider-specific formats. ACP session MCP injection is not a persistent plugin installation API. Manage extensions in the selected agent.",
    };
    return [
      {
        kind: "plugin",
        support: actions.length ? "manage" : driver === "grok" ? "read-only" : "manual",
        actions,
        detail: details[driver] ?? "No verified native plugin adapter for this provider.",
        docs: DOCS[driver] ?? DOCS.acpRegistry!,
      },
      {
        kind: "mcp",
        support: ["codex", "pi", "cursor", "opencode"].includes(driver) ? "manage" : "manual",
        actions: ["codex", "pi", "cursor", "opencode"].includes(driver)
          ? ["install", "remove"]
          : [],
        detail:
          "Register an HTTPS MCP endpoint without credentials. Registration never signs in or checks connectivity. Other transports, credentials and OAuth remain in the provider's own controls.",
        docs:
          driver === "pi"
            ? "https://pi.dev/docs/latest/mcp"
            : driver === "opencode"
              ? "https://opencode.ai/docs/mcp-servers/"
              : driver === "claudeAgent"
                ? "https://code.claude.com/docs/en/mcp"
                : (DOCS[driver] ?? DOCS.acpRegistry!),
      },
      {
        kind: "skill",
        support: "read-only",
        actions: [],
        detail:
          "Personal skills and skills from this provider. Skills are instructions and resources, not service connections. Install standalone skills with the provider's own documented workflow.",
        docs: DOCS[driver] ?? DOCS.acpRegistry!,
      },
    ];
  }
  private codexCatalogs = new Map<string, CodexCatalog>();
  // A plugin's page changes rarely; reopening it should not wait on Codex again.
  private details = new Map<string, Promise<PluginDetail>>();
  async detail(instanceId: string, id: string, fresh = false) {
    const p = await this.profile(instanceId);
    const key = `${this.profileKey(p)}\u0000${id}`;
    if (fresh) {
      this.details.delete(key);
      this.codexCatalogs.delete(this.profileKey(p));
    }
    let pending = this.details.get(key);
    if (!pending) {
      pending = this.readDetail(p, id);
      pending.then(
        (value) => {
          if (value.warning && this.details.get(key) === pending) this.details.delete(key);
        },
        () => {
          if (this.details.get(key) === pending) this.details.delete(key);
        },
      );
      this.details.set(key, pending);
    }
    return pending;
  }
  /** One plugin's full page: description, starter prompts, the apps and skills it brings, links. */
  private async readDetail(p: Profile, id: string): Promise<PluginDetail> {
    if (p.provider.driver !== "codex") {
      const view = await this.view(p, false, false);
      const entry = view.entries.find((entry) => entry.kind === "plugin" && entry.id === id);
      if (!entry) fail(404, "That plugin is not in the provider's list. Refresh and try again.");
      return {
        id,
        name: entry.name ?? id,
        description: entry.description ?? null,
        longDescription: null,
        developer: entry.developer ?? null,
        category: entry.category ?? null,
        capabilities: [],
        prompts: [],
        icon: entry.icon ?? null,
        brandColor: null,
        website: null,
        privacy: null,
        terms: null,
        version: entry.version,
        installed: entry.state !== "available",
        apps: [],
        skills: [],
        mcpServers: [],
        warning: null,
        setup: {
          state: "unverified",
          detail:
            "Installation and service access are separate. Complete required configuration, sign-in and tool approvals in this provider's native interface on the Tot host, using the profile shown under About apps.",
          links: [
            { label: "Provider setup guide", url: DOCS[p.provider.driver] ?? DOCS.acpRegistry! },
          ],
          instructions:
            p.provider.driver === "claudeAgent"
              ? [
                  "Open Claude Code with this provider's profile. Use /mcp for service authentication and /reload-plugins after configuration changes. Native approvals still apply.",
                ]
              : [
                  "Open the provider's plugin settings with this profile. Complete its required fields and permissions there. Keep credentials in the provider, never in chat.",
                ],
          sessionNotice: SESSION_PLUGIN_NOTICE,
        },
      };
    }
    const catalog = this.codexCatalogs.get(this.profileKey(p)) ?? (await codexCatalog(p));
    this.codexCatalogs.set(this.profileKey(p), catalog);
    const plugin = catalog.plugins.find((entry) => entry.id === id);
    if (!plugin) fail(404, "That plugin is not in Codex's catalog.");
    const ui = plugin!.interface ?? {};
    const detail = await codexPluginDetail(p, plugin!).catch(() => null);
    return {
      id,
      name: ui.displayName ?? plugin!.name,
      description: ui.shortDescription ?? null,
      longDescription: ui.longDescription ?? detail?.description ?? null,
      developer: ui.developerName ?? null,
      category: ui.category ?? null,
      capabilities: ui.capabilities ?? [],
      prompts: (ui.defaultPrompt ?? []).slice(0, 3),
      icon: ui.logoUrl ?? ui.composerIconUrl ?? null,
      brandColor: ui.brandColor ?? null,
      website: ui.websiteUrl ?? null,
      privacy: ui.privacyPolicyUrl ?? null,
      terms: ui.termsOfServiceUrl ?? null,
      version: plugin!.version ?? null,
      installed: plugin!.installed,
      apps:
        detail?.apps.map((app) => ({ name: app.name, description: app.description ?? null })) ?? [],
      skills:
        detail?.skills.map((skill) => ({
          name: skill.name,
          description: skill.shortDescription ?? skill.description ?? null,
        })) ?? [],
      mcpServers: detail?.mcpServers ?? [],
      setup: pluginSetup({
        id,
        installed: plugin!.installed,
        authPolicy: plugin!.authPolicy,
        apps: detail?.apps ?? [],
        unavailable: !detail,
      }),
      warning: detail
        ? null
        : "The provider's setup details did not load. Retry to check configuration and sign-in requirements.",
    };
  }
  // The last listing per provider and mode. Settings open on it at once and refresh quietly.
  private listings = new Map<
    string,
    { at: number; view?: PluginManagerView; pending?: Promise<PluginManagerView> }
  >();
  async list(instanceId: string, discover = false, force = false): Promise<PluginManagerView> {
    const key = `${instanceId}:${discover ? "discover" : "installed"}`;
    const cached = this.listings.get(key);
    const refresh = () => {
      const pending = this.profile(instanceId)
        .then((p) => this.view(p, discover))
        .then((view) => {
          this.listings.set(key, { at: Date.now(), view });
          return view;
        })
        .catch((error) => {
          // A failed refresh keeps the last good listing; the next request tries again.
          if (cached?.view) this.listings.set(key, { at: 0, view: cached.view });
          else this.listings.delete(key);
          throw error;
        });
      this.listings.set(key, { at: cached?.at ?? 0, view: cached?.view, pending });
      return pending;
    };
    if (force) return cached?.pending ?? refresh();
    if (cached?.view) {
      if (Date.now() - cached.at > LISTING_FRESH_MS && !cached.pending)
        void refresh().catch(() => {});
      return cached.view;
    }
    return cached?.pending ?? refresh();
  }
  async view(p: Profile, discover = false, presentation = true): Promise<PluginManagerView> {
    const entries: ProviderExtension[] = [];
    const accountApps: CodexInstalledApp[] = [];
    const capabilities = this.capabilities(p);
    let notice = NOTICE;
    const warnings: string[] = [];
    if (
      !p.provider.installed ||
      !p.provider.enabled ||
      p.launchBlocked ||
      ["broken", "unsupported"].includes(p.provider.compatibilityAdvisory?.status ?? "")
    ) {
      capabilities.forEach((c) => {
        if (c.support === "manage") {
          c.support = "manual";
          c.actions = [];
        }
      });
      notice = `${!p.provider.installed || !p.provider.enabled ? "Install and enable this provider first." : p.launchBlocked ? "Custom launch arguments, auth-overlay homes or remote/inline config cannot be reproduced safely here. Use native management." : "This version is outside Tot's supported runtime contract. Use native management."} ${NOTICE}`;
    } else {
      const driver = p.provider.driver;
      if (driver === "codex" && !discover) {
        try {
          const apps = await (this.host.codexApps ?? codexInstalledApps)({ ...p, args: [] });
          accountApps.push(...apps);
          entries.push(
            ...apps.map((app) => ({
              id: app.id,
              name: app.name ?? app.runtimeName ?? app.id,
              description:
                app.description ??
                (app.callable
                  ? "App tools provided by Codex"
                  : "Codex is not exposing this app’s tools"),
              ...(app.icon ? { icon: app.icon } : {}),
              kind: "app" as const,
              scope: "user" as const,
              state: app.enabled ? ("configured" as const) : ("disabled" as const),
              runtimeCallable: app.callable,
              version: null,
              actions: [],
            })),
          );
        } catch {
          warnings.push(
            "Connected Codex apps could not be read. Refresh to retry. Existing account connections are unchanged.",
          );
          notice = `Connected Codex apps could not be read. Refresh to retry. Existing account connections are unchanged. ${NOTICE}`;
        }
      }
      if (["codex", "claudeAgent", "grok", "muse", "antigravity"].includes(driver)) {
        try {
          try {
            entries.push(...(await this.plugins(p, discover, presentation)));
          } catch (error) {
            if (!discover) throw error;
            // Catalog failure must not hide installed packages or disable their supported controls.
            entries.push(...(await this.plugins(p, false, presentation)));
            notice = `Marketplace discovery is unavailable. Installed extensions are still listed. ${NOTICE}`;
          }
        } catch (error) {
          warnings.push(
            "Installed plugins could not be read. Refresh to retry; the displayed list may be incomplete.",
          );
          capabilities[0] = {
            ...capabilities[0]!,
            support: "manual",
            actions: [],
            detail: error instanceof Error ? error.message : "Native listing failed. Use the CLI.",
          };
        }
      }
      for (const entry of entries.filter((entry) => entry.kind === "plugin" && entry.name)) {
        const app = accountApps.find(
          (app) =>
            (app.name ?? app.runtimeName)?.trim().toLowerCase() ===
            entry.name!.trim().toLowerCase(),
        );
        if (app?.icon) entry.icon = app.icon;
      }
      if (driver === "pi") {
        const data = await this.readConfig(join(p.home, "settings.json"));
        for (const item of array(data.value.packages)) {
          const id = typeof item === "string" ? item : str(obj(item).source);
          if (id)
            entries.push({
              id,
              kind: "plugin",
              scope: "user",
              state: "configured",
              version: null,
              actions: id.startsWith("npm:") && NPM.test(id.slice(4)) ? ["remove"] : [],
            });
        }
      }
      if (driver === "opencode") {
        const data = await this.readConfig(await this.configFile(p));
        for (const id of array(data.value.plugin))
          if (typeof id === "string")
            entries.push({
              id,
              kind: "plugin",
              scope: "user",
              state: "configured",
              version: null,
              actions: NPM.test(id) ? ["remove"] : [],
            });
      }
      if (["pi", "cursor", "opencode"].includes(driver)) {
        const data = await this.readConfig(
          driver === "opencode" ? await this.configFile(p) : join(p.home, "mcp.json"),
        );
        const key = driver === "opencode" ? "mcp" : "mcpServers";
        for (const [id, value] of Object.entries(obj(data.value[key])))
          entries.push({
            id,
            kind: "mcp",
            scope: "user",
            state: obj(value).enabled === false ? "disabled" : "configured",
            version: null,
            actions: NAME.test(id) ? ["remove"] : [],
          });
      }
      if (driver === "codex") {
        try {
          const output = parse(
            await this.readChecked(p, ["mcp", "list"], ["--json"], ["mcp", "list", "--json"]),
          );
          if (!Array.isArray(output)) fail(502, "Unsupported Codex MCP listing.");
          for (const row of output) {
            const id = str(obj(row).name);
            if (NAME.test(id))
              entries.push({
                id,
                kind: "mcp",
                scope: "user",
                state: obj(row).enabled === false ? "disabled" : "configured",
                version: null,
                actions: ["remove"],
              });
          }
        } catch (error) {
          warnings.push(
            "Configured MCP servers could not be read. Refresh to retry; the displayed list may be incomplete.",
          );
          capabilities[1] = {
            ...capabilities[1]!,
            support: "manual",
            actions: [],
            detail: error instanceof Error ? error.message : "MCP listing failed.",
          };
        }
      }
    }
    for (const skill of p.provider.skills ?? []) {
      const row = obj(skill);
      const id = str(row.name);
      if (id)
        entries.push({
          id: id.slice(0, 200),
          kind: "skill",
          scope: scope(row.scope),
          state: row.enabled === false ? "disabled" : "installed",
          version: null,
          actions: [],
        });
    }
    const shown = new Set(entries.filter(e => e.kind === "skill").map(e => e.id.toLowerCase()));
    for (const skill of await localSkills({ provider: p.provider, profile: p.home, home: this.host.home })) {
      const id = skill.id.slice(skill.id.indexOf(":") + 1);
      if (shown.has(id)) continue;
      shown.add(id);
      entries.push({ id, kind: "skill", scope: "user", state: "installed",
        description: skill.description, version: null, actions: [] });
    }
    return {
      instanceId: p.provider.instanceId,
      driver: p.provider.driver,
      version: p.provider.version,
      profile: this.profilePath(p),
      profileKey: this.profileKey(p),
      scope: "user",
      capabilities,
      entries,
      notice,
      ...(warnings.length ? { warnings } : {}),
      discovery: ["codex", "claudeAgent", "grok", "muse"].includes(p.provider.driver),
    };
  }
  async grokPlugins(p: Profile, discover: boolean): Promise<ProviderExtension[]> {
    const flags = ["--json", ...(discover ? ["--available"] : [])];
    const raw = parse(
      await this.readChecked(p, ["plugin", "list"], flags, ["plugin", "list", ...flags]),
    );
    if (!Array.isArray(raw))
      fail(502, "Unsupported Grok plugin listing. Use its native extensions controls.");
    let inspected: unknown[] = [];
    try {
      inspected = array(
        obj(parse(await this.readChecked(p, ["inspect"], ["--json"], ["inspect", "--json"])))
          .plugins,
      );
    } catch {
      /* Installed registry entries remain visible when enablement cannot be inspected. */
    }
    const result: ProviderExtension[] = [];
    for (const value of raw) {
      const row = obj(value),
        name = str(row.name);
      if (!NAME.test(name)) continue;
      if (row.status === "available") {
        const marketplace = str(row.marketplace).slice(0, 100);
        if (!marketplace) continue;
        result.push({
          id: `${name}@${marketplace}`,
          kind: "plugin",
          scope: "user",
          state: "available",
          version: str(row.version) || null,
          actions: [],
          ...pluginPresentation(row),
        });
      } else if (row.status === "installed" && str(row.repo_key) && isAbsolute(str(row.path))) {
        const detail = inspected
          .map(obj)
          .find(
            (item) =>
              item.name === name &&
              item.scope === "user" &&
              typeof item.enabled === "boolean" &&
              (str(item.path) === str(row.path) || str(item.path).startsWith(`${str(row.path)}/`)),
          );
        const enabled = detail?.enabled;
        result.push({
          id: name,
          kind: "plugin",
          scope: "user",
          state: enabled === false ? "disabled" : "installed",
          version: str(row.version) || null,
          actions: [
            "remove",
            "update",
            ...(enabled === true
              ? ["disable" as const]
              : enabled === false
                ? ["enable" as const]
                : []),
          ],
          ...pluginPresentation(row),
          // Presentation merges into the ordered native package list and stays bounded to one filesystem read.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          ...(await packagePresentation(str(row.path))),
        });
      }
    }
    for (const value of inspected) {
      const row = obj(value),
        name = str(row.name);
      if (
        !NAME.test(name) ||
        result.some((entry) => entry.id === name && entry.state !== "available")
      )
        continue;
      result.push({
        id: name,
        kind: "plugin",
        scope: scope(row.scope),
        state: row.enabled === false ? "disabled" : "installed",
        version: null,
        actions: [],
        ...pluginPresentation(row),
      });
    }
    return result;
  }
  async plugins(p: Profile, discover: boolean, presentation = true): Promise<ProviderExtension[]> {
    const driver = p.provider.driver;
    if (driver === "grok") return this.grokPlugins(p, discover);
    const root = driver === "muse" ? "plugins" : "plugin";
    await this.help(
      p,
      [root, "list"],
      ["--json", ...(discover && driver !== "antigravity" ? ["--available"] : [])],
    );
    const args = [
      root,
      "list",
      "--json",
      ...(discover && driver !== "antigravity" ? ["--available"] : []),
    ];
    const raw = parse(await this.command(p, args));
    const data = obj(raw);
    const installedRaw =
      driver === "muse" && discover ? parse(await this.command(p, [root, "list", "--json"])) : raw;
    const installed = Array.isArray(installedRaw)
      ? installedRaw
      : array(obj(installedRaw).installed ?? obj(installedRaw).plugins);
    if (
      !Array.isArray(raw) &&
      !Array.isArray(data.installed) &&
      !Array.isArray(data.plugins) &&
      !(driver === "muse" && Array.isArray(data.available))
    )
      fail(502, "The native plugin listing format is not supported. Use the CLI for this version.");
    const result: ProviderExtension[] = [];
    for (const item of installed) {
      const wrapper = obj(item);
      const row = driver === "muse" ? obj(wrapper.record) : wrapper;
      const id = str(row.pluginId ?? row.id ?? row.name);
      if (!id || id.length > 201)
        fail(
          502,
          "The native plugin listing contains an unsupported identifier. Manage this version natively.",
        );
      const nativeScope =
        driver === "codex" || driver === "muse" || driver === "antigravity"
          ? "user"
          : scope(row.scope);
      const packageOwned =
        driver !== "claudeAgent" || !["skills-dir", "synced", "inline"].includes(id.split("@")[1]!);
      const builtInMuse =
        driver === "muse" &&
        (["muse-core", "loop"].includes(id) || wrapper.active_scope === "built-in");
      const owned = nativeScope === "user" && packageOwned && !builtInMuse;
      const enabled = typeof row.enabled === "boolean" ? row.enabled : undefined;
      const error = array(row.errors).length > 0 || wrapper.valid === false;
      const validId =
        driver === "codex" || driver === "claudeAgent" ? SELECTOR.test(id) : NAME.test(id);
      const availableActions =
        owned && validId && !["built-in", "builtin", "managed"].includes(str(row.source))
          ? (PLUGIN_ACTIONS[driver] ?? []).filter(
              (a) =>
                a !== "install" &&
                (a !== "enable" || enabled === false) &&
                (a !== "disable" || enabled === true),
            )
          : [];
      result.push({
        id,
        kind: "plugin",
        scope: nativeScope,
        state: error ? "error" : enabled === false ? "disabled" : "installed",
        version: str(row.version) || null,
        actions: availableActions,
        ...pluginPresentation(row),
        ...(driver === "muse" ? pluginPresentation(wrapper.plugin) : {}),
      });
    }
    for (const item of array(data.available)) {
      const row = obj(item);
      const id =
        str(row.pluginId) || `${str(row.name)}@${str(row.marketplaceName ?? row.marketplace)}`;
      if (!SELECTOR.test(id) || (row.status && row.status !== "available")) continue;
      const existing = result.find((e) => e.id === id);
      if (existing) {
        Object.assign(existing, pluginPresentation(row));
        continue;
      }
      result.push({
        id,
        kind: "plugin",
        scope: "user",
        state: "available",
        version: str(row.version) || null,
        actions: driver === "grok" || row.installPolicy === "NOT_AVAILABLE" ? [] : ["install"],
        ...pluginPresentation(row),
      });
    }
    if (presentation && (driver === "claudeAgent" || (driver === "codex" && discover))) {
      try {
        const listing = parse(
          await this.readChecked(
            p,
            [root, "marketplace", "list"],
            ["--json"],
            [root, "marketplace", "list", "--json"],
          ),
        );
        const markets = Array.isArray(listing) ? listing : array(obj(listing).marketplaces);
        let iconBudget = 2 * 1024 * 1024;
        for (const value of markets.slice(0, 30)) {
          const market = obj(value),
            name = str(market.name),
            directory = str(market.root ?? market.installLocation);
          if (!name || !isAbsolute(directory)) continue;
          const names = new Set(
            result
              .filter((entry) => entry.id.endsWith(`@${name}`))
              .map((entry) => entry.id.slice(0, -name.length - 1)),
          );
          if (!names.size) continue;
          // Marketplace presentation consumes one shared icon byte budget in catalog order.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          const metadata = await marketplacePresentation(directory, names);
          for (const entry of result) {
            const suffix = `@${name}`;
            if (!entry.id.endsWith(suffix)) continue;
            const presentation = { ...metadata.get(entry.id.slice(0, -suffix.length)) };
            if (presentation.icon?.startsWith("data:")) {
              if (presentation.icon.length > iconBudget) delete presentation.icon;
              else iconBudget -= presentation.icon.length;
            }
            Object.assign(entry, presentation);
          }
        }
      } catch {
        /* Presentation is optional; native listing/action contracts remain authoritative. */
      }
    }
    if (presentation && driver === "codex")
      await Promise.all(
        result
          .filter((entry) => entry.id.includes("@"))
          .map(async (entry) => {
            const [name, marketplace] = entry.id.split("@") as [string, string];
            const metadata = await cachedPluginPresentation(p.home, marketplace, name);
            Object.assign(entry, metadata);
          }),
      );
    // Codex's own app server knows each plugin's real name, logo and category, including remote
    // plugins the CLI lists only by id; use it the way the Codex app does.
    if (presentation && driver === "codex" && discover) {
      try {
        const catalog = await codexCatalog(p);
        this.codexCatalogs.set(this.profileKey(p), catalog);
        const featured = new Set(catalog.featured);
        const byId = new Map(result.map((entry) => [entry.id, entry]));
        for (const plugin of catalog.plugins) {
          const ui = plugin.interface ?? {};
          const icon = [ui.logoUrl, ui.composerIconUrl].find(
            (value): value is string => typeof value === "string" && value.startsWith("https:"),
          );
          const presentation = {
            setupRequired: plugin.authPolicy === "ON_INSTALL" && !plugin.installed,
            ...(ui.displayName ? { name: ui.displayName } : {}),
            ...(ui.shortDescription ? { description: ui.shortDescription } : {}),
            ...(ui.category ? { category: ui.category } : {}),
            ...(ui.developerName ? { developer: ui.developerName } : {}),
            ...(icon ? { icon } : {}),
            ...(featured.has(plugin.id) ? { featured: true } : {}),
          };
          const existing = byId.get(plugin.id);
          if (existing) Object.assign(existing, presentation);
          else if (discover || plugin.installed)
            result.push({
              id: plugin.id,
              kind: "plugin",
              scope: "user",
              state: plugin.installed ? (plugin.enabled ? "installed" : "disabled") : "available",
              version: plugin.version ?? null,
              actions: plugin.installed
                ? ["remove"]
                : plugin.installPolicy === "NOT_AVAILABLE"
                  ? []
                  : ["install"],
              ...presentation,
            });
        }
      } catch {
        /* The CLI listing stands on its own when the app server is unavailable. */
      }
    }
    return result;
  }
  async configFile(p: Profile) {
    if (p.env.OPENCODE_CONFIG) return p.env.OPENCODE_CONFIG;
    const file = join(p.home, "opencode.json");
    try {
      await lstat(join(p.home, "opencode.jsonc"));
      fail(
        409,
        "This OpenCode profile has a JSONC config. Manage it natively to preserve its comments and precedence.",
      );
    } catch (error) {
      if (obj(error).code !== "ENOENT") throw error;
    }
    return file;
  }
  async readConfig(
    file: string,
  ): Promise<{ bytes: string | null; value: Record<string, unknown>; mode: number }> {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024)
        fail(
          409,
          "Native config must be a regular JSON file under 2 MB. Manage this profile natively.",
        );
      const bytes = await readFile(file, "utf8");
      const value = parse(bytes);
      if (!value || typeof value !== "object" || Array.isArray(value))
        fail(409, "Native config is not a JSON object. Manage it natively.");
      return { bytes, value: obj(value), mode: stat.mode & 0o777 };
    } catch (error) {
      if (obj(error).code === "ENOENT") return { bytes: null, value: {}, mode: 0o600 };
      throw error;
    }
  }
  async editConfig(file: string, edit: (value: Record<string, unknown>) => void) {
    const before = await this.readConfig(file);
    edit(before.value);
    await mkdir(resolve(file, ".."), { recursive: true });
    const temp = `${file}.tot-${randomUUID()}`;
    try {
      await writeFile(temp, JSON.stringify(before.value, null, 2) + "\n", {
        flag: "wx",
        mode: before.mode,
      });
      const current = await this.readConfig(file);
      if (current.bytes !== before.bytes)
        fail(409, "The provider config changed during this action. Refresh before trying again.");
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  async refreshSession(
    instanceId: string,
    profileKey: string,
    local: boolean,
  ): Promise<PluginSessionRefresh> {
    if (!local) fail(403, "Refresh provider tools from Tot on its host computer.");
    const p = await this.profile(instanceId);
    if (this.profileKey(p) !== profileKey)
      fail(409, "The provider profile changed. Refresh its list first.");
    if (this.host.busy())
      return {
        status: "unavailable",
        message:
          "Wait for Tot's current work and provider decisions to finish, then refresh conversation tools.",
      };
    return (
      this.host.refreshSession?.(instanceId) ?? {
        status: "unsupported",
        message:
          "This Tot backend cannot refresh live provider tools. Complete native setup and retry a read-only request here. No service access is confirmed.",
      }
    );
  }
  async change(input: ExtensionRequest, local: boolean): Promise<ExtensionResult> {
    // An install or removal changes what both listings and the plugin's page show.
    this.listings.clear();
    this.details.clear();
    this.codexCatalogs.clear();
    if (!local)
      fail(
        403,
        "Manage plugins and services from Tot on its host computer. Remote clients can view them.",
      );
    if (
      input.scope !== "user" ||
      !kinds.includes(input.kind) ||
      !ACTIONS.includes(input.action) ||
      typeof input.id !== "string" ||
      input.id.length > 210
    )
      fail(400, "Choose a supported user-scope action.");
    const p = await this.profile(input.instanceId);
    if (input.profileKey !== this.profileKey(p))
      fail(409, "This provider profile changed. Refresh before trying again.");
    const lock = `${p.provider.driver}:${this.profilePath(p)}`;
    if (this.locks.has(lock))
      fail(409, "Another action is using this provider profile. Wait and refresh.");
    if (this.host.busy())
      fail(
        409,
        "Wait for Tot's current work and provider decisions to finish before changing extensions.",
      );
    this.locks.add(lock);
    try {
      const before = await this.view(
        p,
        input.kind === "plugin" &&
          input.action === "install" &&
          ["codex", "claudeAgent", "muse"].includes(p.provider.driver),
      );
      const capability = before.capabilities.find((c) => c.kind === input.kind);
      if (!capability?.actions.includes(input.action))
        fail(409, capability?.detail ?? "This action is not supported.");
      const existing = before.entries.find(
        (e) =>
          e.kind === input.kind &&
          e.id === this.nativeId(p, input.id) &&
          e.scope === "user" &&
          e.state !== "available",
      );
      if (input.action !== "install" && !existing?.actions.includes(input.action))
        fail(
          409,
          "This entry is not manageable in this scope. Refresh or use the native provider.",
        );
      if (input.action === "install" && existing)
        fail(409, "This entry is already configured. Refresh its native state.");
      if (this.host.busy())
        fail(409, "Tot started work while reading the profile. Wait for it to finish.");
      await this.apply(p, input, before);
      try {
        // Confirm the native installation without waiting for optional catalog artwork and metadata.
        const after = await this.view(p, false, false);
        this.listings.clear();
        this.details.clear();
        this.codexCatalogs.clear();
        const entry = after.entries.find(
          (e) =>
            e.kind === input.kind &&
            e.id === this.nativeId(p, input.id) &&
            e.scope === "user" &&
            e.state !== "available",
        );
        const observed =
          input.action === "remove"
            ? !entry && after.capabilities.find((c) => c.kind === input.kind)?.support === "manage"
            : input.action === "disable"
              ? entry?.state === "disabled"
              : input.action === "enable"
                ? entry?.state === "installed"
                : input.action === "update"
                  ? Boolean(
                      entry?.version &&
                      entry.version !== existing?.version &&
                      entry.state !== "error",
                    )
                  : Boolean(entry && entry.state !== "error");
        const name =
          before.entries.find((e) => e.kind === input.kind && e.id === this.nativeId(p, input.id))
            ?.name ?? input.id;
        const completed: Record<ExtensionAction, string> = {
          install:
            p.provider.driver === "opencode"
              ? "configured. OpenCode will install it at its next start."
              : input.kind === "mcp"
                ? "registered. Complete sign-in and tool approval in the provider."
                : "added. Complete any required sign-in in the provider.",
          remove: "removed.",
          enable: "enabled.",
          disable: "disabled.",
          update: "updated.",
        };
        return {
          outcome: observed ? "confirmed" : "unconfirmed",
          message: observed
            ? `${name} ${completed[input.action]}`
            : "The native command finished, but the requested final state could not be confirmed. Refresh or inspect it in the provider before retrying.",
          view: after,
        };
      } catch {
        return {
          outcome: "unconfirmed",
          message:
            "The native command finished but its final state could not be read. Refresh before retrying. No connection or activation is confirmed.",
          view: null,
        };
      }
    } finally {
      this.locks.delete(lock);
    }
  }
  async apply(p: Profile, input: ExtensionRequest, before: PluginManagerView) {
    const { id, action, kind } = input;
    const driver = p.provider.driver;
    if (kind === "mcp") {
      if (!NAME.test(id))
        fail(400, "Use an MCP name containing letters, numbers, dots, dashes or underscores.");
      let url = "";
      if (action === "install") {
        let parsed: URL;
        try {
          parsed = new URL(input.url ?? "");
        } catch {
          fail(400, "Enter the service's official HTTPS MCP endpoint.");
        }
        if (
          parsed.protocol !== "https:" ||
          parsed.username ||
          parsed.password ||
          parsed.search ||
          parsed.hash ||
          parsed.href.length > 2000
        )
          fail(
            400,
            "Use an HTTPS MCP endpoint without credentials, query parameters or fragments. Set up credentials manually in the provider.",
          );
        url = parsed.href;
      }
      if (driver === "codex") {
        await this.help(
          p,
          ["mcp", action === "install" ? "add" : "remove"],
          action === "install" ? ["--url"] : [],
        );
        await this.command(p, [
          "mcp",
          action === "install" ? "add" : "remove",
          id,
          ...(action === "install" ? ["--url", url] : []),
        ]);
      } else if (driver === "pi") {
        await this.help(p, ["mcp"], ["--url"]);
        await this.command(p, [
          "mcp",
          action === "install" ? "add" : "remove",
          id,
          ...(action === "install" ? ["--url", url] : []),
        ]);
      } else {
        const file = driver === "opencode" ? await this.configFile(p) : join(p.home, "mcp.json");
        const key = driver === "opencode" ? "mcp" : "mcpServers";
        await this.editConfig(file, (data) => {
          const map = { ...obj(data[key]) };
          if (action === "install") {
            if (Object.hasOwn(map, id)) fail(409, "This MCP name already exists. Refresh first.");
            map[id] = driver === "opencode" ? { type: "remote", url, enabled: true } : { url };
          } else delete map[id];
          data[key] = map;
        });
      }
      return;
    }
    if (driver === "pi" || driver === "opencode") {
      const source = driver === "pi" ? id.replace(/^npm:/, "") : id;
      if (!NPM.test(source) || (driver === "pi" && !id.startsWith("npm:")))
        fail(
          400,
          "Enter an npm package name, optionally pinned to an exact version. Pi sources must start with npm:.",
        );
      if (driver === "pi") {
        await this.help(p, [action === "install" ? "install" : "remove"], ["--no-approve"]);
        await this.command(p, [action === "install" ? "install" : "remove", id, "--no-approve"]);
      } else
        await this.editConfig(await this.configFile(p), (data) => {
          if (
            data.plugin !== undefined &&
            (!Array.isArray(data.plugin) || data.plugin.some((i) => typeof i !== "string"))
          )
            fail(409, "This OpenCode plugin configuration needs native editing.");
          const plugins = array(data.plugin);
          data.plugin = action === "install" ? [...plugins, id] : plugins.filter((i) => i !== id);
        });
      return;
    }
    if (driver === "codex" || driver === "claudeAgent" || driver === "muse") {
      const qualified = action === "install" || driver !== "muse";
      if (!(qualified ? SELECTOR.test(id) : NAME.test(id)))
        fail(400, "Use the exact native plugin identifier shown in the list.");
      if (
        action === "install" &&
        !before.entries.some(
          (e) =>
            e.kind === "plugin" &&
            e.id === id &&
            e.state === "available" &&
            e.actions.includes("install"),
        )
      )
        fail(
          409,
          "This plugin is not available from the current native marketplaces. Browse and review its exact identifier first.",
        );
    } else if (!NAME.test(id) && !(driver === "antigravity" && SELECTOR.test(id)))
      fail(400, "Use the exact native plugin name.");
    if (
      driver === "antigravity" &&
      action === "install" &&
      !id.endsWith("@antigravity-plugins-official")
    )
      fail(
        400,
        "Use plugin-name@antigravity-plugins-official for an official Antigravity marketplace plugin.",
      );
    const root = driver === "muse" ? "plugins" : "plugin";
    const command =
      action === "remove"
        ? ["codex", "muse"].includes(driver)
          ? "remove"
          : "uninstall"
        : driver === "codex" && action === "install"
          ? "add"
          : action;
    const flags =
      driver === "claudeAgent"
        ? ["--scope", "user", "--json", ...(action === "remove" ? ["--keep-data"] : [])]
        : ["codex", "muse"].includes(driver)
          ? ["--json"]
          : driver === "grok" && action === "remove"
            ? ["--keep-data"]
            : [];
    await this.help(
      p,
      [root, command],
      flags.filter((flag) => flag.startsWith("--")),
    );
    const output = await this.command(p, [root, command, id, ...flags]);
    if (["claudeAgent", "codex", "muse"].includes(driver)) {
      const result = obj(parse(output));
      if (result.success === false || result.error || result.failureCode)
        fail(
          409,
          "The provider did not complete this change. Use its native CLI for required permissions, dependency setup, policy or authentication. Refresh before retrying.",
        );
    }
  }
}
