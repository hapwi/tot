// @effect-diagnostics nodeBuiltinImport:off -- The native loader probe runs in an isolated Node process.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";

describe("Claude SDK startup", () => {
  it("loads the SDK for a Claude history request, not CLI initialization", () => {
    const sdk = `data:text/javascript,${encodeURIComponent(
      [
        "export const getSessionMessages = (id, options) => [{ id, ...options }];",
        "export const query = () => { throw new Error('unexpected query'); };",
        "export const forkSession = () => { throw new Error('unexpected fork'); };",
        "export const getSubagentMessages = () => { throw new Error('unexpected lookup'); };",
      ].join("\n"),
    )}`;
    const cli = new URL("./binCli.ts", import.meta.url).href;
    const history = new URL("./claudeHistoryWorker.ts", import.meta.url).href;
    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--experimental-strip-types",
        "--input-type=module",
        "--eval",
        `
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
let sdkResolutions = 0;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "@anthropic-ai/claude-agent-sdk") return next(specifier, context);
    sdkResolutions++;
    return { url: ${JSON.stringify(sdk)}, shortCircuit: true };
  },
});
await import(${JSON.stringify(cli)});
assert.equal(sdkResolutions, 0, "initializing the CLI must not resolve the Claude SDK");
const { runClaudeHistoryWorker } = await import(${JSON.stringify(history)});
await assert.rejects(runClaudeHistoryWorker("unknown", "fixture-session"), /Unknown Claude history operation/);
assert.equal(sdkResolutions, 0);
await runClaudeHistoryWorker("getSessionMessages", "fixture-session", '{"includeSystemMessages":true}');
assert.equal(sdkResolutions, 1);
`,
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      { id: "fixture-session", includeSystemMessages: true },
    ]);
  }, 20_000);
});
