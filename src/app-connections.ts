import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  type Tool,
} from "@modelcontextprotocol/client";
import { appConnectionFetch, appHttpsUrl } from "./app-connection-network.ts";
import {
  appPresets,
  sessionKey,
  type AppConnectionView,
  type AppSession,
} from "./shared/app-connections.ts";
import type { Store } from "./store.ts";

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

export class AppConnections {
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
      status,
      detail,
      checkedAt: record.checkedAt,
      toolCount: status === "connected" ? record.tools.length : 0,
      grants: record.grants,
    };
  }
  async view(callbackUrl: string) {
    let sessions: AppSession[] = [],
      sessionError: string | null = null;
    try {
      sessions = await this.host.sessions();
    } catch {
      sessionError = "Agent sessions could not be verified. Refresh to grant access.";
    }
    return {
      connections: this.saved().map((row) => this.public(row)),
      presets: appPresets,
      sessions,
      sessionError,
      callbackUrl,
    };
  }
  create(input: { presetId?: string; name?: string; url?: string }) {
    const preset = appPresets.find((row) => row.id === input.presetId);
    if (input.presetId && !preset) throw new Error("Unknown app preset.");
    const url = appHttpsUrl(preset?.url ?? input.url ?? "").href;
    const name = (preset?.name ?? input.name ?? "").trim();
    if (!name || name.length > 80)
      throw new Error("Give this connection a name of 1 to 80 characters.");
    const records = this.saved();
    if (records.length >= MAX_CONNECTIONS)
      throw new Error("Remove an unused connection before adding another.");
    if (records.some((row) => row.url === url))
      throw new Error("This service is already listed. Reconnect it instead.");
    const record: SavedConnection = {
      id: randomUUID(),
      generation: randomUUID(),
      presetId: preset?.id ?? null,
      name,
      url,
      status: "disconnected",
      detail: "Ready to set up.",
      checkedAt: null,
      toolCount: 0,
      grants: [],
      tools: [],
    };
    this.host.store.set(KEY, [...records, record]);
    this.host.changed?.();
    return this.public(record);
  }
  disconnect(id: string) {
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
    const client = new Client({ name: "tot-connections", version: "1.0.0" }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(record.url), {
      authProvider: provider,
      fetch: guardedFetch,
      requestInit: { redirect: "error" },
    });
    try {
      if (record.expiresAt && record.expiresAt <= this.now()) {
        if (!record.tokens?.refresh_token) throw new SignInRequired();
        if (
          (await auth(provider, { serverUrl: record.url, fetchFn: guardedFetch })) !== "AUTHORIZED"
        )
          throw new SignInRequired();
      }
      await client.connect(transport);
      const result = await operation(client);
      this.assertCurrent(record);
      return result;
    } finally {
      await client.close().catch(() => {});
      controller.abort();
      if (this.active.get(record.id) === controller) this.active.delete(record.id);
    }
  }
  private failed(record: SavedConnection, error: unknown) {
    this.assertCurrent(record);
    const signIn =
      error instanceof UnauthorizedError ||
      error instanceof SignInRequired ||
      Boolean(record.attempt?.authorizationUrl);
    record.status = signIn ? "needs-sign-in" : "unavailable";
    record.detail = signIn
      ? record.attempt?.authorizationUrl
        ? "Finish signing in in your browser."
        : "Sign in again to continue."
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
    const current = this.require(id);
    this.active.get(id)?.abort();
    this.active.delete(id);
    const record = {
      ...current,
      generation: randomUUID(),
      status: "checking" as const,
      grants: [],
      tools: [],
    } as SavedConnection;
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
    } catch (error) {
      delete record.attempt;
      this.assertCurrent(record);
      record.status = "needs-sign-in";
      record.detail = "Sign-in could not be completed. Reconnect to try again.";
      record.tools = [];
      this.write(record);
    } finally {
      controller.abort();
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
    try {
      return await this.exchange(record, false, async (client) => {
        await assertCurrent();
        const live = this.require(record.id);
        if (!live.grants.includes(key)) throw new Error("Access to this connection was removed.");
        const result = await client.callTool({ name: tool.name, arguments: args });
        await assertCurrent();
        if (!this.require(record.id).grants.includes(key))
          throw new Error("Access to this connection was removed.");
        return result;
      });
    } catch (error) {
      this.failed(record, error);
      throw new Error(
        "The service call failed. Check its connection in Apps & connections before retrying.",
      );
    }
  }
}
