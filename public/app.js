const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icons = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  project: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z"/>',
  settings: '<path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  chat: '<path d="M5 4h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-5 3V6a2 2 0 0 1 2-2Z"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
$('#overview-button').innerHTML = icon('overview'); $('#project-button').innerHTML = icon('project'); $('#settings-button').innerHTML = icon('settings');
const colors = { blue: '#315fdc', violet: '#8057c9', green: '#27836e', rose: '#c24e7b' };
let state; let view = 'chat'; let overviewData = null; let overviewLoading = false; let noticeTimer; let loadingState = false;
let draft = localStorage.getItem('tot:draft') ?? ''; let requestId = localStorage.getItem('tot:requestId') ?? crypto.randomUUID();
let lastInteraction = Date.now(); let idleTimer;
const prefs = () => ({ appearance: 'orbit', color: 'blue', motion: true, nickname: 'Tot', hapstack: true, ...(state?.preferences ?? {}) });
const name = () => prefs().nickname || 'Tot';
const avatarAssets = { orbit: '/assets/tot-knot.png', pebble: '/assets/tot-pebble.png', bloom: '/assets/tot-loop.png' };
const avatarNames = { orbit: 'Knot', pebble: 'Pebble', bloom: 'Loop' };
const avatar = (size = '', appearance = prefs().appearance, color = prefs().color) => `<span class="avatar ${size} color-${color} ${prefs().motion ? 'animated' : ''}"><img src="${avatarAssets[appearance] ?? avatarAssets.orbit}" alt="" aria-hidden="true" width="256" height="256"></span>`;
function brand() {
  $('.brand').innerHTML = `${avatar('tiny')}<span>tot</span>`;
  document.documentElement.style.setProperty('--accent', colors[prefs().color]);
  document.querySelector('link[rel="icon"]').href = avatarAssets[prefs().appearance] ?? avatarAssets.orbit;
}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-tot-request': '1' }, body: JSON.stringify(body) });
  const data = await response.json(); if (!response.ok) throw new Error(data.error ?? 'The request failed.'); return data;
}
function notice(text) { clearTimeout(noticeTimer); $('#notice').textContent = text; $('#notice').hidden = false; noticeTimer = setTimeout(() => { $('#notice').hidden = true; }, 12000); }
async function action(fn) { try { return await fn(); } catch (e) { notice(e.message); } }
function safeLink(url) { return /^(https?:\/\/|t3-thread:\/\/v1\/)/.test(url) ? url : '#'; }
function inline(text) {
  return esc(text).replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (_, label, url) => `<a href="${esc(safeLink(url.replaceAll('&amp;', '&')))}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}
function markdown(text) {
  return text.split(/(```[\s\S]*?```)/g).map(part => {
    if (part.startsWith('```')) return `<pre><code>${esc(part.replace(/^```[^\n]*\n?/, '').replace(/```$/, ''))}</code></pre>`;
    return part.split('\n').map(line => /^#{1,4} /.test(line) ? `<h3>${inline(line.replace(/^#+ /, ''))}</h3>` : /^[-*] /.test(line) ? `<div class="list-line">• <span>${inline(line.slice(2))}</span></div>` : line.trim() ? `<p>${inline(line)}</p>` : '<div class="paragraph-gap"></div>').join('');
  }).join('');
}
const workActive = () => state?.work.find(w => !['completed', 'failed', 'interrupted', 'cancelled', 'rolled_back'].includes(w.status));
function relative(date) { const seconds = Math.max(0, (Date.now() - Date.parse(date)) / 1000); return seconds < 60 ? 'Just now' : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : new Date(date).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function workLink(threadId) { return threadId ? `<a class="text-link" href="t3-thread://v1/${esc(threadId)}">Open in T3 ${icon('arrow')}</a>` : ''; }
function connectionLine() {
  const c = state.connection; const expired = c && c.expiresAt < Date.now();
  return `<span class="connection ${!c || expired || !state.discovery ? 'muted' : ''}"><i></i>${c ? expired ? 'Reconnect T3' : !state.discovery ? 'Authorization saved' : 'Connected to T3' : 'T3 not connected'}</span>`;
}
function discoveryRows() {
  const d = state.discovery;
  return ['Codex', 'Claude', 'Grok', 'Cursor'].map(label => {
    const local = state.local.find(l => l.name === label);
    const drivers = { Codex: 'codex', Claude: 'claudeAgent', Grok: 'grok', Cursor: 'cursor' };
    const provider = d?.providers.find(p => p.driverKind === drivers[label]);
    const installed = provider?.canRunChildTask || local?.installed;
    const ready = provider?.canRunChildTask;
    return `<div class="provider-row"><span class="provider-glyph">${label.slice(0, 1)}</span><div><strong>${label}</strong><small>${installed ? 'Installed' : 'Executable not found'} <span>•</span> ${provider ? 'Configured in T3' : 'Configuration unknown'}</small></div><span class="status ${ready ? 'ready' : ''}">${ready ? 'Ready in T3' : provider ? 'Unavailable' : 'Readiness unknown'}</span>${provider?.constraints?.length ? `<p class="provider-detail">${esc(provider.constraints.join(' '))}</p>` : ''}</div>`;
  }).join('');
}
function selectionForm() {
  const d = state.discovery; const selection = state.selection;
  const providers = d.providers.filter(p => p.canRunChildTask && p.models.length);
  return `<form id="selection-form" class="stack"><label for="provider">Main orchestrator</label><select id="provider" name="providerId" required><option value="">Choose a provider</option>${providers.map(p => `<option value="${esc(p.providerInstanceId)}" ${selection?.providerId === p.providerInstanceId ? 'selected' : ''}>${esc(p.displayName ?? p.driverKind)}</option>`).join('')}</select><label for="model">Model</label><select id="model" name="modelId" required></select><label for="selected-project">Connected project</label><select id="selected-project" name="projectId" required><option value="">Choose a T3 project</option>${d.projects.map(p => `<option value="${esc(p.id)}" ${selection?.projectId === p.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select><p class="help">Tot can work locally in this project. T3 keeps its permission prompts; repository rules still apply.</p>${d.projectsNextCursor != null ? '<p class="help">Showing the first 100 projects returned by T3.</p>' : ''}<button class="primary" type="submit">${selection ? 'Save orchestrator & project' : 'Meet your Tot'}</button></form>`;
}
function connectionForm() {
  return `<form id="connection-form" class="stack"><label for="endpoint">T3 Code server</label><input id="endpoint" name="endpoint" type="url" value="${esc((location.hostname !== '127.0.0.1' && location.hostname !== 'localhost' ? state.t3PublicEndpoint : null) ?? state.connection?.endpoint ?? 'http://127.0.0.1:3773')}" required><p class="help">Continue to T3’s own connection screen to authorize Tot. No provider credentials go into chat. Choose approval-required access to allow local work.</p><button class="primary" type="submit">${state.connection ? 'Reconnect with T3 Code' : 'Connect with T3 Code'} ${icon('arrow')}</button></form>`;
}
function bindForms(root = document) {
  const form = root.querySelector('#connection-form');
  if (form) form.onsubmit = event => { event.preventDefault(); action(async () => { const button = form.querySelector('button'); button.disabled = true; try { const { url } = await api('/api/connect', { endpoint: form.endpoint.value }); location.assign(url); } finally { button.disabled = false; } }); };
  const selection = root.querySelector('#selection-form');
  if (selection) {
    const fillModels = () => {
      const provider = state.discovery.providers.find(p => p.providerInstanceId === selection.providerId.value);
      selection.modelId.innerHTML = '<option value="">Choose a model</option>' + (provider?.models ?? []).map(m => `<option value="${esc(m.id)}" ${state.selection?.providerId === provider.providerInstanceId && state.selection?.modelId === m.id ? 'selected' : ''}>${esc(m.label ?? m.id)}</option>`).join('');
    };
    selection.providerId.onchange = fillModels; fillModels();
    selection.onsubmit = event => { event.preventDefault(); action(async () => { await api('/api/selection', Object.fromEntries(new FormData(selection))); $('#settings').close(); await refresh(); }); };
  }
  root.querySelector('#refresh-discovery')?.addEventListener('click', () => action(async () => { await api('/api/discover', {}); await refresh(); if ($('#settings').open) settings(); }));
}
function onboarding() {
  const connected = state.connection && state.discovery && state.connection.expiresAt > Date.now();
  $('#main').innerHTML = `<section class="onboarding ${connected ? 'compact' : ''}"><div class="intro-mark">${avatar('large')}</div><h1>${connected ? 'Meet your head developer.' : 'A head developer.<br>In your corner.'}</h1><p class="intro-copy">${connected ? 'Choose the model that leads your work.' : `One conversation for the work ahead.<br>Let’s connect ${esc(name())} to your T3 workspace.`}</p><div class="setup-panel"><div class="panel-heading"><h2>${connected ? 'Who should lead the work?' : 'Start with your workspace'}</h2>${connectionLine()}</div>${connected ? selectionForm() : `${state.connection ? `<p class="help">Authorization is saved. If discovery failed, retry it without signing in again.</p><button id="refresh-discovery" class="secondary">Retry T3 discovery</button>${state.connectionError ? `<p class="error-text">${esc(state.connectionError)}</p>` : ''}` : ''}${connectionForm()}`}<details class="provider-discovery" ><summary>Available integrations <span>Detected locally; verified by T3</span></summary>${discoveryRows()}</details><div class="included"><span class="included-dot">${icon('check')}</span><div><strong>Hapstack comes with Tot</strong><small>Engineering workflows, ready from your first request. Optional in settings.</small></div></div></div><p class="setup-footer">Your conversation stays here. The work runs in T3.</p></section>`;
  bindForms($('#main'));
}
function workCard(w) {
  const status = w.error ? 'Connection needs attention' : w.status === 'waiting' ? 'Waiting in T3' : w.status === 'completed' ? 'Work complete' : w.status === 'recovering' ? 'Reconciling saved work' : `${esc(name())} is working`;
  return `<details class="work-card" id="work-${esc(w.id)}"><summary><span class="work-dot ${w.status === 'completed' ? 'done' : ''}"></span><span>${status}<small>${esc(w.request.slice(0, 90))}</small></span><span class="chevron">⌄</span></summary><div class="work-details">${w.error ? `<p class="error-text">${esc(w.error)}</p>` : ''}<dl><dt>State</dt><dd>${esc(w.status)}</dd><dt>Project</dt><dd>${esc(state.discovery?.projects.find(p => p.id === w.project_id)?.title ?? w.project_id)}</dd><dt>Run</dt><dd>${esc(w.run_id ?? 'Waiting for T3')}</dd></dl>${w.activity.map(a => `<div class="activity-line"><i class="${esc(a.status)}"></i><span>${esc(a.title)}</span><small>${esc(a.status)}</small></div>`).join('')}${w.status === 'waiting' ? '<p class="help">Open T3 to answer a question or permission prompt, then reconcile here.</p>' : ''}<div class="work-actions">${workLink(w.thread_id)}<button class="text-button reconcile">Reconcile saved work</button>${!['completed', 'failed', 'interrupted', 'cancelled', 'rolled_back'].includes(w.status) ? `<button class="text-button stop-work" data-id="${esc(w.id)}">Stop work</button>` : ''}</div></div></details>`;
}
function chat() {
  const active = workActive();
  const context = state.selection;
  const history = state.messages;
  $('#main').innerHTML = `<section class="chat-shell"><div class="conversation-heading"><span class="project-tag">${icon('project')}${esc(context.projectTitle)}</span>${connectionLine()}</div><div id="conversation" class="conversation" aria-live="polite" aria-relevant="additions text">${history.length ? history.map(m => `<article class="message ${m.role}">${m.role === 'assistant' ? avatar('small') : ''}<div class="message-content"><div class="message-byline">${m.role === 'user' ? 'You' : esc(name())}<time>${relative(m.created_at)}</time></div><div class="prose">${markdown(m.text)}</div>${m.role === 'assistant' && state.work.find(w => w.id === m.work_id)?.thread_id ? `<div class="message-reference">${workLink(state.work.find(w => w.id === m.work_id).thread_id)}</div>` : ''}</div></article>`).join('') : `<div class="welcome">${avatar('hero')}<h1>What are we working on?</h1><p>Tell me the outcome you need.<br>I’ll help carry it through.</p><button class="suggestion" id="first-request">Look at this project and suggest the next useful step ${icon('arrow')}</button></div>`}</div><div class="compose-area">${active ? workCard(active) : state.work[0] ? `<div class="last-work"><span class="status-dot"></span><span>Last work ${esc(state.work[0].status)}</span>${workLink(state.work[0].thread_id)}</div>` : ''}<form id="composer"><label class="sr-only" for="message">${active ? 'Guide the current work' : `Message ${name()}`}</label><textarea id="message" rows="2" maxlength="30000" placeholder="${active ? 'Add guidance to the current work…' : `Message ${esc(name())}…`}">${esc(draft)}</textarea><div class="compose-bottom"><span>${esc(context.modelTitle)}<span class="subtle-dot">·</span>${prefs().hapstack ? 'Hapstack on' : 'Hapstack off'}</span><button class="send" type="submit" aria-label="${active ? 'Send guidance' : 'Send message'}">${icon('send')}</button></div></form><p class="composer-note">${active ? 'Guidance goes to the current T3 run. Approvals stay in T3.' : 'Local work through T3 Code. Shift + Enter for a new line.'}</p></div></section>`;
  $('#message').oninput = event => { draft = event.target.value; localStorage.setItem('tot:draft', draft); };
  $('#message').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('#composer').requestSubmit(); } };
  $('#composer').onsubmit = event => { event.preventDefault(); action(async () => {
    if (!draft.trim()) return;
    const button = $('#composer button'); button.disabled = true;
    localStorage.setItem('tot:requestId', requestId);
    try {
      const current = workActive();
      await api(current ? '/api/steer' : '/api/message', current ? { workId: current.id, id: requestId, text: draft } : { id: requestId, text: draft });
      draft = ''; requestId = crypto.randomUUID(); localStorage.removeItem('tot:draft'); localStorage.removeItem('tot:requestId'); await refresh(); $('#message')?.focus();
    } finally { button.disabled = false; }
  }); };
  $('#first-request')?.addEventListener('click', () => { draft = 'Read this project’s instructions and README. Suggest the next useful step, with evidence. Do not edit files or launch subagents.'; $('#message').value = draft; $('#message').focus(); });
  bindWork();
}
function bindWork() {
  document.querySelectorAll('.reconcile').forEach(button => { button.onclick = () => action(() => api('/api/reconcile', {})); });
  document.querySelectorAll('.stop-work').forEach(button => { button.onclick = () => action(() => api('/api/interrupt', { workId: button.dataset.id })); });
}
function settings() {
  const p = prefs();
  $('#settings-content').innerHTML = `<section class="settings-section"><h3>Your Tot</h3><form id="preferences-form"><div class="avatar-picker">${['orbit', 'pebble', 'bloom'].map(appearance => `<label class="avatar-choice ${p.appearance === appearance ? 'selected' : ''}"><input type="radio" name="appearance" value="${appearance}" ${p.appearance === appearance ? 'checked' : ''}>${avatar('preview', appearance)}<span>${avatarNames[appearance]}</span></label>`).join('')}</div><fieldset class="color-picker"><legend>Color</legend>${Object.entries(colors).map(([color, hex]) => `<label class="color-choice ${p.color === color ? 'selected' : ''}" style="--swatch:${hex}" title="${color}"><input type="radio" name="color" value="${color}" aria-label="${color}" ${p.color === color ? 'checked' : ''}><span></span></label>`).join('')}</fieldset><label class="field-label" for="nickname">Name</label><input id="nickname" name="nickname" maxlength="32" value="${esc(p.nickname)}" required><label class="toggle-row"><span><strong>Gentle motion</strong><small>Bring your Tot to life. Respects reduced motion.</small></span><input name="motion" type="checkbox" ${p.motion ? 'checked' : ''} role="switch"></label><label class="toggle-row"><span><strong>Use Hapstack</strong><small>Compact engineering briefs from bundled workflows. Applies to future requests.</small></span><input name="hapstack" type="checkbox" ${p.hapstack ? 'checked' : ''} role="switch"></label><button class="primary" type="submit">Save preferences</button></form><p class="help">Hapstack ${esc(state.hapstack.version)} · <a href="${esc(state.hapstack.repository)}" target="_blank" rel="noopener">Source & attribution</a><br>Bundled workflow instructions. No global plugin installation is required. Native discovery depends on the provider.</p></section><section class="settings-section"><h3>Orchestrator & project</h3>${state.discovery && state.selection ? selectionForm() : '<p class="help">Choose the main model and project on the welcome screen.</p>'}<button id="refresh-discovery" class="text-button">Refresh from T3</button></section><section class="settings-section"><h3>T3 connection</h3>${connectionLine()}${state.selection ? connectionForm() : '<p class="help">Connection and model selection are on the welcome screen.</p>'}${state.connection ? `<p class="help">${esc(state.connection.version)}<br>Authorization expires ${new Date(state.connection.expiresAt).toLocaleString()}. Reconnect when required.</p>` : ''}<details class="provider-discovery"><summary>Integration details</summary>${discoveryRows()}</details></section><section class="settings-section"><h3>Local history</h3><p class="help">Conversation, project knowledge, goals and work references are saved on this device.</p><code class="data-path">${esc(state.dataDir)}</code></section>`;
  $('#preferences-form').onsubmit = event => { event.preventDefault(); action(async () => {
    const form = event.currentTarget;
    await api('/api/preferences', { appearance: form.appearance.value, color: form.color.value, nickname: form.nickname.value, hapstack: form.hapstack.checked, motion: form.motion.checked });
    await refresh(); settings(); notice('Preferences saved.');
  }); };
  bindForms($('#settings-content')); if (!$('#settings').open) $('#settings').showModal();
}
function projectKnowledge() {
  const selection = state.selection;
  const knowledge = state.knowledge.find(k => k.project_id === selection?.projectId);
  $('#project-content').innerHTML = selection ? `<h3>${esc(selection.projectTitle)}</h3><p class="help">Knowledge is scoped to this project and carried into new model sessions. The full conversation remains saved locally.</p><div class="prose">${knowledge ? markdown(knowledge.text) : '<p>Project knowledge will appear here as you work with Tot.</p>'}</div><h3>Goals & assignments</h3>${state.work.filter(w => w.project_id === selection.projectId).map(w => `<div class="goal-row"><span>${esc(w.request.slice(0, 180))}</span><small>${esc(w.status)}</small>${workLink(w.thread_id)}</div>`).join('') || '<p class="help">Your first assignment starts a retained work record.</p>'}` : '<p>Choose a project to start building shared knowledge.</p>';
  $('#project').showModal();
}
async function openOverview(refresh = false) {
  if (!state?.selection) return;
  view = 'overview'; render();
  if (overviewLoading) return;
  overviewLoading = true;
  try { overviewData = await api('/api/overview' + (refresh ? '?refresh=1' : '')); }
  catch (e) { notice(e.message); }
  finally { overviewLoading = false; if (view === 'overview') render(); }
}
function overview() {
  const d = overviewData;
  $('#main').innerHTML = `<section class="overview-shell"><div class="overview-heading"><div><span class="view-label">Across your T3 workspace</span><h1>The work at a glance.</h1><p>${d ? `Updated ${relative(d.checkedAt).toLowerCase()}` : 'Reading the live T3 workspace…'}</p></div><button id="return-chat" class="secondary">${icon('chat')} Back to conversation</button></div>${d ? `<div class="overview-stats"><div><strong>${d.running}</strong><span>Threads active</span></div><div><strong>${d.waiting}</strong><span>Waiting for input</span></div><div><strong>${d.projects.filter(p => p.changes > 0).length}</strong><span>Projects with local changes</span></div></div><div class="overview-section-heading"><h2>Projects</h2><button class="text-button" id="refresh-overview">Refresh</button></div><div class="project-list">${d.projects.map(p => `<details class="project-overview"><summary><span class="project-symbol">${icon('project')}</span><span class="project-name">${esc(p.title)}<small>${p.error ? 'T3 data unavailable' : `${p.running} active · ${p.waiting} waiting`}</small></span><span class="change-count">${p.changes == null ? 'Changes unknown' : p.changes ? `${p.changes} changed files` : 'Working tree clean'}</span><span class="pr-count">${p.prs.length} linked PR${p.prs.length === 1 ? '' : 's'}</span><span>⌄</span></summary><div class="project-overview-details">${p.error || p.gitError ? `<p class="error-text">${esc(p.error ?? p.gitError)}</p>` : ''}<code>${esc(p.workspaceRoot)}</code>${p.prs.map(pr => `<a class="pr-link" href="${esc(safeLink(pr.url))}" target="_blank" rel="noopener">PR #${esc(pr.number)} ${icon('arrow')}</a>`).join('')}${p.threads.map(t => `<div class="thread-row"><a href="t3-thread://v1/${esc(t.id)}">${esc(t.title)}</a><span class="status ${t.status === 'running' ? 'ready' : ''}">${esc(t.status)}</span></div>`).join('') || '<p class="help">No active T3 threads.</p>'}</div></details>`).join('')}</div><h2 class="goals-heading">Goals with Tot</h2>${d.goals.length ? d.goals.slice(0, 20).map(g => `<div class="goal-row"><span>${esc(g.request.slice(0, 160))}</span><small>${esc(g.status)}</small>${workLink(g.threadId)}</div>`).join('') : '<p class="help">Goals and unfinished work will stay here as you assign them.</p>'}<p class="overview-limit">${esc(d.limits)} This view reads metadata without starting a model turn.</p>` : '<div class="loading-line"><span class="work-dot"></span> Reading projects and activity from T3…</div>'}</section>`;
  $('#return-chat').onclick = () => { view = 'chat'; lastInteraction = Date.now(); scheduleIdle(); render(); };
  $('#refresh-overview')?.addEventListener('click', () => openOverview(true));
}
function render() {
  if (!state) return;
  const focus = document.activeElement?.id; const start = $('#message')?.selectionStart; const end = $('#message')?.selectionEnd;
  const openWork = [...document.querySelectorAll('.work-card[open]')].map(e => e.id);
  const previous = $('#conversation'); const scroll = previous?.scrollTop ?? 0; const atBottom = !previous || previous.scrollHeight - previous.scrollTop - previous.clientHeight < 80;
  brand(); if (!state.selection) onboarding(); else if (view === 'overview') overview(); else chat();
  for (const id of openWork) if (document.getElementById(id)) document.getElementById(id).open = true;
  if (focus === 'message' && $('#message')) { $('#message').focus({ preventScroll: true }); $('#message').setSelectionRange(start, end); }
  if ($('#conversation')) $('#conversation').scrollTop = atBottom ? $('#conversation').scrollHeight : scroll;
}
async function refresh() { if (loadingState) return; loadingState = true; try { state = await api('/api/state'); render(); } finally { loadingState = false; } }
function scheduleIdle() { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (state?.selection && view === 'chat' && Date.now() - lastInteraction >= 900000 && !document.querySelector('dialog[open]')) void openOverview(); }, Math.max(1, 900000 - (Date.now() - lastInteraction))); }
for (const event of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']) document.addEventListener(event, () => { lastInteraction = Date.now(); scheduleIdle(); }, { passive: true });
$('#overview-button').onclick = () => view === 'overview' ? (view = 'chat', render()) : action(() => openOverview());
$('#settings-button').onclick = settings;
$('#project-button').onclick = projectKnowledge;
document.querySelectorAll('.close-dialog').forEach(button => { button.onclick = () => button.closest('dialog').close(); });
const events = new EventSource('/api/events'); events.addEventListener('change', () => action(refresh)); events.addEventListener('open', () => action(refresh));
await action(refresh); scheduleIdle();
const params = new URLSearchParams(location.search); if (params.has('connectionError')) notice(params.get('connectionError')); history.replaceState(null, '', '/');
