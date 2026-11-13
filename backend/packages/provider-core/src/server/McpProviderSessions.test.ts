// @effect-diagnostics nodeBuiltinImport:off
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { McpProviderSessions, layer } from "./McpProviderSessions.ts";
import type { McpProviderSessionConfig } from "./mcpSession.ts";

const config: McpProviderSessionConfig = {
  environmentId: EnvironmentId.make("tot-environment"),
  threadId: ThreadId.make("tot-persona:fixture"),
  providerSessionId: "mcp-credential",
  providerInstanceId: ProviderInstanceId.make("codex"),
  endpoint: "http://127.0.0.1:4319/mcp",
  authorizationHeader: "Bearer native-credential",
  browserToolsAvailable: true,
};

const bind = (input = config) => Effect.runPromise(Effect.gen(function* () {
  const sessions = yield* McpProviderSessions;
  yield* sessions.set(input, "exact-provider-session");
  return yield* sessions.read(input.threadId);
}).pipe(Effect.provide(layer)));

afterEach(() => vi.unstubAllEnvs());

describe("Tot gateway identity", () => {
  it("sets the Tot identity only after binding a validated, signed gateway", async () => {
    const directory = mkdtempSync(join(tmpdir(), "tot-gateway-identity-"));
    try {
      const file = join(directory, "key");
      writeFileSync(file, "a".repeat(43));
      vi.stubEnv("TOT_CHAT_GATEWAY_URL", "http://127.0.0.1:4617/chat/mcp");
      vi.stubEnv("TOT_CHAT_GATEWAY_SECRET_FILE", file);
      const session = await bind();
      expect(session?.serverName).toBe("tot");
      expect(session?.nativeAuthorizationHeader).toBe(config.authorizationHeader);
      expect(session?.endpoint).toBe("http://127.0.0.1:4617/chat/mcp");
      expect(session?.authorizationHeader).toMatch(/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
      const project = await bind({ ...config, threadId: ThreadId.make("project-worker") });
      expect(project?.serverName).toBe("tot");
      expect(project?.endpoint).toBe("http://127.0.0.1:4617/chat/apps-mcp");
      vi.stubEnv("TOT_CHAT_GATEWAY_URL", "https://elsewhere.example/chat/mcp");
      await expect(bind()).rejects.toThrow("Invalid Tot Chat tool gateway");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps external sessions unchanged and refuses an unconfigured Tot persona", async () => {
    vi.stubEnv("TOT_CHAT_GATEWAY_URL", "");
    vi.stubEnv("TOT_CHAT_GATEWAY_SECRET_FILE", "");
    const external = { ...config, threadId: ThreadId.make("external-thread") };
    expect(await bind(external)).toEqual(external);
    await expect(bind()).rejects.toThrow("Tot Chat requires its own scoped tool gateway");
  });
});
