// @effect-diagnostics nodeBuiltinImport:off
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";

import { makeCursorAgentOptions } from "./adapter.ts";

let root = "";
const saved = { ...process.env };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-cursor-isolation-"));
  fs.mkdirSync(path.join(root, "workspace"));
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:1";
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = path.join(root, "instructions.txt");
});

afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

const options = (cwd: string, threadId: string) =>
  makeCursorAgentOptions({
    modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2.5" },
    runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd },
    threadId: ThreadId.make(threadId),
    mcpSession: undefined,
  });

describe("Tot coordinator Cursor isolation", () => {
  it("keeps only admin policy for Tot's coordinator and everything for project threads", () => {
    assert.deepEqual(options(path.join(root, "workspace"), "tot-chat:main").local?.settingSources, [
      "team",
      "mdm",
    ]);
    assert.include(options("/some/project", "project-thread").local?.settingSources ?? [], "user");
  });
});
