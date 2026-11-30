// @effect-diagnostics nodeBuiltinImport:off - reads the host secret file and signs session claims with HMAC, which Effect's Crypto does not provide.
import { isManagedWorkspace } from "../../../shared/src/totManagedWorkspace.ts";
import { sealWorkspaceCredential } from "../../../shared/src/totWorkspaceCredential.ts";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { isTotConversationThread } from "./runtimeInstructions.ts";
import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import type { McpProviderSessionConfig } from "./mcpSession.ts";

export class McpProviderSessions extends Context.Service<
  McpProviderSessions,
  {
    readonly set: (config: McpProviderSessionConfig, runtimeProviderSessionId?: string, workspace?: string | null) => Effect.Effect<void>;
    readonly read: (threadId: ThreadId) => Effect.Effect<McpProviderSessionConfig | undefined>;
    readonly clear: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("@t3tools/provider-core/server/McpProviderSessions") {}

const make = Effect.gen(function* () {
  const sessions = yield* Ref.make(new Map<ThreadId, McpProviderSessionConfig>());
  return McpProviderSessions.of({
    set: (config, runtimeProviderSessionId, workspace) =>
      Ref.update(sessions, (current) => {
        const conversation = isTotConversationThread(config.threadId, workspace);
        const endpoint = process.env.TOT_CHAT_GATEWAY_URL;
        if (!endpoint && !conversation) return new Map(current).set(config.threadId, config);
        const secretFile = process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
        if (!endpoint || !secretFile) throw new Error("Tot Chat requires its own scoped tool gateway.");
        let url: URL;
        try { url = new URL(endpoint); }
        catch (cause) { throw new Error("Invalid Tot Chat tool gateway URL.", { cause }); }
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/chat/mcp" || url.search || url.hash || url.username || url.password) throw new Error("Invalid Tot Chat tool gateway.");
        const secret = readFileSync(secretFile, "utf8").trim();
        if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error("Invalid Tot Chat gateway key.");
        if (!runtimeProviderSessionId) throw new Error("Tot Chat requires its exact runtime provider session.");
        if (!conversation) url.pathname = "/chat/apps-mcp";
        const nativeAuthorizationHeader = config.nativeAuthorizationHeader ?? config.authorizationHeader;
        const gatewayCredential = isManagedWorkspace(workspace,secretFile) ? {sealedWorkspaceCredential:sealWorkspaceCredential(secret,nativeAuthorizationHeader)} : {nativeAuthorizationHeader};
        const claims = Buffer.from(JSON.stringify({ ...(!conversation ? { kind: "project-apps" } : {}), environmentId: config.environmentId, threadId: config.threadId, mcpCredentialId: config.providerSessionId, ...gatewayCredential, runtimeProviderSessionId, providerInstanceId: config.providerInstanceId })).toString("base64url");
        const signature = createHmac("sha256", secret).update(claims).digest("base64url");
        return new Map(current).set(config.threadId, { ...config, serverName: "tot", nativeAuthorizationHeader, endpoint: url.href, authorizationHeader: `Bearer ${claims}.${signature}` });
      }),
    read: (threadId) => Ref.get(sessions).pipe(Effect.map((current) => current.get(threadId))),
    clear: (threadId) =>
      Ref.update(sessions, (current) => {
        const next = new Map(current);
        next.delete(threadId);
        return next;
      }),
  });
});

export const layer = Layer.effect(McpProviderSessions, make);
