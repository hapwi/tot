import { randomBytes, createHash } from 'node:crypto';
import { version } from './version.ts';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { type Store } from './store.ts';

export const nonce = () => randomBytes(32).toString('base64url');
export function localExecutables(env = process.env) {
  return [ ['T3 Code', ['t3', 't3code']], ['Codex', ['codex']], ['Claude', ['claude']],
    ['Grok', ['grok']], ['Cursor', ['cursor-agent', 'cursor']] ].map(([name, commands]) => {
    const installed = commands.some((command: string)         => (env.PATH ?? '').split(delimiter).some(path => {
      try { accessSync(join(path, command), constants.X_OK); return true; } catch { return false; }
    }));
    return { name, installed, configured: 'unknown', authenticated: 'unknown' };
  });
}

export function validateEndpoint(input: string|URL            , allowedPublicEndpoint = process.env.TOT_T3_PUBLIC_ENDPOINT) {
  const url = new URL(input);
  if (allowedPublicEndpoint && url.origin === allowedPublicEndpoint && url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/') return url.origin;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use a loopback HTTP T3 origin on the Tot host, or ask the host owner to configure your exact HTTPS T3 origin with TOT_T3_PUBLIC_ENDPOINT.');
  }
  return url.origin;
}

export class T3 {
  role;
  connectionKey;
  discoveryKey;
  pendingAuthKey;
  selectionKey;
  store;
  fetch;
  serial;
  initializing;
  sessionId;
  credentialId;
  verifiedAt;
  reads;

  constructor(store: Store       , { fetchImpl = fetch, role = 'worker' } = {}) {
    if (!['worker', 'managed'].includes(role)) throw new Error('Unknown T3 connection role.');
    this.role = role;
    this.connectionKey = role === 'worker' ? 'connection' : 'connection:managed';
    this.discoveryKey = role === 'worker' ? 'discovery' : 'discovery:managed';
    this.pendingAuthKey = role === 'worker' ? 'pendingAuth' : 'pendingAuth:managed';
    this.selectionKey = role === 'worker' ? 'selection' : 'selection:managed';
    this.store = store; this.fetch = fetchImpl; this.serial = 0;
    this.initializing = null; this.sessionId = null; this.credentialId = null; this.verifiedAt = 0;
    this.reads = new Map();
  }
  connection() { return this.store.get(this.connectionKey); }
  catalog() { return this.store.get(this.discoveryKey); }
  async http(endpoint: string|URL|undefined                      , path: string|URL            , options = {}) {
    let response;
    try { response = await this.fetch(new URL(path, endpoint), { ...options, redirect: 'error', signal: AbortSignal.timeout(options.timeout ?? 15000) }); }
    catch { throw new Error('T3 did not answer. Check that T3 Code is running and the local server address is correct.'); }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error('T3 authorization expired, was revoked, or does not allow this action. Reconnect in settings.');
      throw new Error(`T3 refused the request (${response.status}): ${data?.error_description ?? data?.message ?? data?.error ?? 'unsupported response'}`);
    }
    if (!data) throw new Error('This address did not return a T3 API response.');
    return data;
  }
  async descriptor(endpoint: string        ) {
    const d = await this.http(endpoint, '/.well-known/t3/environment');
    if (!d.environmentId || d.orchestrationProtocolVersion !== 2) throw new Error('Tot requires a T3 environment with Orchestrator V2.');
    return d;
  }
  async beginAuth(input, redirectUri) {
    const endpoint = validateEndpoint(input);
    const [descriptor, metadata] = await Promise.all([
      this.descriptor(endpoint),
      this.http(endpoint, '/.well-known/oauth-authorization-server'),
    ]);
    const old = this.connection();
    if (old && old.environmentId !== descriptor.environmentId) throw new Error('This connection belongs to another T3 environment. Its saved work was preserved.');
    const managed = this.store.get('managed-runtime');
    if (this.role === 'managed' && (!managed || managed.endpoint !== endpoint || managed.environmentId !== descriptor.environmentId || managed.version !== descriptor.serverVersion)) throw new Error('Authorize only the verified Tot-managed coordinator runtime.');
    // Do not follow an environment's discovery to a different service.
    for (const key of ['issuer', 'registration_endpoint', 'authorization_endpoint', 'token_endpoint']) {
      if (new URL(metadata[key]).origin !== endpoint) throw new Error('T3 OAuth metadata points outside the selected local environment.');
    }
    const registration = await this.http(endpoint, new URL(metadata.registration_endpoint).pathname, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: this.role === 'managed' ? 'Tot managed coordinator' : 'Tot project workers', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' }),
    });
    const verifier = nonce();
    const pending = { endpoint, descriptor, metadata, clientId: registration.client_id, redirectUri,
      verifier, state: nonce(), createdAt: Date.now() };
    this.store.set(this.pendingAuthKey, pending);
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({ client_id: pending.clientId, response_type: 'code', redirect_uri: redirectUri,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      state: pending.state, resource: `${endpoint}/mcp` }).toString();
    return { url: url.href };
  }
  async finishAuth(query: URLSearchParams                 ) {
    const p = this.store.get(this.pendingAuthKey);
    if (!p || query.get('state') !== p.state || Date.now() - p.createdAt > 600000) throw new Error('This connection request expired. Start again in Tot.');
    if (query.get('iss') !== p.metadata.issuer) throw new Error('T3 authorization issuer did not match.');
    if (query.get('error')) throw new Error('T3 connection was declined. You can connect again from Tot.');
    const code = query.get('code');
    if (!code) throw new Error('T3 did not return an authorization code.');
    const [token, descriptor] = await Promise.all([
      this.http(p.endpoint, new URL(p.metadata.token_endpoint).pathname, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: p.clientId,
          redirect_uri: p.redirectUri, code_verifier: p.verifier, resource: `${p.endpoint}/mcp` }).toString(),
      }),
      this.descriptor(p.endpoint),
    ]);
    if (descriptor.environmentId !== p.descriptor.environmentId) throw new Error('The T3 environment changed during connection.');
    const old = this.connection();
    if (old && old.environmentId !== descriptor.environmentId) throw new Error('This Tot store is bound to another T3 environment. Use a separate TOT_DATA_DIR.');
    this.store.set(this.connectionKey, { endpoint: p.endpoint, token: token.access_token, expiresAt: Date.now() + token.expires_in * 1000,
      scope: token.scope, credentialId: nonce(), environmentId: descriptor.environmentId, version: descriptor.serverVersion, label: descriptor.label });
    this.store.set(this.pendingAuthKey, null);
  }
  async rpc(method: string        , params = {}, timeout = 20000) {
    const c = this.connection();
    if (!c) throw new Error('Connect T3 Code to continue.');
    if (c.expiresAt <= Date.now()) throw new Error('T3 authorization expired. Reconnect in settings; your conversation and work references are saved.');
    if (this.credentialId !== c.credentialId) {
      this.initializing = null; this.sessionId = null; this.verifiedAt = 0; this.credentialId = c.credentialId;
    }
    if (Date.now() - this.verifiedAt > 60000) {
      const d = await this.descriptor(c.endpoint);
      if (d.environmentId !== c.environmentId) throw new Error('This address now belongs to a different T3 environment. Connection stopped.');
      this.verifiedAt = Date.now();
    }
    if (method !== 'initialize') await this.ensureSession();
    return this.request(method, params, timeout);
  }
  ensureSession() {
    this.initializing ??= this.openSession().catch(error => { this.initializing = null; throw error; });
    return this.initializing;
  }
  async openSession() {
    // A T3 restart drops the in-memory MCP session. The OAuth credential is still valid.
    this.sessionId = null;
    const result = await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'tot', version } }, 15000);
    await this.notify('notifications/initialized');
    return result;
  }
  recoverSession() {
    if (this.recovering) return this.recovering;
    this.sessionId = null;
    this.initializing = null;
    this.recovering = this.ensureSession().finally(() => { this.recovering = null; });
    return this.recovering;
  }
  async notify(method: string        , params = {}) {
    const c = this.connection();
    if (!c) return;
    const response = await this.fetch(`${c.endpoint}/mcp`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18', ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', method, params }),
    }).catch(() => null);
    await response?.body?.cancel?.().catch(() => {});
  }
  async request(method: string        , params: { protocolVersion?: string; capabilities?: {}; clientInfo?: { name: string; version: string; }; }                                                                                                   , timeout: number        , attempt = 0) {
    const c = this.connection();
    const sentSession = this.sessionId;
    const response = await this.fetch(`${c.endpoint}/mcp`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18', ...(sentSession ? { 'mcp-session-id': sentSession } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.serial, method, params }),
    }).catch(() => { throw new Error('T3 connection was interrupted. Saved work will be reconciled before retrying.'); });
    // T3 answers 404 when the presented MCP session died with the process. Start a new one with the same credential.
    if (response.status === 404 && sentSession && method !== 'initialize' && attempt === 0) {
      await response.body?.cancel?.().catch(() => {});
      await this.recoverSession();
      return this.request(method, params, timeout, 1);
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new Error('T3 authorization expired, was revoked, or does not allow this action. Reconnect in settings.');
      throw new Error(`T3 connection returned ${response.status}. Saved work will be reconciled before retrying.`);
    }
    if (response.headers.get('mcp-session-id')) this.sessionId = response.headers.get('mcp-session-id');
    let data;
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
      try {
        while (!data) {
          const { value, done } = await reader.read(); if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/); buffer = frames.pop();
          for (const frame of frames) {
            const payload = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
            if (payload) { const parsed = JSON.parse(payload); if (parsed.id) data = parsed; }
          }
        }
      } finally { await reader.cancel(); }
    } else data = await response.json();
    if (!data || data.error) {
      const error = new Error(data?.error?.message ?? 'T3 returned no MCP response.');
      // JSON-RPC invalid params is returned before a tool handler is invoked. Transport,
      // handler and malformed-response errors do not establish nonacceptance.
      if (method === 'tools/call' && data?.error?.code === -32602) { error.nonAccepted = true; error.rpcCode = -32602; }
      throw error;
    }
    return data.result;
  }
  async call(name: string        , args = {}, timeout: undefined           ) {
    if (['t3_thread_read', 't3_thread_list', 't3_pending_request_list', 't3_worktree_list'].includes(name)) {
      const key = JSON.stringify([this.connection()?.credentialId, name, args]);
      if (!this.reads.has(key)) this.reads.set(key, this.invoke(name, args, timeout).finally(() => this.reads.delete(key)));
      return this.reads.get(key);
    }
    return this.invoke(name, args, timeout);
  }
  async invoke(name: string        , args: {}    , timeout: number|undefined                  ) {
    const result = await this.rpc('tools/call', { name, arguments: args }, timeout);
    const structured = result.structuredContent ?? result.content?.filter((c: { type: string; })                    => c.type === 'text').map((c: { text: string; })                    => {
      try { return JSON.parse(c.text); } catch { return { message: c.text }; }
    })[0];
    if (result.isError) {
      const error = new Error(structured?.message ?? structured?.error?.message ?? `T3 refused ${name}.`);
      if (name === 't3_thread_launch' && (/^Invalid parameters for tool 't3_thread_launch':/.test(error.message) || error.message === 'Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.')) error.nonAccepted = true;
      throw error;
    }
    return structured;
  }
  async discover() {
    const listProjects = async () => {
      const projects = []; let cursor = 0;
      do {
        const page = await this.call('t3_project_list', { limit: 100, cursor });
        projects.push(...page.projects); cursor = page.nextCursor;
      } while (cursor != null);
      return projects;
    };
    const [catalog, projects] = await Promise.all([
      this.call('orchestrator_capabilities'), listProjects(),
    ]);
    this.store.set(this.discoveryKey, { ...catalog, projects, projectsNextCursor: null,
      checkedAt: new Date().toISOString(), environmentId: this.connection().environmentId });
    return this.catalog();
  }
}
