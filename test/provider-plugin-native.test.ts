import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { ProviderPlugins, runNative, type PluginHost } from "../src/provider-plugins.ts";

const enabled = process.env.TOT_NATIVE_PLUGIN_FIXTURES === "1" && process.platform === "linux";
for (const driver of ["codex", "claudeAgent"]) {
  test(
    `native ${driver} local marketplace and management with network blocked`,
    { skip: !enabled },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), "tot-native-plugin-"));
      t.after(() => rm(home, { recursive: true, force: true }));
      const binary = await realpath(
        driver === "codex"
          ? process.env.TOT_PLUGIN_CODEX_BINARY || join(homedir(), ".local/bin/codex")
          : process.env.TOT_PLUGIN_CLAUDE_BINARY || join(homedir(), ".local/bin/claude"),
      );
      const env = {
        PATH: process.env.PATH,
        HOME: home,
        CODEX_HOME: join(home, "profile"),
        CLAUDE_CONFIG_DIR: join(home, "profile"),
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_DATA_HOME: join(home, "data"),
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      };
      const fixtureRun = (command: Parameters<typeof runNative>[0]) =>
        runNative({
          ...command,
          binary: "bwrap",
          args: [
            "--unshare-net",
            "--ro-bind",
            "/",
            "/",
            "--bind",
            home,
            home,
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--",
            command.binary,
            ...command.args,
          ],
        });
      await mkdir(env.CODEX_HOME, { recursive: true });
      const market = join(home, "market");
      await mkdir(join(market, ".claude-plugin"), { recursive: true });
      await mkdir(join(market, ".agents/plugins"), { recursive: true });
      const plugin = join(market, "plugins/sample");
      await mkdir(join(plugin, ".claude-plugin"), { recursive: true });
      await mkdir(join(plugin, ".codex-plugin"), { recursive: true });
      const manifest = {
        name: "sample",
        version: "1.0.0",
        description: "Inert Tot native installer fixture",
      };
      await writeFile(join(plugin, ".claude-plugin/plugin.json"), JSON.stringify(manifest));
      await writeFile(join(plugin, ".codex-plugin/plugin.json"), JSON.stringify(manifest));
      await writeFile(join(plugin, "plugin.json"), JSON.stringify(manifest));
      await writeFile(
        join(market, ".claude-plugin/marketplace.json"),
        JSON.stringify({
          name: "fixture",
          owner: { name: "Tot fixture" },
          plugins: [{ name: "sample", source: "./plugins/sample" }],
        }),
      );
      await writeFile(
        join(market, ".agents/plugins/marketplace.json"),
        JSON.stringify({
          name: "fixture",
          plugins: [
            {
              name: "sample",
              source: { source: "local", path: "./plugins/sample" },
              policy: { installation: "AVAILABLE", authentication: "ON_USE" },
              category: "Productivity",
            },
          ],
        }),
      );
      await fixtureRun({
        binary,
        args: ["plugin", "marketplace", "add", market, "--json"],
        env,
        cwd: home,
      });
      const version = (await fixtureRun({ binary, args: ["--version"], env, cwd: home })).trim();
      t.diagnostic(version);
      const config = {
        providers: [
          {
            instanceId: "fixture",
            driver,
            enabled: true,
            installed: true,
            version,
            status: "ready",
            auth: { status: "unknown" },
            models: [],
            checkedAt: "2026-10-25T00:00:00Z",
          },
        ],
        settings: {
          providerInstances: {
            fixture: { driver, config: { binaryPath: binary, homePath: env.CODEX_HOME } },
          },
        },
      } as unknown as Awaited<ReturnType<PluginHost["config"]>>;
      const manager = new ProviderPlugins({
        home,
        env,
        config: async () => config,
        busy: () => false,
        run: fixtureRun,
      });
      const before = await manager.list("fixture", true);
      assert.equal(
        before.entries.find((e) => e.id === "sample@fixture")?.state,
        "available",
        JSON.stringify(before.capabilities),
      );
      const request = {
        instanceId: "fixture",
        kind: "plugin" as const,
        id: "sample@fixture",
        scope: "user" as const,
        reviewed: true as const,
        profileKey: before.profileKey,
      };
      const installed = await manager.change({ ...request, action: "install" }, true);
      assert.equal(installed.outcome, "confirmed");
      assert.equal(
        installed.view?.entries.find((e) => e.id === "sample@fixture")?.state,
        "installed",
      );
      if (driver === "claudeAgent") {
        const disabled = await manager.change({ ...request, action: "disable" }, true);
        assert.equal(
          disabled.view?.entries.find((e) => e.id === "sample@fixture")?.state,
          "disabled",
        );
        const reenabled = await manager.change({ ...request, action: "enable" }, true);
        assert.equal(reenabled.outcome, "confirmed");
      } else {
        const mcpRequest = {
          ...request,
          kind: "mcp" as const,
          id: "fixture-docs",
          url: "https://fixture.invalid/mcp",
        };
        const registration = await manager.change({ ...mcpRequest, action: "install" }, true);
        assert.equal(registration.outcome, "confirmed");
        assert.equal(
          registration.view?.entries.find((e) => e.id === "fixture-docs")?.state,
          "configured",
        );
        assert.equal(
          (await manager.change({ ...mcpRequest, action: "remove" }, true)).outcome,
          "confirmed",
        );
      }
      const removed = await manager.change({ ...request, action: "remove" }, true);
      assert.equal(removed.outcome, "confirmed");
      assert.equal(
        removed.view?.entries.some((e) => e.id === "sample@fixture"),
        false,
      );
    },
  );
}
