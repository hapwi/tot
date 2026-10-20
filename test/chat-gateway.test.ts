import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";

test("Tot Chat gateway distinguishes MCP credentials from runtime sessions", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-gateway-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const secretFile = join(directory, "gateway.key");
  const secret = "isolated-test-secret";
  writeFileSync(secretFile, secret);
  const session = {
    id: "chat",
    environmentId: "environment",
    threadId: "thread",
    selection: { providerId: "codex" },
    activeRunId: "run",
  };
  const claims = {
    environmentId: "environment",
    threadId: "thread",
    providerInstanceId: "codex",
    mcpCredentialId: "credential-uuid",
    runtimeProviderSessionId: "provider-session:provider-instance:codex:shared",
  };
  for (const [name, overrides, status, accepted, toolError] of [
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
  ])
    await t.test(name, async () => {
      let calls = 0,
        response,
        httpStatus;
      const gateway = Object.create(T3ChatCoordinator.prototype);
      Object.assign(gateway, {
        active: () => true,
        session: () => session,
        store: { get: (key: string) => (key === "chat-current-session" ? session.id : null) },
        rpc: {
          runtime: () => ({ secretFile }),
          request: async () => ({
            runs: [{ id: "run", status, providerThreadId: "provider-thread" }],
            providerThreads: [
              { id: "provider-thread", providerSessionId: claims.runtimeProviderSessionId },
            ],
          }),
        },
        tool: async (id: unknown, tool: unknown, args: { kind: unknown }) => {
          calls++;
          assert.equal(id, "chat");
          assert.equal(tool, "tot_context");
          assert.equal(args.kind, "projects");
          if (toolError) throw new Error(toolError);
          return { projects: [] };
        },
      });
      const encoded = Buffer.from(JSON.stringify({ ...claims, ...overrides })).toString(
        "base64url",
      );
      const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
      await gateway.handleMcp(
        { method: "POST", headers: { authorization: `Bearer ${encoded}.${signature}` } },
        {
          writeHead: (status) => {
            httpStatus = status;
          },
          end: (body: string) => {
            response = JSON.parse(body);
          },
        },
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "tot_context", arguments: { kind: "projects" } },
        },
      );
      assert.equal(calls, accepted ? 1 : 0, JSON.stringify(response));
      if (toolError) {
        assert.equal(response.result.isError, true);
        assert.equal(
          response.result.content[0].text,
          toolError.replace("Bearer private-credential", "[redacted]"),
        );
      } else if (accepted) {
        assert.equal(httpStatus, 200);
        assert.deepEqual(JSON.parse(response.result.content[0].text), { projects: [] });
      } else assert.ok(httpStatus === 403 || response.result.isError);
    });
});
