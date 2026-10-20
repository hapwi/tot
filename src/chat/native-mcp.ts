import type { T3ChatCoordinator } from "./coordinator.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { Store } from "../store.ts";
import { isRecord } from "../shared/json.ts";
import { T3 } from "../t3.ts";

// These tools act on Tot Code's own conversation and collaborative browser.
// Project/thread operations continue through the separate regular-T3 connection.
export const isNativeUiTool = (name: string) => /^(preview_|html_)/.test(name);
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
        "The native UI tool connection is unavailable. Start a new Tot turn after updating its backend.",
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
          throw new Error("Native UI credentials cannot change T3 pairing state.");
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
      throw new Error("Tot Code did not advertise its native UI tools.");
    return result.tools.filter((tool) => isNativeUiTool(tool.name));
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
      throw new Error("Tot Code does not advertise this UI tool for the current provider session.");
    authority.assertCurrent();
    return this.client(claims).rpc("tools/call", { name, arguments: args }, 60000);
  }
}
