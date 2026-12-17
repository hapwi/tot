import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  Client,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
  Tool,
} from "@modelcontextprotocol/client";
import { appConnectionFetch, appHttpsUrl } from "./app-connection-network.ts";
import {
  sessionKey,
  type AppConnectionsView,
  type AppConnectionView,
  type AppSession,
} from "./shared/app-connections.ts";
import { discoverMcp, publicMcp, type HostMcp } from "./mcp-discovery.ts";
import type { Store } from "./store.ts";

type McpClientModule = typeof import("@modelcontextprotocol/client");
let mcpClient: Promise<McpClientModule> | undefined;
let unauthorizedError: McpClientModule["UnauthorizedError"] | undefined;
function loadMcpClient() {
  return (mcpClient ??= import("@modelcontextprotocol/client").then((sdk) => {
    unauthorizedError = sdk.UnauthorizedError;
    return sdk;
  }));
}

type Attempt = {
  state: string;
  owner: string;
  redirect: string;
  expiresAt: number;
  verifier?: string;
  authorizationUrl?: string;
  consumed?: boolean;
};
type SavedConnection = AppConnectionView & {
  generation: string;
  command?: string[];
  sourceId?: string;
  tokens?: StoredOAuthTokens;
  expiresAt?: number;
  client?: StoredOAuthClientInformation;
  redirectUri?: string;
  discovery?: OAuthDiscoveryState;
  attempt?: Attempt;
  tools: Tool[];
};
export type ConnectionIdentity = Pick<
  AppSession,
  "environmentId" | "threadId" | "providerInstanceId"
>;
type ConnectionHost = {
  store: Pick<Store, "get" | "set">;
  sessions: () => Promise<AppSession[]>;
  discover?: () => Promise<HostMcp[]>;
  fetch?: typeof fetch;
  now?: () => number;
  changed?: () => void;
};
const KEY = "app-connections-private-v1";
const MAX_CONNECTIONS = 32;
const TOOL_PREFIX = "app_";
class SignInRequired extends Error {}
const toolName = (id: string, name: string) =>
  `${TOOL_PREFIX}${id.replaceAll("-", "")}_${name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 10)}_${createHash("sha256").update(name).digest("hex").slice(0, 12)}`;

type LocalSession = {
  id: string;
  session: string;
  client: Client;
  ready: Promise<void>;
  users: number;
  idle?: NodeJS.Timeout;
};
export class AppConnections {
  private local = new Map<string, LocalSession>();
  private localEpoch = 0;
  private async stopLocal(id?: string, session?: string) {
    const closing: Promise<void>[] = [];
    for (const [key, entry] of this.local) {
      if ((id && entry.id !== id) || (session && entry.session !== session)) continue;
      this.local.delete(key);
      clearTimeout(entry.idle);
      closing.push(entry.client.close().catch(() => {}));
    }
    await Promise.all(closing);
  }
  close() {
    this.localEpoch++;
    for (const controller of this.active.values()) controller.abort();
    return this.stopLocal();
  }
  private async definition(id: string) {
    const found = (await (this.host.discover ?? discoverMcp)()).find((item) => item.id === id);
    if (!found || found.reason)
      throw new Error("Server settings changed. Refresh and enable the current definition.");
    return found;
  }
  private async localTransport(record: SavedConnection) {
    const { StdioClientTransport } = await import("@modelcontextprotocol/client/stdio");
    if (record.sourceId) {
      const { stdio, inherit } = await this.definition(record.sourceId);
      this.assertCurrent(record);
      if (!stdio) throw new Error("Missing local server.");
      // Resolve explicitly named host variables only when launching an enabled server.
      const env: Record<string, string> = Object.create(null);
      for (const name of inherit ?? [])
        if (process.env[name] !== undefined) env[name] = process.env[name]!;
      Object.assign(env, stdio.env);
      return new StdioClientTransport({ ...stdio, env, stderr: "ignore" });
    }
    const [command, ...args] = record.command!;
    return new StdioClientTransport({ command, args, stderr: "ignore" });
  }
  // Server-side handles (for example, an open document) belong to one exact agent session.
  private async localCall<T>(
    record: SavedConnection,
    session: string,
    operation: (client: Client) => Promise<T>,
  ) {
    const epoch = this.localEpoch;
    const { Client } = await loadMcpClient();
    this.assertCurrent(record);
    if (epoch !== this.localEpoch || !this.require(record.id).grants.includes(session))
      throw new Error("Access revoked.");
    // Read and register the slot without awaiting between the two operations.
    const key = JSON.stringify([record.id, session]);
    let entry = this.local.get(key);
    if (!entry) {
      if (this.local.size >= 32) {
        // Reuse capacity from the oldest idle session, never an in-flight call.
        const idle = [...this.local.values()].find((candidate) => candidate.users === 0);
        if (!idle) throw new Error("Too many active local MCP sessions.");
        void this.stopLocal(idle.id, idle.session);
      }
      const client = new Client({ name: "tot-connections", version: "1.0.0" });

      client.onclose = () => {
        if (this.local.get(key)?.client === client) {
          clearTimeout(this.local.get(key)?.idle);
          this.local.delete(key);
        }
      };
      const ready = this.localTransport(record).then((transport) => {
        if (
          this.local.get(key)?.client !== client ||
          !this.require(record.id).grants.includes(session)
        )
          throw new Error("Access revoked.");
        return client.connect(transport, { timeout: 15000 });
      });
      entry = { id: record.id, session, client, ready, users: 0 };
      this.local.set(key, entry);
    }
    clearTimeout(entry.idle);
    entry.users++;
    try {
      await entry.ready;
      this.assertCurrent(record);
      if (this.local.get(key) !== entry) throw new Error("The local server stopped.");
      const result = await operation(entry.client);
      this.assertCurrent(record);
      if (this.local.get(key) !== entry) throw new Error("The local server stopped.");
      return result;
    } catch (error) {
      if (this.local.get(key) === entry) await this.stopLocal(record.id, session);
      throw error;
    } finally {
      if (--entry.users === 0 && this.local.get(key) === entry) {
        this.local.delete(key);
        this.local.set(key, entry);
        entry.idle = setTimeout(() => {
          if (this.local.get(key) === entry && entry.users === 0)
            void this.stopLocal(record.id, session);
        }, 120_000).unref();
      }
    }
  }
  host: ConnectionHost;
  active = new Map<string, AbortController>();
  constructor(host: ConnectionHost) {
    this.host = host;
  }
  now() {
    return (this.host.now ?? Date.now)();
  }
  saved() {
    return this.host.store.get<SavedConnection[]>(KEY, []) ?? [];
  }
  private async fetch(input: Parameters<typeof fetch>[0], init?: RequestInit) {
    const response = await (this.host.fetch ?? appConnectionFetch)(input, init);
    // The SDK logs OAuth recovery causes. Never let vendor error descriptions reach that log.
    if (!response.ok && response.headers.get("content-type")?.includes("application/json")) {
      const value = await response
        .clone()
        .json()
        .catch(() => null);
      if (typeof value?.error === "string") {
        const known = [
          "invalid_request",
          "invalid_client",
          "invalid_grant",
          "unauthorized_client",
          "unsupported_grant_type",
          "invalid_scope",
          "access_denied",
          "server_error",
          "temporarily_unavailable",
          "invalid_token",
          "insufficient_scope",
        ];
        return new Response(
          JSON.stringify({ error: known.includes(value.error) ? value.error : "server_error" }),
          { status: response.status, headers: response.headers },
        );
      }
    }
    return response;
  }
  private write(record: SavedConnection, changeGrants = false) {
    const rows = this.saved();
    const index = rows.findIndex((row) => row.id === record.id);
    if (index < 0 || rows[index]!.generation !== record.generation)
      throw new Error("This connection attempt was cancelled or replaced.");
    if (!changeGrants) record.grants = rows[index]!.grants;
    rows[index] = record;
    this.host.store.set(KEY, rows);
    this.host.changed?.();
  }
  private require(id: string) {
    const record = this.saved().find((row) => row.id === id);
    if (!record) throw new Error("This connection no longer exists.");
    return record;
  }
  private assertCurrent(record: SavedConnection) {
    if (this.require(record.id).generation !== record.generation)
      throw new Error("This connection attempt was replaced.");
  }
  private public(record: SavedConnection): AppConnectionView {
    let { status, detail } = record;
    if (record.attempt && record.attempt.expiresAt <= this.now()) {
      status = "needs-sign-in";
      detail = "Sign-in expired. Reconnect to try again.";
    } else if (
      record.expiresAt &&
      record.expiresAt <= this.now() &&
      !record.tokens?.refresh_token
    ) {
      status = "needs-sign-in";
      detail = "Your sign-in expired. Reconnect to continue.";
    }
    return {
      id: record.id,
      presetId: record.presetId,
      name: record.name,
      url: record.url,
      ...(record.local ? { local: true } : {}),
      ...(record.source ? { source: record.source } : {}),
      toolNames: status === "connected" ? record.tools.map((t) => t.name) : [],
      status,
      detail,
      checkedAt: record.checkedAt,
      toolCount: status === "connected" ? record.tools.length : 0,
      grants: record.grants,
    };
  }
  async view(callbackUrl: string, scanHost = false): Promise<AppConnectionsView> {
    const scan = scanHost ? (this.host.discover ?? discoverMcp)() : null;
    let sessions: AppSession[] = [],
      sessionError: string | null = null;
    try {
      sessions = await this.host.sessions();
    } catch {
      sessionError = "Agent sessions could not be verified. Refresh to grant access.";
    }
    const found = await scan;
    const records = this.saved();
    const discovered = found
      ?.filter(
        (item) =>
          !records.some(
            (row) =>
              row.sourceId === item.id ||
              (item.url && row.url === item.url) ||
              (item.stdio &&
                row.command &&
                JSON.stringify(row.command) ===
                  JSON.stringify([item.stdio.command, ...item.stdio.args])),
          ),
      )
      .map(publicMcp);
    return {
      ...(discovered ? { discovered } : {}),
      connections: records.map((row) => this.public(row)),
      presets: [],
      sessions,
      sessionError,
      callbackUrl,
    };
  }
  create(
    input: { presetId?: string; name?: string; url?: string; command?: unknown },
    found?: HostMcp,
  ) {
    if (input.presetId) throw new Error("Connection shortcuts are gone. Add a service by URL.");
    const { command } = input;
    if (
      command !== undefined &&
      (input.url ||
        !Array.isArray(command) ||
        !command.length ||
        command.length > 128 ||
        command.some((a) => typeof a !== "string" || a.length > 4096 || a.includes("\0")) ||
        !command[0].trim() ||
        JSON.stringify(command).length > 16384)
    )
      throw new Error("Enter a local executable and its arguments as a JSON array.");
    const local = !!command || !!found?.stdio;
    const url = local ? "" : appHttpsUrl(input.url ?? "").href;
    const name = (input.name ?? "").trim();
    if (!name || name.length > 80)
      throw new Error("Give this connection a name of 1 to 80 characters.");
    const records = this.saved();
    if (records.length >= MAX_CONNECTIONS)
      throw new Error("Remove an unused connection before adding another.");
    if (
      records.some((row) =>
        command
          ? JSON.stringify(row.command) === JSON.stringify(command)
          : local
            ? row.sourceId === found?.id
            : row.url === url,
      )
    )
      throw new Error("This service is already listed. Reconnect it instead.");
    const record: SavedConnection = {
      id: randomUUID(),
      generation: randomUUID(),
      presetId: null,
      name,
      url,
      ...(command ? { command } : {}),
      ...(local ? { local: true } : {}),
      ...(found ? { sourceId: found.id, source: found.source } : {}),
      status: "disconnected",
      detail: local ? "Local server. Connect to run the command on this host." : "Ready to set up.",
      checkedAt: null,
      toolCount: 0,
      grants: [],
      tools: [],
    };
    this.host.store.set(KEY, [...records, record]);
    this.host.changed?.();
    return this.public(record);
  }
  async disable(id: string) {
    const current = this.require(id);
    this.active.get(id)?.abort();
    this.active.delete(id);
    const record: SavedConnection = {
      ...current,
      generation: randomUUID(),
      status: "disconnected",
      detail: "Off in Tot. Turn on to choose sessions again.",
      tools: [],
      grants: [],
      checkedAt: null,
    };
    delete record.tokens;
    delete record.attempt;
    delete record.expiresAt;
    this.host.store.set(
      KEY,
      this.saved().map((row) => (row.id === id ? record : row)),
    );
    this.host.changed?.();
    await this.stopLocal(id);
    return this.public(record);
  }
  disconnect(id: string) {
    void this.stopLocal(id);
    this.active.get(id)?.abort();
    this.active.delete(id);
    this.host.store.set(
      KEY,
      this.saved().filter((row) => row.id !== id),
    );
    this.host.changed?.();
    return { disconnected: true };
  }
  async grant(id: string, identity: ConnectionIdentity, allowed: boolean) {
    const record = this.require(id);
    const key = sessionKey(identity);
    if (allowed) {
      const session = (await this.host.sessions()).find((row) => sessionKey(row) === key);
      if (!session?.supported)
        throw new Error(session?.reason ?? "This exact agent session is not available.");
      this.assertCurrent(record);
      if (this.public(record).status !== "connected")
        throw new Error("Connect and validate this service before granting access.");
    }
    const current = this.require(id);
    current.grants = [
      ...new Set([...current.grants.filter((value) => value !== key), ...(allowed ? [key] : [])]),
    ];
    this.write(current, true);
    if (!allowed && current.local) await this.stopLocal(id, key);
    return this.public(current);
  }
  private provider(record: SavedConnection, interactive: boolean): OAuthClientProvider {
    const attempt = record.attempt;
    const persist = () => this.write(record);
    return {
      redirectUrl: attempt?.redirect ?? record.redirectUri,
      clientMetadata: {
        client_name: "Tot",
        redirect_uris: [attempt?.redirect ?? record.redirectUri ?? ""],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: record.client?.client_secret ? "client_secret_post" : "none",
      },
      state: () => {
        if (!attempt || !interactive) throw new SignInRequired();
        return attempt.state;
      },
      clientInformation: () => record.client,
      saveClientInformation: (client) => {
        record.client = client;
        persist();
      },
      tokens: () => record.tokens,
      saveTokens: (tokens) => {
        record.tokens = tokens;
        record.expiresAt =
          tokens.expires_in !== undefined ? this.now() + tokens.expires_in * 1000 : undefined;
        persist();
      },
      saveCodeVerifier: (verifier) => {
        if (!attempt || !interactive) throw new SignInRequired();
        attempt.verifier = verifier;
        persist();
      },
      codeVerifier: () => {
        if (!attempt?.verifier) throw new Error("Sign-in expired. Reconnect to continue.");
        return attempt.verifier;
      },
      redirectToAuthorization: (url) => {
        if (!attempt || !interactive) throw new SignInRequired();
        appHttpsUrl(url.href);
        attempt.authorizationUrl = url.href;
        record.status = "needs-sign-in";
        record.detail = "Finish signing in in your browser.";
        persist();
      },
      discoveryState: () => record.discovery,
      saveDiscoveryState: (discovery) => {
        record.discovery = discovery;
        persist();
      },
      invalidateCredentials: (scope) => {
        if (scope === "all" || scope === "tokens") {
          delete record.tokens;
          delete record.expiresAt;
        }
        if (scope === "all" || scope === "client") delete record.client;
        if (scope === "all" || scope === "discovery") delete record.discovery;
        if ((scope === "all" || scope === "verifier") && attempt) delete attempt.verifier;
        persist();
      },
    };
  }
  private async exchange<T>(
    record: SavedConnection,
    interactive: boolean,
    operation: (client: Client) => Promise<T>,
  ) {
    this.assertCurrent(record);
    if (this.active.has(record.id))
      throw new Error("This connection is busy. Wait for its current operation.");
    const controller = new AbortController();
    this.active.set(record.id, controller);
    const provider = this.provider(record, interactive);
    const guardedFetch: typeof fetch = (input, init) =>
      this.fetch(input, {
        ...init,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30_000),
          ...(init?.signal ? [init.signal] : []),
        ]),
      });
    let client: Client | undefined;
    try {
      const { Client, StreamableHTTPClientTransport, auth } = await loadMcpClient();
      controller.signal.throwIfAborted();
      this.assertCurrent(record);
      const connected = new Client({ name: "tot-connections", version: "1.0.0" }, { capabilities: {} });
      client = connected;
      const transport = record.local
        ? await this.localTransport(record)
        : new StreamableHTTPClientTransport(new URL(record.url), {
            authProvider: provider,
            fetch: guardedFetch,
            requestInit: { redirect: "error" },
          });
      if (record.expiresAt && record.expiresAt <= this.now()) {
        if (!record.tokens?.refresh_token) throw new SignInRequired();
        if (
          (await auth(provider, { serverUrl: record.url, fetchFn: guardedFetch })) !== "AUTHORIZED"
        )
          throw new SignInRequired();
      }
      controller.signal.throwIfAborted();
      controller.signal.addEventListener("abort", () => void connected.close().catch(() => {}), {
        once: true,
      });
      await connected.connect(transport, { timeout: 15000, signal: controller.signal });
      const result = await operation(connected);
      this.assertCurrent(record);
      return result;
    } finally {
      await client?.close().catch(() => {});
      if (this.active.get(record.id) === controller) this.active.delete(record.id);
    }
  }
  private failed(record: SavedConnection, error: unknown) {
    this.assertCurrent(record);
    const signIn =
      (unauthorizedError !== undefined && error instanceof unauthorizedError) ||
      error instanceof SignInRequired ||
      Boolean(record.attempt?.authorizationUrl);
    record.status = signIn ? "needs-sign-in" : "unavailable";
    record.detail = signIn
      ? record.attempt?.authorizationUrl
        ? "Finish signing in in your browser."
        : "Sign in again to continue."
      : record.sourceId &&
          error instanceof Error &&
          error.message.startsWith("Server settings changed")
        ? error.message
        : record.local
          ? "Couldn’t start the local MCP server. Check the executable, arguments and installed dependencies."
          : "The service could not be validated. Check its address or OAuth app settings and reconnect.";
    record.tools = [];
    this.write(record);
  }
  private async validate(record: SavedConnection, interactive: boolean) {
    try {
      const tools = await this.exchange(record, interactive, async (client) => {
        const tools: Tool[] = [];
        let cursor: string | undefined;
        const cursors = new Set<string>();
        do {
          const page = await client.listTools(cursor ? { cursor } : {});
          tools.push(...page.tools);
          cursor = page.nextCursor;
          if (tools.length > 500 || (cursor && cursors.has(cursor)))
            throw new Error("Service tool catalog exceeds supported limits.");
          if (cursor) cursors.add(cursor);
        } while (cursor);
        if (new Set(tools.map((tool) => toolName(record.id, tool.name))).size !== tools.length)
          throw new Error("The service advertised conflicting tool names.");
        return tools;
      });
      record.tools = tools;
      record.status = "connected";
      record.detail = tools.length
        ? "Validated and ready for the agent sessions you choose."
        : "Connected. This service did not advertise tools.";
      record.checkedAt = this.now();
      delete record.attempt;
      this.write(record);
    } catch (error) {
      this.failed(record, error);
    }
  }
  async connect(
    id: string,
    context: { owner: string; redirect: string; clientId?: string; clientSecret?: string },
  ) {
    if (id.startsWith("found-")) {
      if (context.owner !== "host")
        throw new Error("Enable discovered servers from the host desktop.");
      const found = await this.definition(id);
      id = this.create({ name: found.name, url: found.url }, found).id;
    }
    const current = this.require(id);
    if (current.local && context.owner !== "host")
      throw new Error("Start local commands from the host desktop.");
    this.active.get(id)?.abort();
    this.active.delete(id);
    const record = {
      ...current,
      generation: randomUUID(),
      status: "checking" as const,
      grants: [],
      tools: [],
    } as SavedConnection;
    if (record.local) {
      void this.stopLocal(id);
      this.host.store.set(
        KEY,
        this.saved().map((row) => (row.id === id ? record : row)),
      );
      await this.validate(record, false);
      return { connection: this.public(record), authorizationUrl: null };
    }
    const redirect = new URL(context.redirect);
    if (
      (redirect.protocol !== "https:" &&
        !(
          redirect.protocol === "http:" && ["127.0.0.1", "localhost"].includes(redirect.hostname)
        )) ||
      redirect.pathname !== "/oauth/apps/callback" ||
      redirect.search ||
      redirect.hash ||
      redirect.username ||
      redirect.password
    )
      throw new Error("Use the approved Tot origin for sign-in.");
    if ((context.clientId?.length ?? 0) > 2048 || (context.clientSecret?.length ?? 0) > 4096)
      throw new Error("OAuth app credentials are too long.");
    record.attempt = {
      state: randomBytes(32).toString("base64url"),
      owner: context.owner,
      redirect: redirect.href,
      expiresAt: this.now() + 10 * 60_000,
    };
    if (context.clientId)
      record.client = {
        client_id: context.clientId,
        ...(context.clientSecret ? { client_secret: context.clientSecret } : {}),
        redirect_uris: [redirect.href],
      };
    else if (record.redirectUri !== redirect.href) {
      delete record.client;
      delete record.discovery;
    }
    record.redirectUri = redirect.href;
    const rows = this.saved().map((row) => (row.id === id ? record : row));
    this.host.store.set(KEY, rows);
    await this.validate(record, true);
    return {
      connection: this.public(record),
      authorizationUrl: record.attempt?.authorizationUrl ?? null,
    };
  }
  async callback(
    input: { state: string; code?: string; error?: string; iss?: string },
    owner: string,
    redirect: string,
  ) {
    const record = this.saved().find((row) => row.attempt?.state === input.state);
    const attempt = record?.attempt;
    if (
      !record ||
      !attempt ||
      attempt.consumed ||
      attempt.expiresAt <= this.now() ||
      attempt.owner !== owner ||
      attempt.redirect !== redirect
    )
      throw new Error(
        "This sign-in expired or belongs to another Tot device. Reconnect from Settings.",
      );
    attempt.consumed = true;
    this.write(record);
    if (input.error || !input.code || input.code.length > 4096) {
      delete record.attempt;
      record.status = "needs-sign-in";
      record.detail = "Sign-in was cancelled. Reconnect when ready.";
      this.write(record);
      return this.public(record);
    }
    const provider = this.provider(record, true);
    const controller = new AbortController();
    if (this.active.has(record.id)) throw new Error("This connection is busy.");
    this.active.set(record.id, controller);
    try {
      const generation = record.generation;
      const fetchFn: typeof fetch = async (url, init) => {
        const response = await this.fetch(url, {
          ...init,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        });
        if (this.require(record.id).generation !== generation)
          throw new Error("Sign-in was cancelled.");
        return response;
      };
      const { auth } = await loadMcpClient();
      controller.signal.throwIfAborted();
      this.assertCurrent(record);
      if (
        (await auth(provider, {
          serverUrl: record.url,
          authorizationCode: input.code,
          iss: input.iss,
          fetchFn,
        })) !== "AUTHORIZED"
      )
        throw new SignInRequired();
      if (this.active.get(record.id) === controller) this.active.delete(record.id);
      await this.validate(record, false);
    } catch {
      delete record.attempt;
      this.assertCurrent(record);
      record.status = "needs-sign-in";
      record.detail = "Sign-in could not be completed. Reconnect to try again.";
      record.tools = [];
      this.write(record);
    } finally {
      if (this.active.get(record.id) === controller) this.active.delete(record.id);
    }
    return this.public(record);
  }
  tools(identity: ConnectionIdentity) {
    const key = sessionKey(identity);
    return this.saved()
      .filter((row) => this.public(row).status === "connected" && row.grants.includes(key))
      .flatMap((row) =>
        row.tools.map((tool) => ({
          ...tool,
          name: toolName(row.id, tool.name),
          description: `${row.name}. ${tool.description ?? tool.name}`,
        })),
      );
  }
  async call(
    identity: ConnectionIdentity,
    name: string,
    args: Record<string, unknown>,
    assertCurrent: () => void | Promise<void>,
  ) {
    const key = sessionKey(identity);
    const record = this.saved().find(
      (row) =>
        row.grants.includes(key) && row.tools.some((tool) => toolName(row.id, tool.name) === name),
    );
    if (!record || this.public(record).status !== "connected")
      throw new Error(
        "This service is disconnected or is not granted to this exact agent session.",
      );
    const tool = record.tools.find((tool) => toolName(record.id, tool.name) === name)!;
    await assertCurrent();
    const invoke = async (client: Client) => {
      await assertCurrent();
      const live = this.require(record.id);
      if (!live.grants.includes(key)) throw new Error("Access to this connection was removed.");
      const result = await client.callTool({ name: tool.name, arguments: args });
      await assertCurrent();
      if (!this.require(record.id).grants.includes(key))
        throw new Error("Access to this connection was removed.");
      return result;
    };
    try {
      return record.local
        ? await this.localCall(record, key, invoke)
        : await this.exchange(record, false, invoke);
    } catch (error) {
      if (!record.local) this.failed(record, error);
      throw new Error(
        "The service call failed. Check its connection in Apps & connections before retrying.",
      );
    }
  }
}
