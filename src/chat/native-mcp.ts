import type { T3ChatCoordinator } from "./coordinator.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { Store } from "../store.ts";
import { isRecord } from "../shared/json.ts";
import { T3 } from "../t3.ts";

// Native tool names belong to Tot's own V2 backend. Explicit worker_ aliases
// keep regular-T3 project operations on their existing authority path.
export const isNativeUiTool = (name: string) => /^(preview_|html_)/.test(name);
const nativeTimeout = (args: Record<string, unknown>) =>
  typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) && args.timeoutMs >= 0
    ? Math.max(60000, Math.min(args.timeoutMs, 3600000) + 10000)
    : 60000;

export class NativeMcp {
  chat: T3ChatCoordinator;
  clients = new Map<string, T3>();

  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
    this.clients = new Map();
  }
  client(claims: unknown): Pick<T3, "rpc"> {
    const runtime = this.chat.rpc.runtime();
    if (
      !isRecord(claims) ||
      typeof claims.mcpCredentialId !== "string" ||
      !claims.mcpCredentialId ||
      typeof claims.nativeAuthorizationHeader !== "string" ||
      claims.environmentId !== runtime.environmentId ||
      !/^Bearer \S{16,4096}$/.test(claims.nativeAuthorizationHeader ?? "")
    )
      throw new Error(
        "The native tool connection is unavailable. Start a new Tot turn after updating its backend.",
      );
    const key = claims.mcpCredentialId;
    let client = this.clients.get(key);
    if (!client) {
      const connection = {
        endpoint: runtime.endpoint,
        environmentId: runtime.environmentId,
        credentialId: key,
        token: claims.nativeAuthorizationHeader.slice(7),
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
      const get = ((name: string, fallback: unknown = null) =>
        name === "connection" ? connection : fallback) as Store["get"];
      client = new T3({
        get,
        set() {
          throw new Error("Native credentials cannot change T3 pairing state.");
        },
      });
      if (this.clients.size >= 4) this.clients.delete(this.clients.keys().next().value!);
      this.clients.set(key, client);
    }
    return client;
  }
  async tools(claims: unknown) {
    if (!isRecord(claims) || !claims.nativeAuthorizationHeader) return [];
    const result = await this.client(claims).rpc("tools/list", {}, 10000);
    if (!Array.isArray(result.tools))
      throw new Error("Tot Code did not advertise its native tools.");
    return result.tools;
  }
  /** Children retain their native credential and can never borrow Tot's persistent head-developer tools. */
  async childScope(claims: unknown, requireActive: boolean) {
    const session = this.chat.requireSession();
    if (
      !isRecord(claims) ||
      claims.environmentId !== session.environmentId ||
      typeof claims.threadId !== "string" ||
      claims.threadId === session.threadId
    )
      throw new Error("This is not a Tot child tool session.");
    const projection = await this.chat.rpc.request("orchestration.getThreadProjection", {
      threadId: claims.threadId,
    });
    if (projection.thread.id !== claims.threadId)
      throw new Error("The child conversation identity changed.");
    let thread = projection.thread;
    const seen = new Set<string>();
    while (thread.id !== session.threadId) {
      if (
        seen.size >= 16 ||
        seen.has(thread.id) ||
        thread.lineage.relationshipToParent !== "subagent" ||
        !thread.lineage.parentThreadId
      )
        throw new Error("This tool session is not a descendant of Tot's conversation.");
      seen.add(thread.id);
      const parentId = thread.lineage.parentThreadId;
      thread = (
        await this.chat.rpc.request("orchestration.getThreadProjection", { threadId: parentId })
      ).thread;
      if (thread.id !== parentId) throw new Error("The child ancestry identity changed.");
    }
    if (requireActive) {
      if (
        typeof claims.providerInstanceId !== "string" ||
        !claims.providerInstanceId ||
        typeof claims.runtimeProviderSessionId !== "string" ||
        !claims.runtimeProviderSessionId
      )
        throw new Error("The child provider session identity is missing.");
      const live = projection.runs.some((run) => {
        const provider = projection.providerThreads.find(
          (item) => item.id === run.providerThreadId,
        );
        return (
          ["preparing", "queued", "starting", "running", "waiting"].includes(run.status) &&
          provider?.providerInstanceId === claims.providerInstanceId &&
          provider?.providerSessionId === claims.runtimeProviderSessionId
        );
      });
      if (!live) throw new Error("The child provider session is no longer active.");
    }
    return projection;
  }
  async childCall(claims: unknown, name: string, args: Record<string, unknown>) {
    await this.childScope(claims, true);
    if (!(await this.tools(claims)).some((tool) => tool.name === name))
      throw new Error("This child session does not advertise that native tool.");
    return this.client(claims).rpc("tools/call", { name, arguments: args }, nativeTimeout(args));
  }
  async call(
    binding: CoordinatorBinding,
    claims: unknown,
    name: string,
    args: Record<string, unknown>,
  ) {
    if (this.chat.store?.get(`report-only:${binding.sourceWorkId}`))
      throw new Error("This pending report permits visible delivery only.");
    const authority = this.chat.source(binding);
    await authority.verify();
    if (!(await this.tools(claims)).some((tool) => tool.name === name))
      throw new Error(
        "Tot Code does not advertise this native tool for the current provider session.",
      );
    authority.assertCurrent();
    return this.client(claims).rpc("tools/call", { name, arguments: args }, nativeTimeout(args));
  }
}
