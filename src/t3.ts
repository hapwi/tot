import { timeHandoffRpc } from "./handoff-timing.ts";
import { isRecord } from "./shared/json.ts";
import type { Connections } from "./connections.ts";
import type { EnvironmentDescriptor, OAuthMetadata } from "./shared/settings.ts";
import { REMOTE_SLOT, validateRemoteEndpoint } from "./shared/environments.ts";
import type { T3ToolName, T3ToolInput, T3ToolOutput } from "./shared/t3-contracts.ts";
import { randomBytes, createHash } from "node:crypto";
import { version } from "./version.ts";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { Store } from "./store.ts";

export const nonce = () => randomBytes(32).toString("base64url");
export function localExecutables(env = process.env) {
  return (
    [
      ["T3 Code", ["t3", "t3code"]],
      ["Codex", ["codex"]],
      ["Claude", ["claude"]],
      ["Grok", ["grok"]],
      ["Cursor", ["cursor-agent", "cursor"]],
    ] as const
  ).map(([name, commands]) => {
    const installed = commands.some((command: string) =>
      (env.PATH ?? "").split(delimiter).some((path) => {
        try {
          accessSync(join(path, command), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
    );
    return { name, installed, configured: "unknown", authenticated: "unknown" };
  });
}

export function validateEndpoint(
  input: string | URL,
  allowedPublicEndpoint = process.env.TOT_T3_PUBLIC_ENDPOINT,
) {
  const url = new URL(input);
  if (
    allowedPublicEndpoint &&
    url.origin === allowedPublicEndpoint &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    ["/", "/mcp"].includes(url.pathname)
  )
    return url.origin;
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", "/mcp"].includes(url.pathname)
  ) {
    throw new Error(
      "Use the loopback HTTP T3 MCP address on the host, or approve your exact HTTPS T3 address from Tot on its host computer.",
    );
  }
  return url.origin;
}

type OptionalToolName = {
  [K in T3ToolName]: {} extends T3ToolInput<K> ? K : never;
}[T3ToolName];
interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}
interface McpResult {
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string; data?: string; mimeType?: string }[];
  tools?: McpTool[];
  nextCursor?: string;
  isError?: boolean;
}
/** Fetch one credential's entire MCP catalog. A failed page never yields a partial list. */
export async function listMcpTools(client: Pick<T3, "rpc">): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.rpc("tools/list", cursor ? { cursor } : {}, 10000);
    if (!Array.isArray(page.tools)) throw new Error("T3 did not advertise its MCP tools.");
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor != null) {
      if (typeof cursor !== "string" || !cursor || seen.has(cursor))
        throw new Error("T3 returned an invalid or repeated tool catalog cursor.");
      seen.add(cursor);
    }
  } while (cursor);
  return tools;
}
interface RpcEnvelope {
  id?: string | number;
  result?: McpResult;
  error?: { message?: string; code?: number };
}
function rpcEnvelope(value: unknown): RpcEnvelope {
  if (!isRecord(value)) throw new Error("T3 returned an invalid MCP response.");
  return value as RpcEnvelope;
}
export class T3Error extends Error {
  nonAccepted?: boolean;
  rpcCode?: number;
  toolCode?: string;
}
export class InterruptedRpc extends Error {}
export class TotProjectBackendUnavailable extends InterruptedRpc {}

export class T3 {
  readonly role: string;
  /** Set for an additional worker environment: the one HTTPS origin the host authorized for it. */
  readonly authorizedEndpoint: string | null;
  readonly connectionKey: "connection" | "connection:managed" | `connection:env-${string}`;
  readonly discoveryKey: "discovery" | "discovery:managed" | `discovery:env-${string}`;
  readonly pendingAuthKey: "pendingAuth" | "pendingAuth:managed" | `pendingAuth:env-${string}`;
  readonly selectionKey: "selection" | "selection:managed";
  readonly store: Pick<Store, "get" | "set">;
  readonly fetch: typeof fetch;
  serial: number;
  initializing: Promise<McpResult> | null;
  recovering?: Promise<McpResult> | null;
  sessionId: string | null;
  credentialId: string | null;
  verifiedAt: number;
  reads: Map<string, Promise<unknown>>;
  roles?: Connections;
  readonly authorizationScopes?: readonly string[];
  readonly clientName?: string;
  constructor(
    store: Pick<Store, "get" | "set">,
    {
      fetchImpl = fetch,
      role = "worker",
      authorizedEndpoint = null,
      authorizationScopes,
      clientName,
    }: {
      fetchImpl?: typeof fetch;
      role?: string;
      authorizedEndpoint?: string | null;
      authorizationScopes?: readonly string[];
      clientName?: string;
    } = {},
  ) {
    const remote = REMOTE_SLOT.test(role);
    if (!["worker", "managed"].includes(role) && !remote)
      throw new Error("Unknown T3 connection role.");
    if (remote !== Boolean(authorizedEndpoint))
      throw new Error("A worker environment needs its authorized endpoint.");
    this.role = role;
    this.authorizationScopes = authorizationScopes;
    this.clientName = clientName;
    this.authorizedEndpoint = authorizedEndpoint;
    this.connectionKey = remote
      ? (`connection:${role}` as `connection:env-${string}`)
      : role === "worker"
        ? "connection"
        : "connection:managed";
    this.discoveryKey = remote
      ? (`discovery:${role}` as `discovery:env-${string}`)
      : role === "worker"
        ? "discovery"
        : "discovery:managed";
    this.pendingAuthKey = remote
      ? (`pendingAuth:${role}` as `pendingAuth:env-${string}`)
      : role === "worker"
        ? "pendingAuth"
        : "pendingAuth:managed";
    this.selectionKey = role === "managed" ? "selection:managed" : "selection";
    this.store = store;
    this.fetch = fetchImpl;
    this.serial = 0;
    this.initializing = null;
    this.sessionId = null;
    this.credentialId = null;
    this.verifiedAt = 0;
    this.reads = new Map();
  }
  connection() {
    return this.store.get(this.connectionKey);
  }
  catalog() {
    return this.store.get(this.discoveryKey);
  }
  async http<T extends object = Record<string, unknown>>(
    endpoint: string | URL | undefined,
    path: string | URL,
    options: RequestInit & { timeout?: number } = {},
  ): Promise<T> {
    const connection = this.connection();
    const owned = connection?.owner === "tot" && connection.endpoint === String(endpoint);
    let response;
    try {
      response = await this.fetch(new URL(path, endpoint), {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(options.timeout ?? 15000),
      });
    } catch (cause) {
      if (owned)
        throw new TotProjectBackendUnavailable(
          "Tot’s project backend did not answer. Check Tot on the host and try again.",
          { cause },
        );
      throw new Error(
        "T3 did not answer. Check that T3 Code is running and the local server address is correct.",
        { cause },
      );
    }
    const value: unknown = await response.json().catch(() => null);
    const data = isRecord(value) ? value : null;
    if (!response.ok) {
      if (response.status === 401 || response.status === 403)
        throw new Error(
          owned
            ? "Tot’s project backend did not authorize this request. Check Tot on the host."
            : "T3 authorization expired, was revoked, or does not allow this action. Reconnect in settings.",
        );
      throw new Error(
        `T3 refused the request (${response.status}): ${data?.error_description ?? data?.message ?? data?.error ?? "unsupported response"}`,
      );
    }
    if (!data) throw new Error("This address did not return a T3 API response.");
    return data as T;
  }
  remoteEndpoint(input: string | URL) {
    const endpoint = validateRemoteEndpoint(input);
    if (endpoint !== this.authorizedEndpoint)
      throw new Error("Use the address you authorized for this worker environment.");
    return endpoint;
  }
  async descriptor(endpoint: string) {
    const d = await this.http<EnvironmentDescriptor>(endpoint, "/.well-known/t3/environment");
    if (!d.environmentId || d.orchestrationProtocolVersion !== 2)
      throw new Error("Tot requires a T3 environment with Orchestrator V2.");
    return d;
  }
  async beginAuth(
    input: string,
    redirectUri: string,
    approvedPublicEndpoint = process.env.TOT_T3_PUBLIC_ENDPOINT,
  ) {
    const endpoint = this.authorizedEndpoint
      ? this.remoteEndpoint(input)
      : validateEndpoint(input, approvedPublicEndpoint);
    const [descriptor, metadata] = await Promise.all([
      this.descriptor(endpoint),
      this.http<OAuthMetadata>(endpoint, "/.well-known/oauth-authorization-server"),
    ]);
    const old = this.connection();
    if (old && old.environmentId !== descriptor.environmentId)
      throw new Error(
        "This connection belongs to another T3 environment. Its saved work was preserved.",
      );
    this.roles?.assertDistinctEnvironment(this, descriptor.environmentId);
    const managed = this.store.get<{
      endpoint: string;
      environmentId: string;
      version: string;
    }>("managed-runtime");
    if (
      this.role === "managed" &&
      (!managed ||
        managed.endpoint !== endpoint ||
        managed.environmentId !== descriptor.environmentId ||
        managed.version !== descriptor.serverVersion)
    )
      throw new Error("Authorize only the verified Tot-managed coordinator runtime.");
    // Do not follow an environment's discovery to a different service.
    for (const key of [
      "issuer",
      "registration_endpoint",
      "authorization_endpoint",
      "token_endpoint",
    ] as const) {
      if (new URL(metadata[key]).origin !== endpoint)
        throw new Error("T3 OAuth metadata points outside the selected local environment.");
    }
    const registration = await this.http<{ client_id: string }>(
      endpoint,
      new URL(metadata.registration_endpoint).pathname,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name:
            this.clientName ??
            (this.role === "managed"
              ? "Tot managed coordinator"
              : this.authorizedEndpoint
                ? "Tot worker environment"
                : "Tot project workers"),
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
        }),
      },
    );
    const verifier = nonce();
    const pending = {
      endpoint,
      descriptor,
      metadata,
      clientId: registration.client_id,
      redirectUri,
      verifier,
      state: nonce(),
      createdAt: Date.now(),
    };
    this.store.set(this.pendingAuthKey, pending);
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: pending.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: pending.state,
      resource: `${endpoint}/mcp`,
      ...(this.authorizationScopes ? { scope: this.authorizationScopes.join(" ") } : {}),
    }).toString();
    return { url: url.href };
  }
  async finishAuth(query: URLSearchParams) {
    const p = this.store.get(this.pendingAuthKey);
    if (!p || query.get("state") !== p.state || Date.now() - p.createdAt > 600000)
      throw new Error("This connection request expired. Start again in Tot.");
    if (query.get("iss") !== p.metadata.issuer)
      throw new Error("T3 authorization issuer did not match.");
    if (query.get("error"))
      throw new Error("T3 connection was declined. You can connect again from Tot.");
    const code = query.get("code");
    if (!code) throw new Error("T3 did not return an authorization code.");
    const [token, descriptor] = await Promise.all([
      this.http<{ access_token: string; expires_in: number; scope: string }>(
        p.endpoint,
        new URL(p.metadata.token_endpoint).pathname,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            client_id: p.clientId,
            redirect_uri: p.redirectUri,
            code_verifier: p.verifier,
            resource: `${p.endpoint}/mcp`,
          }).toString(),
        },
      ),
      this.descriptor(p.endpoint),
    ]);
    if (descriptor.environmentId !== p.descriptor.environmentId)
      throw new Error("The T3 environment changed during connection.");
    if (this.authorizationScopes) {
      const granted = token.scope.split(/\s+/).filter(Boolean);
      const grantedScopes = new Set(granted);
      const allowedScopes = new Set(this.authorizationScopes);
      if (
        granted.some((scope) => !allowedScopes.has(scope)) ||
        this.authorizationScopes.some((scope) => !grantedScopes.has(scope))
      )
        throw new Error(
          "Choose read-only access on the T3 Code approval page for project import, then retry.",
        );
    }
    if (this.authorizedEndpoint && p.endpoint !== this.authorizedEndpoint)
      throw new Error("This worker environment is no longer authorized for that address.");
    this.roles?.assertDistinctEnvironment(this, descriptor.environmentId);
    const old = this.connection();
    if (old && old.environmentId !== descriptor.environmentId)
      throw new Error(
        "This Tot store is bound to another T3 environment. Use a separate TOT_DATA_DIR.",
      );
    this.store.set(this.connectionKey, {
      endpoint: p.endpoint,
      token: token.access_token,
      expiresAt: Date.now() + token.expires_in * 1000,
      scope: token.scope,
      credentialId: nonce(),
      environmentId: descriptor.environmentId,
      version: descriptor.serverVersion,
      label: descriptor.label,
    });
    this.store.set(this.pendingAuthKey, null);
  }
  async rpc(method: string, params = {}, timeout = 20000) {
    const c = this.connection();
    if (!c) throw new Error("Connect T3 Code to continue.");
    if (c.expiresAt <= Date.now())
      throw new Error(
        c.owner === "tot"
          ? "Tot’s project backend authorization expired. Check Tot on the host. Your conversation and work references are saved."
          : "T3 authorization expired. Reconnect in settings; your conversation and work references are saved.",
      );
    if (this.authorizedEndpoint && c.endpoint !== this.authorizedEndpoint)
      throw new Error("This worker environment is no longer authorized for its saved address.");
    if (this.credentialId !== c.credentialId) {
      this.initializing = null;
      this.sessionId = null;
      this.verifiedAt = 0;
      this.credentialId = c.credentialId;
    }
    if (Date.now() - this.verifiedAt > 60000) {
      const d = await this.descriptor(c.endpoint);
      if (d.environmentId !== c.environmentId)
        throw new Error(
          "This address now belongs to a different T3 environment. Connection stopped.",
        );
      this.verifiedAt = Date.now();
    }
    if (method !== "initialize") await this.ensureSession();
    return this.request(method, params, timeout);
  }
  ensureSession() {
    this.initializing ??= this.openSession().catch((error) => {
      this.initializing = null;
      throw error;
    });
    return this.initializing;
  }
  async openSession() {
    // A T3 restart drops the in-memory MCP session. The OAuth credential is still valid.
    this.sessionId = null;
    const result = await this.request(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "tot", version },
      },
      15000,
    );
    await this.notify("notifications/initialized");
    return result;
  }
  recoverSession() {
    if (this.recovering) return this.recovering;
    this.sessionId = null;
    this.initializing = null;
    this.recovering = this.ensureSession().finally(() => {
      this.recovering = null;
    });
    return this.recovering;
  }
  async notify(method: string, params = {}) {
    const c = this.connection();
    if (!c) return;
    const response = await this.fetch(`${c.endpoint}/mcp`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: `Bearer ${c.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
    }).catch(() => null);
    await response?.body?.cancel?.().catch(() => {});
  }
  async request(
    method: string,
    params: Record<string, unknown>,
    timeout: number,
    attempt = 0,
  ): Promise<McpResult> {
    const c = this.connection();
    if (!c) throw new Error("Connect T3 Code to continue.");
    const sentSession = this.sessionId;
    const requestId = ++this.serial;
    const response = await this.fetch(`${c.endpoint}/mcp`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: {
        authorization: `Bearer ${c.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(sentSession ? { "mcp-session-id": sentSession } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method,
        params,
      }),
    }).catch((cause: unknown) => {
      if (c.owner === "tot")
        throw new TotProjectBackendUnavailable(
          "The connection to Tot’s project backend was interrupted. Saved work will be reconciled before retrying.",
          { cause },
        );
      throw new InterruptedRpc(
        "T3 connection was interrupted. Saved work will be reconciled before retrying.",
        { cause },
      );
    });
    // T3 answers 404 when the presented MCP session died with the process. Start a new one with the same credential.
    if (response.status === 404 && sentSession && method !== "initialize" && attempt === 0) {
      await response.body?.cancel?.().catch(() => {});
      await this.recoverSession();
      return this.request(method, params, timeout, 1);
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      if (response.status === 401 || response.status === 403)
        throw new Error(
          c.owner === "tot"
            ? "Tot’s project backend did not authorize this request. Check Tot on the host."
            : "T3 authorization expired, was revoked, or does not allow this action. Reconnect in settings.",
        );
      const message = `${c.owner === "tot" ? "Tot’s project backend" : "T3 connection"} returned ${response.status}. Saved work will be reconciled before retrying.`;
      if (c.owner === "tot" && [502, 503, 504].includes(response.status))
        throw new TotProjectBackendUnavailable(message);
      if ([502, 503, 504].includes(response.status)) throw new InterruptedRpc(message);
      throw new Error(message);
    }
    if (response.headers.get("mcp-session-id"))
      this.sessionId = response.headers.get("mcp-session-id");
    let data: RpcEnvelope | undefined;
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      if (!response.body) throw new Error("T3 returned no MCP response body.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!data) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const payload = frame
              .split(/\r?\n/)
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trim())
              .join("\n");
            if (payload) {
              const parsed = rpcEnvelope(JSON.parse(payload));
              if (parsed.id === requestId && ("result" in parsed || "error" in parsed)) {
                data = parsed;
                break;
              }
            }
          }
        }
      } finally {
        await reader.cancel();
      }
    } else data = rpcEnvelope(await response.json());
    if (data && data.id !== requestId && !(data.id == null && data.error))
      throw new Error("T3 returned a response for a different request.");
    if (!data || data.error) {
      const error = new T3Error(data?.error?.message ?? "T3 returned no MCP response.");
      // JSON-RPC invalid params is returned before a tool handler is invoked. Transport,
      // handler and malformed-response errors do not establish nonacceptance.
      if (method === "tools/call" && data?.id === requestId && data.error?.code === -32602) {
        error.nonAccepted = true;
        error.rpcCode = -32602;
      }
      throw error;
    }
    if (!data.result || !isRecord(data.result))
      throw new Error("T3 returned an invalid MCP result.");
    return data.result;
  }
  call<K extends T3ToolName>(
    name: K,
    args: T3ToolInput<K>,
    timeout?: number,
  ): Promise<T3ToolOutput<K>>;
  call<K extends OptionalToolName>(name: K): Promise<T3ToolOutput<K>>;
  async call(
    name: T3ToolName,
    args: Record<string, unknown> = {},
    timeout?: number,
  ): Promise<unknown> {
    if (["t3_thread_read", "t3_thread_list", "t3_pending_request_list"].includes(name)) {
      const key = JSON.stringify([this.connection()?.credentialId, name, args]);
      if (!this.reads.has(key))
        this.reads.set(
          key,
          this.invoke(name, args, timeout).finally(() => this.reads.delete(key)),
        );
      return this.reads.get(key);
    }
    return this.invoke(name, args, timeout);
  }
  async invoke(
    name: T3ToolName,
    args: Record<string, unknown>,
    timeout?: number,
  ): Promise<unknown> {
    const result = await timeHandoffRpc(
      this.store,
      `worker-rpc.${name}`,
      {
        ...(typeof args.threadId === "string" ? { threadId: args.threadId } : {}),
        ...(typeof args.runId === "string" ? { runId: args.runId } : {}),
      },
      () => this.rpc("tools/call", { name, arguments: args }, timeout),
    );
    const text = result.content?.find((content) => content.type === "text")?.text;
    let structured: unknown = result.structuredContent;
    if (structured === undefined && text !== undefined) {
      try {
        structured = JSON.parse(text);
      } catch {
        structured = { message: text };
      }
    }
    if (result.isError) {
      const nestedError =
        isRecord(structured) && isRecord(structured.error) ? structured.error.message : null;
      const message =
        isRecord(structured) && typeof structured.message === "string"
          ? structured.message
          : typeof nestedError === "string"
            ? nestedError
            : `T3 refused ${name}.`;
      const error = new T3Error(message);
      const failure = isRecord(structured) && isRecord(structured.error) ? structured.error : structured;
      if (isRecord(failure) && typeof failure.code === "string") error.toolCode = failure.code;
      if (
        name === "t3_thread_launch" &&
        (error.message.startsWith("Invalid parameters for tool 't3_thread_launch':") ||
          error.message ===
            "Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.")
      )
        error.nonAccepted = true;
      throw error;
    }
    if (
      !["t3_attachment_discard", "t3_thread_organize", "t3_thread_interrupt"].includes(name) &&
      !isRecord(structured)
    )
      throw new Error(`T3 returned no structured result for ${name}.`);
    if (
      name === "t3_project_list" &&
      this.connection()?.owner === "tot" &&
      isRecord(structured) &&
      Array.isArray(structured.projects)
    ) {
      const workspace = this.store.get("chat-t3-runtime")?.workspace;
      return {
        ...structured,
        projects: structured.projects.filter(
          (project) =>
            !isRecord(project) ||
            (project.workspaceRoot !== workspace &&
              project.id !== `tot-chat-project:${this.connection()?.environmentId}`),
        ),
      };
    }
    return structured;
  }
  async discover() {
    const listProjects = async () => {
      const projects: T3ToolOutput<"t3_project_list">["projects"] = [];
      let cursor: number | null = 0;
      do {
        const page: T3ToolOutput<"t3_project_list"> = await this.call("t3_project_list", {
          limit: 100,
          cursor,
        });
        projects.push(...page.projects);
        cursor = page.nextCursor;
      } while (cursor != null);
      return projects;
    };
    const [catalog, projects] = await Promise.all([
      this.call("orchestrator_capabilities"),
      listProjects(),
    ]);
    this.store.set(this.discoveryKey, {
      ...catalog,
      projects,
      projectsNextCursor: null,
      checkedAt: new Date().toISOString(),
      environmentId: this.connection()!.environmentId,
    });
    const discovered = this.catalog();
    if (!discovered) throw new Error("The T3 catalog changed while discovery completed.");
    return discovered;
  }
}
