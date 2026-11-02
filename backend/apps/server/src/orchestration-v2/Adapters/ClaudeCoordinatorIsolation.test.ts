import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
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
});

afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Tot coordinator Claude isolation", () => {
  it("loads no user settings, skills or file-based MCP servers for Tot's coordinator", () => {
    const options = ClaudeAdapterV2.makeClaudeQueryOptions({
      modelSelection: MODEL,
      nativeThreadId: "coordinator",
      resume: false,
      cwd: path.join(root, "workspace"),
      threadId: "tot-chat:main",
    } as never);
    assert.deepEqual(options.settingSources, []);
    assert.strictEqual(options.strictMcpConfig, true);
    assert.deepEqual(options.skills, []);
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
