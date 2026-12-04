import { describe, expect, it } from "vite-plus/test";
import { buildRuntimeInstructions, totChatApplicationInstructions } from "./runtimeInstructions.ts";

describe("buildRuntimeInstructions", () => {
  it("separates default project workers from optional helper subagents", () => {
    const instructions = totChatApplicationInstructions(null, "tot-project-bot:fixture");
    expect(instructions).toContain("Default for every requested implementation, including a small fix");
    expect(instructions).toContain("delegate_task with role implementation");
    expect(instructions).toContain("do not require a second request to start the project worker");
    expect(instructions).toContain("Do not edit the project in this coordination thread as a fallback");
    expect(instructions).toContain("Do not add optional provider or coding-session helper subagents");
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
});
