import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPromptForFirstRun,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 orchestration provider instructions", () => {
  it("distinguishes delegated subagents from ordinary top-level threads", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "Use `delegate_task`");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "make new top-level threads, only when the user asks",
    );
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "never mean one");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "another provider");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "`t3_environment_links`");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "`t3_environment_link` with a `hint`");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "a new `delegate_task`");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "never `t3_thread_interrupt` on a `childThreadId`",
    );
  });

  it("documents structured schedules instead of JSON strings", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "structured object, never as JSON text");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, '"everyMs":3600000');
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "bindToCurrentThread=false");
  });

  it("injects prompt fallback only for an MCP-enabled first run", () => {
    const prompt = "Inspect the repository.";
    const injected = t3OrchestrationPromptForFirstRun({
      prompt,
      runOrdinal: 1,
      hasT3Mcp: true,
    });

    assert.include(injected, "<t3_code_orchestration_instructions>");
    assert.include(injected, `<user_request>\n${prompt}\n</user_request>`);
    assert.equal(
      t3OrchestrationPromptForFirstRun({ prompt, runOrdinal: 2, hasT3Mcp: true }),
      prompt,
    );
    assert.equal(
      t3OrchestrationPromptForFirstRun({ prompt, runOrdinal: 1, hasT3Mcp: false }),
      prompt,
    );
  });

  it("only exposes the system prompt when the T3 MCP server is attached", () => {
    assert.equal(t3OrchestrationSystemPrompt(false), undefined);
    assert.equal(t3OrchestrationSystemPrompt(true), T3_CODE_ORCHESTRATION_INSTRUCTIONS);
  });

  it("gives ACP sessions provider-neutral mode, browser, and orchestration guidance", () => {
    const injected = t3AcpPromptWithInstructions({
      prompt: "Inspect the repository.",
      state: { interactionMode: "default", hasT3Mcp: true },
    });

    assert.include(injected, "T3 Code interaction mode: Default");
    assert.include(injected, "## T3 Code browser");
    assert.include(injected, "T3 Code orchestration");
    assert.include(injected, "acp-mcp-call orchestrator_capabilities");
    assert.notInclude(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "ACP fallback");
    assert.include(injected, "<user_request>\nInspect the repository.\n</user_request>");
  });

  it("reinjects ACP guidance only when mode or tool availability changes", () => {
    const prompt = "Continue.";
    const defaultState = { interactionMode: "default", hasT3Mcp: true } as const;

    assert.equal(
      t3AcpPromptWithInstructions({ prompt, state: defaultState, previousState: defaultState }),
      prompt,
    );
    assert.include(
      t3AcpPromptWithInstructions({
        prompt,
        state: { ...defaultState, interactionMode: "plan" },
        previousState: defaultState,
      }),
      "T3 Code interaction mode: Plan",
    );
    const withoutMcp = t3AcpPromptWithInstructions({
      prompt,
      state: { interactionMode: "default", hasT3Mcp: false },
    });
    assert.include(withoutMcp, "T3 Code interaction mode: Default");
    assert.notInclude(withoutMcp, "## T3 Code browser");
    assert.notInclude(withoutMcp, "T3 Code orchestration");
  });

  it("omits coordinator routing and duplicate browser text for Tot private workers and personas", () => {
    const priorGateway = process.env.TOT_CHAT_GATEWAY_URL;
    process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:4617/chat/mcp";
    try {
      const workerSystem = t3OrchestrationSystemPrompt(true, "thread:delegated-task:abc");
      assert.isUndefined(workerSystem);
      const personaSystem = t3OrchestrationSystemPrompt(true, "tot-persona:helper");
      assert.isUndefined(personaSystem);
      const leadSystem = t3OrchestrationSystemPrompt(true, "tot-project-bot:repo");
      assert.include(leadSystem ?? "", "## Tot tool routing");
      assert.include(leadSystem ?? "", "Dispatch in this project directly");
      assert.notInclude(leadSystem ?? "", "via tot_act_as");
      assert.include(t3OrchestrationSystemPrompt(true, "tot-chat:main") ?? "", "via tot_act_as");
      assert.include(t3AcpPromptWithInstructions({
        prompt: "Check the cache.",
        state: { interactionMode: "default", hasT3Mcp: true },
        threadId: "tot-project-bot:repo",
      }), "Dispatch in this project directly");
      assert.include(t3OrchestrationPromptForFirstRun({
        prompt: "Check the cache.", runOrdinal: 1, hasT3Mcp: true, threadId: "tot-project-bot:repo",
      }), "Dispatch in this project directly");

      const workerAcp = t3AcpPromptWithInstructions({
        prompt: "Run the check.",
        state: { interactionMode: "default", hasT3Mcp: true },
        threadId: "thread:delegated-task:abc",
      });
      assert.notInclude(workerAcp, "## Tot tool routing");
      assert.notInclude(workerAcp, "For public information, use the available web search");
      assert.include(workerAcp, "ACP fallback:");

      const workerCursor = t3OrchestrationPromptForFirstRun({
        prompt: "Run the check.",
        runOrdinal: 1,
        hasT3Mcp: true,
        threadId: "thread:delegated-task:abc",
      });
      assert.equal(workerCursor, "Run the check.");
    } finally {
      if (priorGateway === undefined) delete process.env.TOT_CHAT_GATEWAY_URL;
      else process.env.TOT_CHAT_GATEWAY_URL = priorGateway;
    }
  });
});
