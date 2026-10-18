import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { workbenchCapabilities, projectFiles, projectFile, projectContent, projectChanges } from './workbench.js';
import { workExecution } from './work-execution.ts';
import { Store } from './store.js';
import { Pairing } from './pairing.js';
import { registerWorkerReference } from './work-references.js';
import { ProjectRouter } from './project-routing.js';
import { recordRelease, releaseEvents } from './releases.js';
import { T3, localExecutables } from './t3.js';
import { Engine, terminal } from './engine.js';
import { HapstackUpdates, HAPSTACK_CHECK_MS } from './hapstack-updates.js';
import { modelOptions } from './model-options.js';
import { overview } from './overview.js';
import { agents } from './agents.js';
import { PendingInputs } from './pending-input.js';
import { routines } from './routines.js';
import { readThreadWindow } from './thread-window.js';
import { projectIcon } from './project-icons.js';
import { readMemory, exportPersonalMemory } from './memory.js';
import { syncPullRequests } from './pull-requests.js';
import { stopAgent, resumeAgent } from './job-control.js';
import { uploadPhoto, photoBytes, photoView, discardPhoto } from './photos.js';
import { MAX_PHOTO_BYTES } from './photo-limits.ts';
import { readMedia, rememberMedia, artifactDocument, readPublishedArtifacts, persistArtifactMessages, messageArtifacts } from './artifacts.js';

process.umask(0o077);
const port = Number(process.env.TOT_PORT ?? 4317);
const origin = `http://127.0.0.1:${port}`;
const publicOrigin = process.env.TOT_PUBLIC_ORIGIN ?? origin;
const allowedOrigins = new Set([origin, `http://localhost:${port}`, publicOrigin, ...(process.env.TOT_ALLOWED_ORIGINS ?? '').split(',').filter(Boolean)]);
const allowedHosts = new Set([...allowedOrigins].map(value => new URL(value).host));
const dataDir = process.env.TOT_DATA_DIR ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'tot');
const store = new Store(dataDir);
const pairing = new Pairing(store, { endpoint: publicOrigin, localOrigins: allowedOrigins });
await pairing.control(dataDir);
const t3 = new T3(store);
const projectRouter = new ProjectRouter(store, t3);
const clients = new Set();
const notify = () => { for (const response of clients) response.write('event: change\ndata: {}\n\n'); };
const hapstackUpdates = new HapstackUpdates(store, dataDir, notify);
const engine = new Engine(store, t3, notify, { memoryOrigin: origin, hapstackManager: hapstackUpdates });
const pendingInputs = new PendingInputs(store, t3, notify);
// Read once at boot, so the UI reports the version of the code actually running, not the checkout's latest edit.
const serviceVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const builtDir = fileURLToPath(new URL('../dist/', import.meta.url));
const fallbackDir = fileURLToPath(new URL('../public/', import.meta.url));
let overviewCache = null; let overviewRequest = null;
let agentsCache = null; let agentsRequest = null;
let routinesCache = null; let routinesRequest = null;

function state() {
  const c = t3.connection();
  const saved = store.get('selection');
  const { projectId, projectTitle, ...selectedModel } = saved ?? {};
  const discovery = store.get('discovery');
  const model = discovery?.providers.find(p => p.providerInstanceId === saved?.providerId)?.models.find(m => m.id === saved?.modelId);
  const selectedOptions = saved?.options ?? (model ? modelOptions(model) : {});
  for (const work of store.all('work')) persistArtifactMessages(store, work, c?.environmentId);
  const savedMessages = store.all('messages', '1 ORDER BY created_at, rowid');
  const messages = savedMessages.filter(message => message.id !== `${message.work_id}:result` || !savedMessages.some(other => other.id !== message.id && other.work_id === message.work_id && other.text === message.text && store.get(`message-source:${other.id}`)?.itemId));
  for (const work of store.all('work')) {
    const preview = !terminal.has(work.status) && !messages.some(message => message.work_id === work.id && message.role === 'assistant') && store.get(`live-response:${work.id}`);
    if (preview?.text && !messages.some(message => message.id === `${work.id}:result`)) messages.push({ id: `${work.id}:result`, project_id: work.project_id, role: 'assistant', text: preview.text, work_id: work.id, created_at: preview.createdAt, streaming: true });
  }
  return { instanceId: pairing.instanceId, service: { version: serviceVersion }, coordinatorPolicy: engine.policy(), connection: c ? { endpoint: c.endpoint, environmentId: c.environmentId, label: c.label,
    version: c.version, expiresAt: c.expiresAt, scope: c.scope } : null,
    selection: saved ? { ...selectedModel, options: selectedOptions, runtimeMode: saved.runtimeMode ?? discovery?.runtimeMode ?? 'approval-required', scope: 'workspace' } : null, discovery, local: localExecutables(), hapstack: hapstackUpdates.view(),
    preferences: { theme: 'system', customInstructions: '', detailedReplies: false, progressUpdates: true, favoriteModels: [], ...store.get('preferences', { hapstack: true, appearance: 'orbit', color: 'blue', nickname: 'Tot', motion: true }) },
    t3PublicEndpoint: process.env.TOT_T3_PUBLIC_ENDPOINT ?? null, connectionError: store.get('connectionError'),
    messages: messages.sort((a, b) => a.created_at.localeCompare(b.created_at)).map(message => ({ ...message, delivery: message.role === 'user' && message.work_id ? store.get(`send-intent:${message.work_id}`) : null, reply_to_message_id: store.get(`message-reply:${message.id}`), reply_to: store.get(`message-reply-target:${message.id}`), response_event_at: store.get(`message-final:${message.id}`)?.eventAt ?? null, run_id: store.get(`message-source:${message.id}`)?.runId ?? null, streaming: store.get(`message-source:${message.id}`)?.streaming ?? message.streaming ?? false, artifacts: messageArtifacts(store, message), photos: store.get(`message-photos:${message.id}`, []).map(id => store.get(`photo:${id}`)).filter(Boolean).map(photoView) })),
    work: store.all('work', '1 ORDER BY created_at DESC').map(({ prompt, credential_id, ...w }) => ({ ...w, execution: workExecution({ ...w, workers: store.get(`workers:${w.id}`, []) }, store.get(`run-state:${w.id}`)), outcome: store.get('queue', []).find(item => item.workId === w.id) ?? null, usage: { availability: 'unavailable', reason: 'The supported T3 thread API does not expose per-run tokens or cost.' }, activity: JSON.parse(w.activity), workers: store.get(`workers:${w.id}`, []) })),
    releases: releaseEvents(store, c?.environmentId), pendingInputs: pendingInputs.view(), pullRequests: store.get('pull-request-cards', []), knowledge: store.all('knowledge'), dataDir };
}
function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); }
async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Error('Expected JSON.');
  let raw = ''; for await (const part of req) { raw += part; if (raw.length > 100000) throw new Error('Request too large.'); }
  return JSON.parse(raw || '{}');
}
const server = createServer(async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (!allowedHosts.has(req.headers.host)) return json(res, 403, { error: 'Unrecognized Tot host.' });
  const requestOrigin = [...allowedOrigins].find(value => new URL(value).host === req.headers.host);
  if (publicOrigin.startsWith('https:') && requestOrigin?.startsWith('http:') && ![origin, `http://localhost:${port}`].includes(requestOrigin)) {
    res.writeHead(307, { location: `${publicOrigin}${req.url}` }); res.end(); return;
  }
  const url = new URL(req.url, origin);
  try {
    const access = url.pathname.startsWith('/api/') || url.pathname.startsWith('/pairing/') ? await pairing.guard(req, res, url) : { device: null };
    if (!access) return;
    if (req.method === 'POST') {
      if ((!access.device && !allowedOrigins.has(req.headers.origin)) || req.headers['x-tot-request'] !== '1') return json(res, 403, { error: 'Open Tot at its configured address to perform this action.' });
      if (url.pathname === '/api/photos') {
        const buffers = []; let size = 0;
        const limit = req.headers['content-type']?.startsWith('image/') ? MAX_PHOTO_BYTES : 50 * 1024 * 1024;
        for await (const part of req) { size += part.length; if (size > limit) throw new Error('This attachment exceeds T3’s limit (10 MiB per prepared image, 50 MiB per file). Your draft is kept.'); buffers.push(part); }
        return json(res, 201, await uploadPhoto(t3, store, dataDir, req.headers['content-type'], decodeURIComponent(req.headers['x-tot-file-name'] ?? 'photo'), Buffer.concat(buffers)));
      }
      const input = await body(req);
      if (url.pathname === '/api/pending-input/answer') return json(res, 200, await pendingInputs.respond(input));
      if (url.pathname === '/api/photo/discard') { await discardPhoto(t3, store, input.id); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/connect') return json(res, 200, await t3.beginAuth(input.endpoint, `${access.device ? publicOrigin : req.headers.origin}/auth/callback`));
      if (url.pathname === '/api/discover') { const data = await t3.discover(); store.set('connectionError', null); engine.recover(); notify(); return json(res, 200, data); }
      if (url.pathname === '/api/hapstack/check') { void hapstackUpdates.check(); return json(res, 202, hapstackUpdates.view()); }
      if (url.pathname === '/api/preferences') {
        const p = { ...store.get('preferences', { hapstack: true, appearance: 'orbit', color: 'blue', nickname: 'Tot', motion: true }), ...input };
        if (typeof p.hapstack !== 'boolean' || typeof p.motion !== 'boolean' || !['orbit', 'pebble', 'bloom'].includes(p.appearance) || !['blue', 'violet', 'green', 'rose'].includes(p.color) || typeof p.nickname !== 'string' || !p.nickname.trim() || p.nickname.length > 32) throw new Error('Choose a Tot appearance and a name of up to 32 characters.');
        const theme = p.theme ?? store.get('preferences')?.theme ?? 'system';
        if (!['system', 'light', 'dark'].includes(theme)) throw new Error('Choose System, Light or Dark appearance.');
        const customInstructions = p.customInstructions ?? store.get('preferences')?.customInstructions ?? '';
        if (typeof customInstructions !== 'string' || customInstructions.length > 6000) throw new Error('Custom instructions must be at most 6,000 characters.');
        const detailedReplies = p.detailedReplies ?? false;
        const progressUpdates = p.progressUpdates ?? true;
        if (typeof detailedReplies !== 'boolean' || typeof progressUpdates !== 'boolean') throw new Error('Choose whether to enable detailed replies and progress updates.');
        const favoriteModels = p.favoriteModels ?? store.get('preferences')?.favoriteModels ?? [];
        if (!Array.isArray(favoriteModels) || favoriteModels.length > 100 || favoriteModels.some(m => !m || typeof m.providerId !== 'string' || typeof m.modelId !== 'string' || !m.providerId || !m.modelId || m.providerId.length > 300 || m.modelId.length > 300)) throw new Error('Choose up to 100 model favorites.');
        const uniqueFavorites = [...new Map(favoriteModels.map(m => [`${m.providerId}\0${m.modelId}`, { providerId: m.providerId, modelId: m.modelId }])).values()];
        store.set('preferences', { hapstack: p.hapstack, appearance: p.appearance, color: p.color, nickname: p.nickname.trim(), motion: p.motion, theme, customInstructions, detailedReplies, progressUpdates, favoriteModels: uniqueFavorites });
        notify(); return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/selection') {
        if (store.all('work').some(w => !terminal.has(w.status))) throw new Error('Finish or reconcile the current work before changing the main model.');
        const d = await t3.discover();
        const provider = d.providers.find(p => p.providerInstanceId === input.providerId);
        if (!provider?.canRunChildTask || !provider.models.some(m => m.id === input.modelId)) throw new Error('Choose an available T3 provider and advertised model.');
        // Discovery can take time; do not let a request submitted meanwhile change an active run's settings.
        if (store.all('work').some(w => !terminal.has(w.status))) throw new Error('Finish or reconcile the current work before changing model settings.');
        const previous = store.get('selection');
        const model = provider.models.find(m => m.id === input.modelId);
        const requested = input.options ?? (previous?.providerId === input.providerId && previous?.modelId === input.modelId ? previous.options : undefined) ?? {};
        const runtimeMode = input.runtimeMode ?? previous?.runtimeMode ?? d.runtimeMode ?? 'approval-required';
        const modes = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
        if (!modes.includes(runtimeMode) || modes.indexOf(runtimeMode) > modes.indexOf(d.runtimeMode ?? 'approval-required') || (provider.runtimeModes && !provider.runtimeModes.includes(runtimeMode))) throw new Error('Choose an execution mode supported by this provider and your T3 connection grant.');
        store.set('selection', { scope: 'workspace', providerId: provider.providerInstanceId,
          providerTitle: provider.displayName ?? provider.driverKind, modelId: input.modelId,
          modelTitle: model.label ?? input.modelId, options: modelOptions(model, requested), runtimeMode });
        notify(); return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/message') return json(res, 202, await engine.submit(input.text, input.id, input.photos ?? [], input.replyTo ?? input.replyToMessageId ?? null));
      if (url.pathname === '/api/steer') { await engine.steer(input.workId, input.text, input.id); return json(res, 202, { ok: true }); }
      if (url.pathname === '/api/work/reference') { const worker = await registerWorkerReference(store, t3, input); engine.recover(); notify(); return json(res, 200, worker); }
      if (url.pathname === '/api/work/route') { const accepted = await projectRouter.dispatch(input); engine.recover(); notify(); return json(res, 200, accepted); }
      if (url.pathname === '/api/releases/receipt') { const release = await recordRelease(store, t3, input); notify(); return json(res, 200, release); }
      if (url.pathname === '/api/reconcile') { engine.recover(); return json(res, 202, { ok: true }); }
      if (url.pathname === '/api/interrupt') {
        const status = await engine.stop(input.workId, input.runId); return json(res, 200, { status: status === 'waiting' ? 'pending' : 'confirmed' });
      }
      if (url.pathname === '/api/agent/stop') {
        const result = await stopAgent(store, t3, input);
        agentsCache = null; engine.recover(); notify(); return json(res, 200, result);
      }
      if (url.pathname === '/api/agent/resume') { const accepted = await resumeAgent(store, t3, input); agentsCache = null; engine.recover(); notify(); return json(res, 202, accepted); }
      throw new Error('Unknown action.');
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed.' });
    if (url.pathname === '/api/work/route') return json(res, 200, store.get(`project-route:${url.searchParams.get('workId')}:${url.searchParams.get('routeId')}`));
    if (url.pathname === '/api/state') return json(res, 200, state());
    if (url.pathname === '/api/workbench/capabilities') {
      const discovery = store.get('discovery'), environmentId = t3.connection()?.environmentId ?? null;
      return json(res, 200, { ...workbenchCapabilities, environmentId, authorizedProjectIds: environmentId && discovery?.environmentId === environmentId ? discovery.projects.map(project => project.id) : [] });
    }
    if (url.pathname.startsWith('/api/workbench/')) {
      const projectId = url.searchParams.get('projectId'), path = url.searchParams.get('path') ?? '';
      if (url.pathname === '/api/workbench/files') return json(res, 200, await projectFiles(store, projectId, path));
      if (url.pathname === '/api/workbench/file') return json(res, 200, await projectFile(store, projectId, path));
      if (url.pathname === '/api/workbench/changes') return json(res, 200, await projectChanges(store, projectId, url.searchParams.get('path')));
      if (url.pathname === '/api/workbench/content') {
        const file = await projectContent(store, projectId, path);
        res.setHeader('content-type', file.mimeType);
        res.setHeader('content-security-policy', "default-src 'none'; sandbox");
        return res.end(file.bytes);
      }
    }
    if (url.pathname === '/api/interrupt') {
      const id = url.searchParams.get('workId'), work = engine.work(id);
      if (!work || !store.get(`stop:${id}`)) throw new Error('This request has no recorded stop intent.');
      if (url.searchParams.get('runId') && work.run_id !== url.searchParams.get('runId')) throw new Error('This request has moved to another run. Refresh its status.');
      const status = terminal.has(work.status) ? work.status : await engine.finishStop(work);
      return json(res, 200, { status: status === 'waiting' ? 'pending' : 'confirmed' });
    }
    if (url.pathname === '/api/agent/stop') {
      const result = await stopAgent(store, t3, { threadId: url.searchParams.get('threadId'), runId: url.searchParams.get('runId') }, false);
      agentsCache = null; notify(); return json(res, 200, result);
    }
    if (url.pathname === '/api/pending-input') { await pendingInputs.refresh(); return json(res, 200, { requests: pendingInputs.view() }); }
    if (url.pathname === '/api/routines') {
      if (!routinesCache || Date.now() - Date.parse(routinesCache.checkedAt) > 60000 || url.searchParams.has('refresh')) {
        routinesRequest ??= routines(t3, store).then(data => { routinesCache = data; return data; }).finally(() => { routinesRequest = null; });
        await routinesRequest;
      }
      return json(res, 200, routinesCache);
    }
    if (url.pathname === '/api/media') {
      const media = readMedia(store, url.searchParams.get('messageId'), url.searchParams.get('src'));
      res.setHeader('content-type', media.mimeType);
      res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      return res.end(media.bytes);
    }
    if (url.pathname === '/api/artifact') {
      const html = artifactDocument(store, url.searchParams.get('id'));
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('content-security-policy', "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; connect-src 'none'; frame-ancestors 'self'; sandbox allow-scripts; form-action 'none'; base-uri 'none'");
      return res.end(html);
    }
    if (url.pathname === '/api/photo') {
      const photo = photoBytes(store, url.searchParams.get('id'));
      if (photo.type === 'file') {
        res.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(photo.name)}`);
        res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      }
      res.setHeader('content-type', photo.mimeType); return res.end(photo.bytes);
    }
    if (url.pathname === '/api/memory/export') {
      const text = await exportPersonalMemory(store, { projectId: url.searchParams.get('projectId') ?? '__workspace__' });
      if (typeof text !== 'string') throw new Error('The memory export is unavailable.');
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.setHeader('content-disposition', 'attachment; filename="tot-memory.txt"');
      res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      return res.end(text);
    }
    if (url.pathname === '/api/memory') return json(res, 200, readMemory(store, {
      projectId: url.searchParams.get('projectId') ?? undefined, query: url.searchParams.get('q') ?? '',
      before: url.searchParams.get('before') ?? undefined, limit: url.searchParams.get('limit') ?? 20,
    }));
    if (url.pathname === '/theme-init.js') {
      res.setHeader('content-type', 'text/javascript; charset=utf-8');
      return res.end(readFileSync(new URL('./theme-init.js', import.meta.url)));
    }
    if (url.pathname === '/api/project-icon') {
      const icon = projectIcon(store, url.searchParams.get('projectId'));
      if (!icon) return json(res, 404, { error: 'No project icon available.' });
      res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      res.setHeader('content-type', icon.type); return res.end(icon.bytes);
    }
    if (url.pathname === '/api/agents') {
      if (!agentsCache || Date.now() - Date.parse(agentsCache.checkedAt) >= 4000) {
        agentsRequest ??= agents(t3, store).then(data => { agentsCache = data; return data; }).finally(() => { agentsRequest = null; });
        await agentsRequest;
      }
      return json(res, 200, agentsCache);
    }
    if (url.pathname === '/api/agent') {
      const threadId = url.searchParams.get('threadId');
      if (!threadId || threadId.length > 1000 || store.all('coordinators').some(c => c.thread_id === threadId)) throw new Error('Choose a worker thread from the agents list.');
      const nonnegative = key => {
        const value = Number(url.searchParams.get(key) ?? 0);
        if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid thread position.');
        return value;
      };
      const data = await readThreadWindow(t3, threadId, url.searchParams.has('itemId')
        ? { itemId: url.searchParams.get('itemId'), textOffset: nonnegative('textOffset') }
        : url.searchParams.get('window') === 'recent' ? { recent: true }
        : url.searchParams.has('beforePosition') ? { beforePosition: nonnegative('beforePosition') }
        : url.searchParams.has('afterPosition') ? { afterPosition: nonnegative('afterPosition') } : {});
      if (!store.get('discovery')?.projects.some(p => p.id === data.thread.projectId)) throw new Error('This thread is outside your connected project inventory. Refresh the T3 connection.');
      for (const item of data.items) if (item.type === 'assistant_message') rememberMedia(store, `${threadId}:${item.itemId}`, item.text);
      await readPublishedArtifacts(store, t3, `thread:${threadId}`, threadId, data.items);
      data.artifacts = store.get(`artifacts:thread:${threadId}`, []);
      return json(res, 200, data);
    }
    if (url.pathname === '/api/overview') {
      if (!overviewCache || Date.now() - Date.parse(overviewCache.checkedAt) > 60000 || url.searchParams.has('refresh')) {
        overviewRequest ??= overview(t3, store).then(data => { overviewCache = data; return data; }).finally(() => { overviewRequest = null; });
        await overviewRequest;
      }
      return json(res, 200, overviewCache);
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' }); res.write('data: {}\n\n');
      clients.add(res); pairing.stream(access.device, res); req.on('close', () => clients.delete(res)); return;
    }
    if (url.pathname === '/auth/callback') {
      await t3.finishAuth(url.searchParams); await t3.discover(); store.set('connectionError', null); engine.recover(); notify();
      res.writeHead(303, { location: '/?connected=1' }); res.end(); return;
    }
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
    const publicDir = existsSync(join(builtDir, 'index.html')) ? builtDir : fallbackDir;
    const path = resolve(publicDir, name);
    if (!path.startsWith(publicDir.endsWith(sep) ? publicDir : publicDir + sep) || !existsSync(path)) return json(res, 404, { error: 'Not found.' });
    if (name.startsWith('assets/')) res.setHeader('cache-control', 'private, max-age=86400');
    res.setHeader('content-type', { '.html': 'text/html; charset=utf-8', '.webmanifest': 'application/manifest+json', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' }[extname(name)] ?? 'application/octet-stream');
    res.end(readFileSync(path));
  } catch (error) {
    if (url.pathname === '/auth/callback') {
      store.set('connectionError', error.message); notify();
      // Never return codes, state, or tokens in a page or logs.
      res.writeHead(303, { location: `/?connectionError=${encodeURIComponent(error.message)}` }); res.end();
    } else json(res, error.status ?? 400, { error: error.message });
  }
});
server.listen(port, '127.0.0.1', () => { console.log(`Tot is ready at ${origin}`); engine.recover(); void pendingInputs.refresh(); void hapstackUpdates.check(); void engine.restoreReferences().catch(error => { store.set('tracking-recovery-error', error.message); notify(); }); });
const heartbeat = setInterval(() => { for (const response of clients) response.write(': heartbeat\n\n'); }, 25000);
const recovery = setInterval(() => { engine.recover(); void pendingInputs.refresh(); }, 5000);
const hapstackRefresh = setInterval(() => { void hapstackUpdates.check(); }, HAPSTACK_CHECK_MS);
hapstackRefresh.unref();
let refreshingPullRequests = false;
const pullRequestRefresh = setInterval(async () => {
  if (refreshingPullRequests || engine.stopped) return;
  refreshingPullRequests = true;
  try {
    const ids = new Set(store.get('pull-request-cards', []).filter(card => card.state !== 'merged' && card.state !== 'closed').map(card => card.workId));
    for (const id of ids) {
      const work = engine.work(id);
      if (!work) continue;
      // eslint-disable-next-line react-doctor/async-await-in-loop -- pull-request refresh shares one card store across works
      await syncPullRequests(store, t3, work);
    }
    if (ids.size) notify();
  } finally { refreshingPullRequests = false; }
}, 60000);
function close() { engine.stopped = true; pairing.close(); clearInterval(heartbeat); clearInterval(recovery); clearInterval(hapstackRefresh); clearInterval(pullRequestRefresh); for (const response of clients) response.end(); server.close(); }
process.on('SIGINT', close); process.on('SIGTERM', close);
