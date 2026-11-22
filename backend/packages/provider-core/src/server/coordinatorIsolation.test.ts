// @effect-diagnostics nodeBuiltinImport:off
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { routeTotCoordinatorSessions } from "./coordinatorRouting.ts";
import { buildRuntimeInstructions, isTotCoordinatorRuntime, isTotPersonaRuntime, totCoordinatorConfigFolder, totCoordinatorCodexHome, totPersonaCodexHome } from "./runtimeInstructions.ts";

let root = "";
const saved = { ...process.env };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tot-isolation-"));
  fs.mkdirSync(path.join(root, "workspace"));
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:1";
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = path.join(root, "instructions.txt");
});

afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Tot coordinator isolation", () => {
  it("gives all Tot roles their own app identity without external T3 PR instructions", () => {
    fs.writeFileSync(process.env.TOT_CHAT_INSTRUCTIONS_FILE!, "Tot coordinator policy.");
    for (const [threadId, workspace] of [
      ["tot-chat:main", path.join(root, "workspace")],
      ["tot-persona:fantasy", path.join(root, "workspace")],
      ["project-thread", "/some/project"],
    ]) {
      const instructions = buildRuntimeInstructions({ harness: "Codex", threadId: threadId!, workspace: workspace! });
      assert.include(instructions, "You are running in Tot through the Codex harness");
      assert.notInclude(instructions, "you are running in T3 Code");
      assert.notInclude(instructions, "<pull_request_linking>");
      assert.notInclude(instructions, "T3 Code wakes you");
      if (threadId === "tot-chat:main") {
        assert.include(instructions, "On a repeated request, reuse verified data and publish the themed HTML again.");
        assert.include(instructions, "Claim the chart is visible only after html_render succeeds.");
      } else {
        assert.notInclude(instructions, "In-chat visuals.");
      }
    }
  });

  it("identifies only Tot's own conversation threads in its workspace", () => {
    const workspace = path.join(root, "workspace");
    assert.isTrue(isTotCoordinatorRuntime(workspace, "tot-chat:main"));
    assert.isTrue(isTotCoordinatorRuntime(workspace, "tot-background:task"));
    assert.isFalse(isTotCoordinatorRuntime(workspace, "thread:delegated-task:1"));
    assert.isFalse(isTotCoordinatorRuntime("/some/project", "project-thread"));
    delete process.env.TOT_CHAT_GATEWAY_URL;
    assert.isFalse(isTotCoordinatorRuntime(workspace, "tot-chat:main"));
  });

  it("isolates personas without giving them coordinator restrictions or adopting project workers", () => {
    const workspace = path.join(root, "workspace");
    assert.isTrue(isTotPersonaRuntime(workspace, "tot-persona:fantasy"));
    assert.isFalse(isTotCoordinatorRuntime(workspace, "tot-persona:fantasy"));
    assert.isFalse(isTotPersonaRuntime(workspace, "thread:delegated-task:1"));
    assert.isFalse(isTotPersonaRuntime("/some/project", "tot-persona:fantasy"));
    assert.notEqual(totPersonaCodexHome("tot-persona:fantasy"), totCoordinatorCodexHome());
    assert.notEqual(totPersonaCodexHome("tot-persona:fantasy"), totPersonaCodexHome("tot-persona:research"));
    assert.equal(totPersonaCodexHome("tot-persona:fantasy"), totPersonaCodexHome("tot-persona:fantasy"));
    delete process.env.TOT_CHAT_GATEWAY_URL;
    assert.isFalse(isTotPersonaRuntime(workspace, "tot-persona:fantasy"));
  });

  it("gives each provider an empty Tot-owned config folder", () => {
    const folder = totCoordinatorConfigFolder("opencode");
    assert.strictEqual(folder, path.join(root, "provider-isolation", "opencode"));
    assert.deepEqual(fs.readdirSync(folder!), []);
  });

  it.effect("opens coordinator sessions on the isolated adapter only", () =>
    Effect.gen(function* () {
      const opened: Array<string> = [];
      const adapter = (name: string) =>
        ({
          openSession: () => Effect.sync(() => opened.push(name)),
        }) as never;
      const routed = routeTotCoordinatorSessions(adapter("normal"), adapter("isolated"));
      const session = (cwd: string, threadId: string) =>
        ({ threadId, runtimePolicy: { cwd } }) as never;
      yield* routed.openSession(session(path.join(root, "workspace"), "tot-chat:main"));
      yield* routed.openSession(session("/some/project", "project-thread"));
      assert.deepEqual(opened, ["isolated", "normal"]);
    }),
  );
});
