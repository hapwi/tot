// @effect-diagnostics nodeBuiltinImport:off - test fixture writes isolated temporary policy files.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  buildRuntimeInstructions,
  selectTurnRuntimeInstructions,
  totChatApplicationInstructions,
} from "./runtimeInstructions.ts";

describe("buildRuntimeInstructions", () => {
  it("routes project execution before exploration and keeps simple lookups direct", () => {
    const instructions = totChatApplicationInstructions(null, "tot-project-bot:fixture");
    expect(instructions).toContain("give one short scope update before tool calls");
    expect(instructions).toContain("role research for read-only investigations");
    expect(instructions).toContain("delegate_task with role implementation");
    expect(instructions).toContain("do not require a second request to start the project worker");
    expect(instructions).toContain("Answer simple lookups directly");
    expect(instructions).toContain("Do not add optional provider or coding-session helper subagents");
  });

  it("keeps pinned workflow discovery and holds in standing project instructions", () => {
    const lead = totChatApplicationInstructions(null, "tot-project-bot:fixture");
    expect(lead).toContain("Use attachmentNames and projectDocuments");
    expect(lead).toContain("Generated attachment captions are not approvals");
    const worker = totChatApplicationInstructions("/projects/example", "thread:delegated-task:1");
    expect(worker).toContain("use tot_skills to read the selected route or hapstack:hap-mode");
    expect(worker).toContain("Keep existing limits, holds and approvals");
    expect(worker).not.toContain("Tot host workflow:");
  });

  it("requires explicit registration of every PR and stack layer", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });
    expect(instructions).toContain("When the t3-code MCP server exposes link_pull_request");
    expect(instructions).toContain("with the full PR URL immediately after creating a PR");
    expect(instructions).toContain("For a stack, use link_pull_requests once");
    expect(instructions).toContain("Only check list_thread_pull_requests when registration is uncertain");
  });

  it("keeps known model and effort metadata on one line", () => {
    expect(
      buildRuntimeInstructions({
        harness: "Codex",
        model: "  custom\nmodel  ",
        reasoningEffort: " high\n",
      }),
    ).toContain("through the Codex harness, as custom model with high reasoning effort.");
  });

  it("names the model by display name and slug when they differ", () => {
    expect(
      buildRuntimeInstructions({ harness: "Codex", model: "gpt-5.4", modelName: "GPT-5.4" }),
    ).toContain("through the Codex harness, as GPT-5.4 (model slug: gpt-5.4).");
    expect(
      buildRuntimeInstructions({ harness: "Codex", model: "my-model", modelName: "my-model" }),
    ).toContain("through the Codex harness, as my-model.");
  });

  it.each([undefined, "", "auto", "default"])("omits unresolved model %s", (model) => {
    const instructions = buildRuntimeInstructions({ harness: "Cursor", model });
    expect(instructions).toContain("through the Cursor harness.");
    expect(instructions).not.toContain("reasoning effort");
  });

  it("places static coordinator blocks before the volatile policy file and scopes role guidance", () => {
    const dir = mkdtempSync(join(tmpdir(), "tot-runtime-tier-"));
    const priorGateway = process.env.TOT_CHAT_GATEWAY_URL;
    const priorFile = process.env.TOT_CHAT_INSTRUCTIONS_FILE;
    process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:4617/chat/mcp";
    const file = join(dir, "instructions.txt");
    const workspace = join(dir, "workspace");
    process.env.TOT_CHAT_INSTRUCTIONS_FILE = file;
    try {
      writeFileSync(file, "SHARED_CORE\nVOLATILE_V1");
      const first = totChatApplicationInstructions(workspace, "tot-chat:main");
      writeFileSync(file, "SHARED_CORE\nVOLATILE_V2");
      const second = totChatApplicationInstructions(workspace, "tot-chat:main");
      const marker = "SHARED_CORE\n";
      const splitIndex = first.indexOf(marker);
      expect(splitIndex).toBeGreaterThan(0);
      expect(second.slice(0, splitIndex + marker.length)).toBe(
        first.slice(0, splitIndex + marker.length),
      );
      expect(first.endsWith("VOLATILE_V1")).toBe(true);
      expect(second.endsWith("VOLATILE_V2")).toBe(true);
      expect(first).not.toContain("tot_shadcn_skill");
      expect(first).not.toContain("PR links.");

      const delegated = totChatApplicationInstructions("/projects/example", "thread:delegated-task:1");
      expect(delegated).not.toContain("App references.");
      expect(delegated).toContain("tot_shadcn_skill");
      expect(delegated).toContain("open its PR with tot_pr_create");
      expect(delegated).toContain("Batch independent read-only tool calls");
    } finally {
      if (priorGateway === undefined) delete process.env.TOT_CHAT_GATEWAY_URL;
      else process.env.TOT_CHAT_GATEWAY_URL = priorGateway;
      if (priorFile === undefined) delete process.env.TOT_CHAT_INSTRUCTIONS_FILE;
      else process.env.TOT_CHAT_INSTRUCTIONS_FILE = priorFile;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips unchanged per-turn runtime instructions only in Tot mode", () => {
    const priorGateway = process.env.TOT_CHAT_GATEWAY_URL;
    try {
      delete process.env.TOT_CHAT_GATEWAY_URL;
      expect(selectTurnRuntimeInstructions("instr-v1", "instr-v1")).toBe("instr-v1");

      process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:4617/chat/mcp";
      expect(selectTurnRuntimeInstructions("instr-v1", undefined)).toBe("instr-v1");
      expect(selectTurnRuntimeInstructions("instr-v1", "instr-v1")).toBeUndefined();
      expect(selectTurnRuntimeInstructions("instr-v2", "instr-v1")).toBe("instr-v2");
    } finally {
      if (priorGateway === undefined) delete process.env.TOT_CHAT_GATEWAY_URL;
      else process.env.TOT_CHAT_GATEWAY_URL = priorGateway;
    }
  });
});
