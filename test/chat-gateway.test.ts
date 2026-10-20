import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { ChatProviderSession } from "../src/shared/settings.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";
import { nativeProjection, nativeRun } from "./fixtures/native-projection.ts";
import { isRecord, objectJson } from "../src/shared/json.ts";
import { join } from "node:path";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

test("Tot Chat gateway distinguishes MCP credentials from runtime sessions", async (t) => {
  const { directory, store, coordinator: gateway } = coordinatorFixture(t, T3ChatCoordinator);
  const secretFile = join(directory, "gateway.key");
  const secret = "isolated-test-secret";
  writeFileSync(secretFile, secret);
  const session: ChatProviderSession = {
    backend: "tot-t3",
    epoch: "fixture",
    state: "running",
    projectId: "project",
    createdAt: "2026-10-20",
    updatedAt: "2026-10-20",
    id: "chat",
    environmentId: "environment",
    threadId: "thread",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "fixture",
      modelTitle: "Fixture",
    },
    activeRunId: "run",
  };
  const claims = {
    environmentId: "environment",
    threadId: "thread",
    providerInstanceId: "codex",
    mcpCredentialId: "credential-uuid",
    runtimeProviderSessionId: "provider-session:provider-instance:codex:shared",
  };
  const cases: [string, Record<string, unknown>, "running" | "completed", boolean, string?][] = [
    ["distinct credential and runtime identities", {}, "running", true],
    ["another runtime session", { runtimeProviderSessionId: "other-runtime" }, "running", false],
    [
      "old credential-only claims",
      { runtimeProviderSessionId: undefined, providerSessionId: "credential-uuid" },
      "running",
      false,
    ],
    ["completed run", {}, "completed", false],
    ["another thread", { threadId: "other-thread" }, "running", false],
    ["actionable tool validation failure", {}, "running", true, "A new route needs a title."],
    ["redacted tool failure", {}, "running", true, "Token Bearer private-credential failed."],
  ];
  for (const [name, overrides, status, accepted, toolError] of cases)
    await t.test(name, async (subtest) => {
      let calls = 0;
      const captured: { response?: Record<string, unknown> } = {};
      store.set("chat-current-session", session.id);
      subtest.mock.method(gateway, "active", () => true);
      subtest.mock.method(gateway, "session", () => session);
      subtest.mock.method(gateway.rpc, "runtime", () => ({ secretFile }));
      subtest.mock.method(gateway.rpc, "request", async () =>
        nativeProjection({
          runs: [nativeRun("run", "thread", status, { providerThreadId: "provider-thread" })],
          providerThreads: [
            {
              id: "provider-thread",
              providerSessionId: claims.runtimeProviderSessionId,
              driver: "codex",
              providerInstanceId: "codex",
              appThreadId: "thread",
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "active",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: session.createdAt,
              updatedAt: session.updatedAt,
            },
          ],
        }),
      );
      subtest.mock.method(gateway, "tool", async (id: string, tool: string, args: unknown) => {
        calls++;
        assert.equal(id, "chat");
        assert.equal(tool, "tot_context");
        assert.ok(isRecord(args));
        assert.equal(args.kind, "projects");
        if (toolError) throw new Error(toolError);
        return { projects: [] };
      });
      const encoded = Buffer.from(JSON.stringify({ ...claims, ...overrides })).toString(
        "base64url",
      );
      const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
      const request = new IncomingMessage(new Socket());
      request.method = "POST";
      request.headers.authorization = `Bearer ${encoded}.${signature}`;
      const reply = Object.assign(new ServerResponse(request), { req: request });
      subtest.mock.method(reply, "end", (body: string) => {
        captured.response = objectJson(body);
        return reply;
      });
      const body = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "tot_context", arguments: { kind: "projects" } },
      };
      await gateway.handleMcp(request, reply, body);
      const response = captured.response;
      assert.ok((response && isRecord(response.result)) || (response && reply.statusCode === 403));
      assert.equal(calls, accepted ? 1 : 0, JSON.stringify(response));
      const result = response.result;
      const content = isRecord(result) && Array.isArray(result.content) ? result.content : [];
      const text = content.length && isRecord(content[0]) ? content[0].text : null;
      if (toolError) {
        assert.equal(isRecord(result) && result.isError, true);
        assert.equal(text, toolError.replace("Bearer private-credential", "[redacted]"));
      } else if (accepted) {
        assert.equal(reply.statusCode, 200);
        assert.ok(typeof text === "string");
        assert.deepEqual(JSON.parse(text), { projects: [] });
      } else assert.ok(reply.statusCode === 403 || (isRecord(result) && result.isError));
    });
});
