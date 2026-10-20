import { type IncomingMessage, request, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { type Pairing, PAIRING_SCOPES } from '../pairing.ts';
import type { Duplex } from 'node:stream';
import type { WorkArea } from '../work-area.ts';
import type { Store } from '../store.ts';
import type { T3ChatCoordinator } from './coordinator.ts';

const digest = (value: string|NodeJS.ArrayBufferView<ArrayBufferLike>)                                                 => createHash('sha256').update(value).digest('hex');
export const isNativeRequest = (path: string)         => path === '/ws' || /^(?:\/api\/(?:auth|orchestration|projects|pull-requests|assets|attachments|preview-stream|device-stream|t3-connect|observability)(?:\/|$)|\/api\/connect\/|\/\.well-known\/|\/oauth\/|\/mcp(?:\/|$))/.test(path);

// An authenticated transport boundary, not a second chat protocol. HTTP, WebSocket,
// sessions, uploads, commands and streamed events are handled unchanged by T3.
export class NativeWebClient {
  store;
  chat;
  pairing;
  allowedOrigins;
  sockets;
  unsubscribe;

  constructor(store: Store       , chat: T3ChatCoordinator                   , pairing: Pairing         , allowedOrigins: Set<string>             ) {
    this.store = store; this.chat = chat; this.pairing = pairing; this.allowedOrigins = allowedOrigins;
    this.sockets = new Map();
    this.unsubscribe = store.subscribe(() => {
      for (const [socket, binding] of this.sockets) if (!this.active(binding)) socket.destroy();
    });
  }
  active(binding) {
    return binding && binding.environmentId === this.store.get('chat-t3-runtime')?.environmentId && Date.parse(binding.expiresAt) > Date.now()
      && (!binding.deviceId || this.pairing.active(this.pairing.devices().find((device) => device.deviceId === binding.deviceId)));
  }
  binding(req) {
    for (const cookie of (req.headers.cookie ?? '').split(';')) {
      const binding = this.store.get(`chat-browser:${digest(cookie.trim())}`);
      if (this.active(binding)) return binding;
    }
    return null;
  }
  async bootstrap(req: IncomingMessage                 , res: ServerResponse<IncomingMessage>&{ req: IncomingMessage; }                                                           , access) {
    if (access.device && !PAIRING_SCOPES.every(scope => access.device.scopes.includes(scope))) throw new Error('This device does not have the permissions required for the native Tot Code client.');
    const session = this.chat.session();
    if (!this.chat.active() || !session) throw new Error('Set up Tot Chat first.');
    if (session.state === 'idle') await this.chat.refreshInstructions();
    if (!this.store.get('chat-native-client-since')) this.store.set('chat-native-client-since', new Date().toISOString());
    if (!this.binding(req)) {
      const result = await this.chat.rpc.browserSession();
      const expiresAt = new Date(Math.min(Date.parse(result.expiresAt), access.device?.expiresAt ?? Infinity)).toISOString();
      const binding = { environmentId: session.environmentId, deviceId: access.device?.deviceId ?? null, expiresAt };
      const cookies = result.cookies.map((cookie: string)         => {
        this.store.set(`chat-browser:${digest(cookie.split(';')[0])}`, binding);
        return cookie;
      });
      res.setHeader('set-cookie', cookies);
    }
    return { url: `/code/${encodeURIComponent(session.environmentId)}/${encodeURIComponent(session.threadId)}`, environmentId: session.environmentId, threadId: session.threadId };
  }
  check(req) {
    if (req.headers.origin && !this.allowedOrigins.has(req.headers.origin) || req.headers['sec-fetch-site'] === 'cross-site') throw new Error('Native Tot Code requires a same-origin browser.');
    const binding = this.binding(req);
    if (!binding) throw new Error('Open Tot Code through its authorized application.');
    return binding;
  }
  associateInput(req: IncomingMessage                 , input, access, workArea: WorkArea          ) {
    if (typeof input?.id !== 'string' || !input.id.trim() || input.id.length > 1000) throw new Error('The accepted message identifier is missing. Refresh Tot to reconnect work-area actions; your message does not need to be sent again.');
    const browser = this.check(req), session = this.chat.session();
    const client = workArea.session(input.clientToken, access);
    if (browser.environmentId !== session?.environmentId || input.environmentId !== session.environmentId || input.threadId !== session.threadId) throw new Error('The native Tot input belongs to another conversation.');
    const work = this.chat.work(input.id), receipt = this.store.get(`provider-input:${input.id}`);
    if (workArea.clientFor(input.id)) return { associated: true };
    // The message stays sent and keeps its owner; this window may only open that assignment.
    if (work && (this.store.get(`work-client:${input.id}`) || !receipt?.nativeClient || receipt.sessionId !== session.id || !receipt.observedAt || Date.parse(receipt.observedAt) < client.registeredAt)) return { associated: false, workId: work.id };
    workArea.bind(input.id, input.clientToken, access);
    return { associated: true };
  }
  options(req) {
    const endpoint = new URL(this.chat.rpc.runtime().endpoint);
    const { authorization: _authorization, ...headers } = req.headers;
    return { hostname: endpoint.hostname, port: endpoint.port, path: req.url, method: req.method, headers: { ...headers, host: endpoint.host, 'x-forwarded-host': req.headers.host } };
  }
  http(req: IncomingMessage                 , res: ServerResponse<IncomingMessage>&{ req: IncomingMessage; }                                                           ) {
    this.check(req);
    const upstream = request(this.options(req), response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  }
  upgrade(req: IncomingMessage                 , socket: Duplex        , head) {
    try {
      const binding = this.check(req);
      const upstream = request(this.options(req));
      upstream.on('upgrade', (response, peer, buffered) => {
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(response.headers).map(([key, value]) => `${key}: ${value}`).join('\r\n')}\r\n\r\n`);
        if (head.length) peer.write(head);
        if (buffered.length) socket.write(buffered);
        this.sockets.set(socket, binding);
        let expiry: string|number|NodeJS.Timeout|undefined                                        ;
        const expire = () => {
          if (!this.active(binding)) { socket.destroy(); return; }
          expiry = setTimeout(expire, Math.min(2147483647, Math.max(1, Date.parse(binding.expiresAt) - Date.now())));
        };
        expire();
        socket.on('close', () => { clearTimeout(expiry); this.sockets.delete(socket); peer.destroy(); });
        peer.on('close', () => socket.destroy());
        socket.on('error', () => peer.destroy()); peer.on('error', () => socket.destroy());
        socket.pipe(peer).pipe(socket);
      });
      upstream.on('response', response => { socket.end(`HTTP/1.1 ${response.statusCode} Rejected\r\nConnection: close\r\n\r\n`); response.resume(); });
      upstream.on('error', () => socket.destroy());
      upstream.end();
    } catch { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  }
  close() { this.unsubscribe(); for (const socket of this.sockets.keys()) socket.destroy(); }
}
