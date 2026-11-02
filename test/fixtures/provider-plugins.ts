import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProviderPlugins,
  type NativeCommand,
  type PluginHost,
} from "../../src/provider-plugins.ts";
import type { ExtensionAction, ExtensionRequest } from "../../src/shared/provider-plugins.ts";

type Config = Awaited<ReturnType<PluginHost["config"]>>;
export async function pluginFixture(driver = "claudeAgent") {
  const home = await mkdtemp(join(tmpdir(), "tot-provider-plugins-"));
  const calls: NativeCommand[] = [];
  let installed = false;
  let enabled = true;
  let busy = false;
  let failure = false;
  let noEffect = false;
  const row = () =>
    driver === "muse"
      ? { record: { id: "sample", version: "1.0.0", enabled }, valid: true }
      : driver === "antigravity"
        ? { name: "sample", version: "1.0.0", enabled, source: "antigravity-plugins-official" }
        : {
            id: "sample@fixture",
            pluginId: "sample@fixture",
            version: "1.0.0",
            scope: "user",
            enabled,
          };
  const provider = {
    instanceId: "fixture",
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "unknown" },
    checkedAt: "2026-10-25T00:00:00Z",
    models: [],
    skills: [{ name: "test-skill", path: "/fixture/SKILL.md" }],
  };
  const config = {
    providers: [provider],
    settings: {
      providerInstances: {
        fixture: {
          driver,
          config: {
            binaryPath: "/fixture/native",
            ...(driver === "codex" || driver === "claudeAgent"
              ? { homePath: join(home, "profile") }
              : {}),
          },
        },
      },
    },
  } as unknown as Config;
  const run = async (command: NativeCommand) => {
    calls.push(command);
    const { args } = command;
    if (args.includes("--help")) return "--json --available --scope --keep-data --url --no-approve";
    if (args[0] === "mcp") return "[]";
    if (args[1] === "list") {
      if (driver === "muse" && args.includes("--available"))
        return JSON.stringify({
          available: installed
            ? []
            : [{ name: "sample", marketplace: "fixture", version: "1.0.0", status: "available" }],
        });
      const entries = installed ? [row()] : [];
      return JSON.stringify(
        driver === "antigravity"
          ? entries
          : driver === "muse"
            ? { plugins: entries }
            : {
                installed: entries,
                available:
                  args.includes("--available") && !installed
                    ? [
                        {
                          pluginId: "sample@fixture",
                          version: "1.0.0",
                          installPolicy: "AVAILABLE",
                          authPolicy: "ON_USE",
                        },
                      ]
                    : [],
              },
      );
    }
    if (failure) throw new Error("Native provider exit 1. Refresh before retrying.");
    if (!noEffect) {
      if (["install", "add"].includes(args[1]!)) installed = true;
      if (["remove", "uninstall"].includes(args[1]!)) installed = false;
      if (args[1] === "enable") enabled = true;
      if (args[1] === "disable") enabled = false;
    }
    return "{}";
  };
  const manager = new ProviderPlugins({
    config: async () => config,
    busy: () => busy,
    home,
    env: {
      HOME: home,
      PATH: "/fixture",
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
    },
    run,
    codexApps: async () => [],
  });
  async function request(
    action: ExtensionAction = "install",
    id = "sample@fixture",
  ): Promise<ExtensionRequest> {
    const view = await manager.list("fixture", true);
    return {
      instanceId: "fixture",
      profileKey: view.profileKey,
      kind: "plugin",
      action,
      id,
      scope: "user",
    };
  }
  return {
    home,
    manager,
    config,
    calls,
    request,
    setInstalled: (value: boolean) => {
      installed = value;
    },
    setBusy: (value: boolean) => {
      busy = value;
    },
    setFailure: (value: boolean) => {
      failure = value;
    },
    setNoEffect: (value: boolean) => {
      noEffect = value;
    },
    cleanup: () => rm(home, { recursive: true, force: true }),
  };
}
