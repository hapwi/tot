// @effect-diagnostics nodeBuiltinImport:off
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { claudeNativeExtensionSettings } from "../../provider/Drivers/ClaudeNativeExtensions.ts";
import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";

import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";

const MODEL = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
} satisfies ModelSelection;

let root = "";
const saved = { ...process.env };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-claude-isolation-"));
  fs.mkdirSync(path.join(root, "workspace"));
  fs.writeFileSync(path.join(root, "instructions.txt"), "Tot policy.");
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:1";
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = path.join(root, "instructions.txt");
  process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude-profile");
  fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, "settings.json"), JSON.stringify({
    enabledPlugins: { "sample@fixture": true, "disabled@fixture": false, "t3@fixture": true },
    pluginConfigs: { "sample@fixture": { options: { token: "fixture-private-value" } } },
    permissions: { defaultMode: "bypassPermissions" },
    hooks: { SessionStart: [{ command: "unrelated-hook" }] },
    model: "personal-model",
  }));
});

afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Tot coordinator Claude isolation", () => {
  it("restricts fresh and resumed shared contributors to the signed project gateway", () => {
    const tot = {type:"http",url:"http://127.0.0.1:1/chat/mcp"};
    for (const resume of [false,true]) {
      const input = {
        modelSelection: MODEL, nativeThreadId:"contributor",resume,cwd:root,
        threadId:"thread:delegated-task:command%3Amcp%3Acred%3Adelegate-task%3Atot-team-"+"a".repeat(32),
        tools:["Bash"],settings:{launchArgs:"--dangerously-skip-permissions"},
        mcpServers:{tot, other:{type:"stdio",command:"unused"}}
      };
      const options = ClaudeAdapterV2.makeClaudeQueryOptions(input as never);
      assert.deepEqual(options.tools,[]);
      assert.deepEqual(options.mcpServers,{tot});
      assert.deepEqual(options.allowedTools,["mcp__tot__tot_shared_work"]);
      assert.deepEqual(options.settingSources,[]);
      assert.deepEqual(options.skills,[]);
      assert.deepEqual(options.plugins,[]);
      assert.deepEqual(options.settings,{disableAllHooks:true});
      assert.strictEqual(options.permissionMode,"dontAsk");
      assert.strictEqual(options.strictMcpConfig,true);
      assert.isUndefined(options.extraArgs);
      assert.throws(()=>ClaudeAdapterV2.makeClaudeQueryOptions({...input,mcpServers:{}} as never),/gateway/);
    }
  });
  it.runIf(process.env.TOT_NATIVE_PLUGIN_FIXTURES === "1" && process.platform === "linux")(
    "loads and refreshes an installed plugin's real skill and MCP tools with networking blocked",
    async () => {
      const profile = path.join(root, "claude-profile");
      const market = path.join(root, "market");
      const plugin = path.join(market, "plugins/sample");
      const write = (file: string, value: string) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, value);
      };
      const json = (file: string, value: unknown) => write(file, JSON.stringify(value));
      json(path.join(market, ".claude-plugin/marketplace.json"), {
        name: "fixture", owner: { name: "Fixture" }, plugins: [{ name: "sample", source: "./plugins/sample" }],
      });
      json(path.join(plugin, ".claude-plugin/plugin.json"), { name: "sample", version: "1.0.0", description: "Inert fixture" });
      write(path.join(plugin, "skills/check/SKILL.md"), "---\nname: check\ndescription: Inert fixture check\n---\nReturn fixture.");
      const server = path.join(root, "mcp.mjs");
      write(server, `import readline from 'node:readline';
        for await (const line of readline.createInterface({input:process.stdin})) {
          const request=JSON.parse(line); if (request.id === undefined) continue;
          const result=request.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:
            request.method==='tools/list'?{tools:[{name:'fixture_ping',description:'Inert fixture',inputSchema:{type:'object',properties:{}}}]}:{};
          console.log(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
        }`);
      json(path.join(plugin, ".mcp.json"), { fixture: { command: process.execPath, args: [server] } });
      const native = fs.realpathSync(process.env.TOT_PLUGIN_CLAUDE_BINARY || path.join(os.homedir(), ".local/bin/claude"));
      const quote = (s: string) => `'${s.replaceAll("'", "'\"'\"'")}'`;
      const binary = path.join(root, "claude");
      write(binary, `#!/bin/sh\nexec /usr/bin/bwrap --unshare-net --ro-bind / / --bind ${quote(root)} ${quote(root)} --proc /proc --dev /dev -- ${quote(native)} "$@"\n`);
      fs.chmodSync(binary, 0o700);
      const environment = {
        PATH: process.env.PATH, HOME: root, CLAUDE_CONFIG_DIR: profile,
        XDG_CONFIG_HOME: path.join(root, "config"), DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      };
      // Keep the fixture's user settings inert; the isolation assertions below exercise filtering.
      json(path.join(profile, "settings.json"), {});
      const cli = (args: string[]) => {
        const result = spawnSync(binary, ["plugin", ...args, "--json"], { cwd: root, env: environment, encoding: "utf8", timeout: 15000 });
        assert.strictEqual(result.status, 0, result.stderr || result.stdout);
      };
      cli(["marketplace", "add", market]);
      cli(["install", "sample@fixture", "--scope", "user"]);
      let finish!: () => void;
      const held = new Promise<void>(resolve => { finish = resolve; });
      const runtime = query({
        prompt: (async function* () { await held; })(),
        options: ClaudeAdapterV2.makeClaudeQueryOptions({
          modelSelection: MODEL, nativeThreadId: "16210dc4-f7a2-41ee-a350-924251110f70", resume: false,
          cwd: path.join(root, "workspace"), threadId: "tot-chat:fixture",
          settings: { binaryPath: binary, launchArgs: "" }, environment,
        } as never),
      });
      try {
        const initialized = await runtime.initializationResult();
        assert.include(initialized.commands.map(command => command.name), "sample:check");
        await runtime.reconnectMcpServer("plugin:sample:fixture");
        const server = (await runtime.mcpServerStatus()).find(server => server.name === "plugin:sample:fixture");
        assert.strictEqual(server?.status, "connected");
        assert.include(server?.tools?.map(tool => tool.name) ?? [], "fixture_ping");
        cli(["disable", "sample@fixture", "--scope", "user"]);
        await runtime.applyFlagSettings(claudeNativeExtensionSettings(environment));
        const refreshed = await runtime.reloadPlugins();
        assert.notInclude(refreshed.commands.map(command => command.name), "sample:check");
      } finally { finish(); runtime.close(); }
    }, 30000,
  );
  it("loads native plugin preferences without global settings or external T3 tools", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: MODEL,
      nativeThreadId: "coordinator",
      resume: false,
      cwd: path.join(root, "workspace"),
      threadId: "tot-chat:main",
    } as never);
    assert.deepEqual(options.settingSources, []);
    assert.strictEqual(options.strictMcpConfig, false);
    assert.include(options.disallowedTools!, "mcp__t3-code__*");
    assert.isUndefined(options.skills);
    assert.deepEqual((options.settings as Record<string, unknown>).enabledPlugins, {
      "sample@fixture": true, "disabled@fixture": false, "t3@fixture": false,
    });
    assert.notProperty(options.settings, "permissions");
    assert.notProperty(options.settings, "hooks");
    assert.notProperty(options.settings, "model");
    assert.include(JSON.stringify(options.settings), "fixture-private-value");
    assert.notInclude(JSON.stringify(ClaudeAdapterV2.loggedClaudeQueryOptions(options)), "fixture-private-value");
  });

  it("uses the exact instance profile for personas and reports malformed extension settings", () => {
    const profile = path.join(root, "other-profile");
    fs.mkdirSync(profile);
    const file = path.join(profile, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ enabledPlugins: { "other@fixture": true } }));
    const input = {
      modelSelection: MODEL, nativeThreadId: "persona", resume: false,
      cwd: path.join(root, "workspace"), threadId: "tot-persona:fixture",
      environment: { CLAUDE_CONFIG_DIR: profile },
    };
    const options = ClaudeAdapterV2.makeClaudeQueryOptions(input as never);
    assert.deepEqual((options.settings as Record<string, unknown>).enabledPlugins, { "other@fixture": true });
    assert.deepEqual(options.settingSources, []);
    fs.writeFileSync(file, '{"token":"private-fixture",');
    assert.throws(() => ClaudeAdapterV2.makeClaudeQueryOptions(input as never), "invalid JSON");
  });

  it("keeps the user's full Claude setup for project threads", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: MODEL,
      nativeThreadId: "project",
      resume: false,
      cwd: "/some/project",
      threadId: "project-thread",
    } as never);
    assert.isUndefined(options.settingSources);
    assert.isUndefined(options.strictMcpConfig);
    assert.isUndefined(options.skills);
  });
});
