import type { TotState, Selection, Work, Preferences } from "../web/src/lib/api.ts";
type LegacySelection = Selection & { projectId?: string; projectTitle?: string };
type LegacyState = Omit<TotState, "selection"> & { selection: LegacySelection | null };
type Elements = {
  "#message": HTMLTextAreaElement;
  "#composer": HTMLFormElement;
  "#preferences-form": HTMLFormElement;
  "#composer button": HTMLButtonElement;
  "#settings": HTMLDialogElement;
  "#project": HTMLDialogElement;
};
function $<K extends keyof Elements>(selector: K): Elements[K];
function $(selector: string): HTMLElement;
function $(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}
const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
const icons = {
  project: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z"/>',
  settings:
    '<path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  chat: '<path d="M5 4h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-5 3V6a2 2 0 0 1 2-2Z"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
};
const icon = (name: keyof typeof icons) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
$("#project-button").innerHTML = icon("project");
$("#settings-button").innerHTML = icon("settings");
// Fallback client only; the web app reads the same choices from src/shared/companion.ts.
const colors: Record<string, string> = {
  blue: "#315fdc",
  sky: "#1f7ad9",
  teal: "#127f80",
  green: "#27836e",
  violet: "#8057c9",
  plum: "#a145a6",
  rose: "#c24e7b",
  coral: "#c94636",
  orange: "#c4501a",
  amber: "#a76b0a",
  silver: "#6b7280",
  graphite: "#4b5260",
};
let state: LegacyState;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let loadingState = false;
let draft = localStorage.getItem("tot:draft") ?? "";
let requestId = localStorage.getItem("tot:requestId") ?? crypto.randomUUID();
const prefs = (): Pick<
  Preferences,
  "appearance" | "color" | "motion" | "nickname" | "hapstack"
> => ({
  appearance: "pebble",
  color: "blue",
  motion: true,
  nickname: "Tot",
  hapstack: true,
  ...state?.preferences,
});
const name = () => prefs().nickname || "Tot";
const avatarAssets = {
  pebble: "/assets/tot-pebble-face.webp",
  bloom: "/assets/tot-loop-body-v2.webp",
  drop: "/assets/tot-drop-body-v2.webp",
};
const avatarNames = { pebble: "Pebble", bloom: "Loop", drop: "Drop" };
const avatar = (size = "", appearance = prefs().appearance, color = prefs().color) =>
  `<span class="avatar ${size} color-${color} ${prefs().motion ? "animated" : ""}"><img src="${avatarAssets[appearance as keyof typeof avatarAssets] ?? avatarAssets.pebble}" alt="" aria-hidden="true" width="256" height="256"></span>`;
function brand() {
  $(".brand").innerHTML = `${avatar("tiny")}<span>tot</span>`;
  document.documentElement.style.setProperty("--accent", colors[prefs().color]);
}
async function api<T>(path: string | URL | Request, body?: unknown): Promise<T> {
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json", "x-tot-request": "1" },
          body: JSON.stringify(body),
        },
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The request failed.");
  return data;
}
function notice(text: string | null) {
  clearTimeout(noticeTimer);
  $("#notice").textContent = text;
  $("#notice").hidden = false;
  noticeTimer = setTimeout(() => {
    $("#notice").hidden = true;
  }, 12000);
}
async function action<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    notice(e instanceof Error ? e.message : String(e));
  }
}
function safeLink(url: string) {
  return /^(https?:\/\/|t3-thread:\/\/v1\/)/.test(url) ? url : "#";
}
function inline(text: unknown) {
  return esc(text)
    .replace(
      /\[([^\]]+)\]\(([^\s)]+)\)/g,
      (_, label, url) =>
        `<a href="${esc(safeLink(url.replaceAll("&amp;", "&")))}" target="_blank" rel="noopener noreferrer">${label}</a>`,
    )
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}
function markdown(text: string) {
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((part: string) => {
      if (part.startsWith("```"))
        return `<pre><code>${esc(part.replace(/^```[^\n]*\n?/, "").replace(/```$/, ""))}</code></pre>`;
      return part
        .split("\n")
        .map((line: string) =>
          /^#{1,4} /.test(line)
            ? `<h3>${inline(line.replace(/^#+ /, ""))}</h3>`
            : /^[-*] /.test(line)
              ? `<div class="list-line">• <span>${inline(line.slice(2))}</span></div>`
              : line.trim()
                ? `<p>${inline(line)}</p>`
                : '<div class="paragraph-gap"></div>',
        )
        .join("");
    })
    .join("");
}
const workActive = () =>
  state?.work.find(
    (w: { status: string }) =>
      !["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(w.status),
  );
function relative(date: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(date)) / 1000);
  return seconds < 60
    ? "Just now"
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} min ago`
      : new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function workLink(threadId: string | null | undefined) {
  return threadId
    ? `<a class="text-link" href="t3-thread://v1/${esc(threadId)}">Open in T3 ${icon("arrow")}</a>`
    : "";
}
function connectionLine() {
  const c = state.connection;
  const expired = c && c.expiresAt < Date.now();
  return `<span class="connection ${!c || expired || !state.discovery ? "muted" : ""}"><i></i>${c ? (expired ? "Reconnect T3" : !state.discovery ? "Authorization saved" : "Connected to T3") : "T3 not connected"}</span>`;
}
function discoveryRows() {
  const d = state.discovery;
  return (["Codex", "Claude", "Grok", "Cursor"] as const)
    .map((label) => {
      const local = (state.local ?? []).find((l: { name: string }) => l.name === label);
      const drivers = { Codex: "codex", Claude: "claudeAgent", Grok: "grok", Cursor: "cursor" };
      const provider = d?.providers.find((p) => p.driverKind === drivers[label]);
      const installed = provider?.canRunChildTask || local?.installed;
      const ready = provider?.canRunChildTask;
      return `<div class="provider-row"><span class="provider-glyph">${label.slice(0, 1)}</span><div><strong>${label}</strong><small>${installed ? "Installed" : "Executable not found"} <span>•</span> ${provider ? "Configured in T3" : "Configuration unknown"}</small></div><span class="status ${ready ? "ready" : ""}">${ready ? "Ready in T3" : provider ? "Unavailable" : "Readiness unknown"}</span>${provider?.constraints?.length ? `<p class="provider-detail">${esc(provider.constraints.join(" "))}</p>` : ""}</div>`;
    })
    .join("");
}
function selectionForm() {
  const d = state.discovery!;
  const selection = state.selection;
  const providers = d.providers.filter((p) => p.canRunChildTask && p.models.length);
  return `<form id="selection-form" class="stack"><label for="provider">Main orchestrator</label><select id="provider" name="providerId" required><option value="">Choose a provider</option>${providers.map((p) => `<option value="${esc(p.providerInstanceId)}" ${selection?.providerId === p.providerInstanceId ? "selected" : ""}>${esc(p.displayName ?? p.driverKind)}</option>`).join("")}</select><label for="model">Model</label><select id="model" name="modelId" required></select><label for="selected-project">Connected project</label><select id="selected-project" name="projectId" required><option value="">Choose a T3 project</option>${d.projects.map((p) => `<option value="${esc(p.id)}" ${selection?.projectId === p.id ? "selected" : ""}>${esc(p.title)}</option>`).join("")}</select><p class="help">Tot can work locally in this project. T3 keeps its permission prompts; repository rules still apply.</p>${d.projectsNextCursor != null ? '<p class="help">Showing the first 100 projects returned by T3.</p>' : ""}<button class="primary" type="submit">${selection ? "Save orchestrator & project" : "Meet your Tot"}</button></form>`;
}
function connectionForm() {
  return `<form id="connection-form" class="stack"><label for="endpoint">T3 Code server</label><input id="endpoint" name="endpoint" type="url" value="${esc((location.hostname !== "127.0.0.1" && location.hostname !== "localhost" ? state.t3PublicEndpoint : null) ?? state.connection?.endpoint ?? "http://127.0.0.1:3773")}" required><p class="help">Continue to T3’s own connection screen to authorize Tot. No provider credentials go into chat. Choose approval-required access to allow local work.</p><button class="primary" type="submit">${state.connection ? "Reconnect with T3 Code" : "Connect with T3 Code"} ${icon("arrow")}</button></form>`;
}
function bindForms(root: ParentNode = document) {
  const form = root.querySelector<HTMLFormElement>("#connection-form");
  if (form)
    form.onsubmit = (event: { preventDefault: () => void }) => {
      event.preventDefault();
      action(async () => {
        const button = form.querySelector("button")!;
        button.disabled = true;
        try {
          const { url } = await api<{ url: string }>("/api/connect", {
            endpoint: form.querySelector<HTMLInputElement>("[name=endpoint]")!.value,
          });
          location.assign(url);
        } finally {
          button.disabled = false;
        }
      });
    };
  const selection = root.querySelector<HTMLFormElement>("#selection-form");
  if (selection) {
    const fillModels = () => {
      const provider = state.discovery!.providers.find(
        (p) =>
          p.providerInstanceId ===
          selection.querySelector<HTMLSelectElement>("[name=providerId]")!.value,
      );
      selection.querySelector<HTMLSelectElement>("[name=modelId]")!.innerHTML =
        '<option value="">Choose a model</option>' +
        (provider?.models ?? [])
          .map(
            (m) =>
              `<option value="${esc(m.id)}" ${state.selection?.providerId === provider?.providerInstanceId && state.selection?.modelId === m.id ? "selected" : ""}>${esc(m.label ?? m.id)}</option>`,
          )
          .join("");
    };
    selection.querySelector<HTMLSelectElement>("[name=providerId]")!.onchange = fillModels;
    fillModels();
    selection.onsubmit = (event: { preventDefault: () => void }) => {
      event.preventDefault();
      action(async () => {
        await api("/api/selection", Object.fromEntries(new FormData(selection)));
        $("#settings").close();
        await refresh();
      });
    };
  }
  root.querySelector("#refresh-discovery")?.addEventListener("click", () =>
    action(async () => {
      await api("/api/discover", {});
      await refresh();
      if ($("#settings").open) settings();
    }),
  );
}
function onboarding() {
  const connected = state.connection && state.discovery && state.connection.expiresAt > Date.now();
  $("#main").innerHTML =
    `<section class="onboarding ${connected ? "compact" : ""}"><div class="intro-mark">${avatar("large")}</div><h1>${connected ? "Meet your head developer." : "A head developer.<br>In your corner."}</h1><p class="intro-copy">${connected ? "Choose the model that leads your work." : `One conversation for the work ahead.<br>Let’s connect ${esc(name())} to your T3 workspace.`}</p><div class="setup-panel"><div class="panel-heading"><h2>${connected ? "Who should lead the work?" : "Start with your workspace"}</h2>${connectionLine()}</div>${connected ? selectionForm() : `${state.connection ? `<p class="help">Authorization is saved. If discovery failed, retry it without signing in again.</p><button id="refresh-discovery" class="secondary">Retry T3 discovery</button>${state.connectionError ? `<p class="error-text">${esc(state.connectionError)}</p>` : ""}` : ""}${connectionForm()}`}<details class="provider-discovery" ><summary>Available integrations <span>Detected locally; verified by T3</span></summary>${discoveryRows()}</details><div class="included"><span class="included-dot">${icon("check")}</span><div><strong>Hapstack comes with Tot</strong><small>Engineering workflows, ready from your first request. Optional in settings.</small></div></div></div><p class="setup-footer">Your conversation stays here. The work runs in T3.</p></section>`;
  bindForms($("#main"));
}
function workCard(w: Work) {
  const status = w.error
    ? "Connection needs attention"
    : w.status === "waiting"
      ? "Waiting in T3"
      : w.status === "completed"
        ? "Work complete"
        : w.status === "recovering"
          ? "Reconciling saved work"
          : `${esc(name())} is working`;
  return `<details class="work-card" id="work-${esc(w.id)}"><summary><span class="work-dot ${w.status === "completed" ? "done" : ""}"></span><span>${status}<small>${esc(w.request.slice(0, 90))}</small></span><span class="chevron">⌄</span></summary><div class="work-details">${w.error ? `<p class="error-text">${esc(w.error)}</p>` : ""}<dl><dt>State</dt><dd>${esc(w.status)}</dd><dt>Project</dt><dd>${esc(state.discovery?.projects.find((p) => p.id === w.project_id)?.title ?? w.project_id)}</dd><dt>Run</dt><dd>${esc(w.run_id ?? "Waiting for T3")}</dd></dl>${w.activity.map((a) => `<div class="activity-line"><i class="${esc(a.status)}"></i><span>${esc(a.title)}</span><small>${esc(a.status)}</small></div>`).join("")}${w.status === "waiting" ? '<p class="help">Open T3 to answer a question or permission prompt, then reconcile here.</p>' : ""}<div class="work-actions">${workLink(w.thread_id)}<button class="text-button reconcile">Reconcile saved work</button>${!["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(w.status) ? `<button class="text-button stop-work" data-id="${esc(w.id)}">Stop work</button>` : ""}</div></div></details>`;
}
function chat() {
  const active = workActive();
  const context = state.selection!;
  const history = state.messages;
  $("#main").innerHTML =
    `<section class="chat-shell"><div class="conversation-heading"><span class="project-tag">${icon("project")}${esc(context.projectTitle)}</span>${connectionLine()}</div><div id="conversation" class="conversation" aria-live="polite" aria-relevant="additions text">${history.length ? history.map((m) => `<article class="message ${m.role}">${m.role === "assistant" ? avatar("small") : ""}<div class="message-content"><div class="message-byline">${m.role === "user" ? "You" : esc(name())}<time>${relative(m.created_at)}</time></div><div class="prose">${markdown(m.text)}</div>${m.role === "assistant" && state.work.find((w) => w.id === m.work_id)?.thread_id ? `<div class="message-reference">${workLink(state.work.find((w) => w.id === m.work_id)?.thread_id)}</div>` : ""}</div></article>`).join("") : `<div class="welcome">${avatar("hero")}<h1>What are we working on?</h1><p>Tell me the outcome you need.<br>I’ll help carry it through.</p><button class="suggestion" id="first-request">Look at this project and suggest the next useful step ${icon("arrow")}</button></div>`}</div><div class="compose-area">${active ? workCard(active) : state.work[0] ? `<div class="last-work"><span class="status-dot"></span><span>Last work ${esc(state.work[0].status)}</span>${workLink(state.work[0].thread_id)}</div>` : ""}<form id="composer"><label class="sr-only" for="message">${active ? "Guide the current work" : `Message ${name()}`}</label><textarea id="message" rows="2" maxlength="30000" placeholder="${active ? "Add guidance to the current work…" : `Message ${esc(name())}…`}">${esc(draft)}</textarea><div class="compose-bottom"><span>${esc(context.modelTitle)}<span class="subtle-dot">·</span>${prefs().hapstack ? "Hapstack on" : "Hapstack off"}</span><button class="send" type="submit" aria-label="${active ? "Send guidance" : "Send message"}">${icon("send")}</button></div></form><p class="composer-note">${active ? "Guidance goes to the current T3 run. Approvals stay in T3." : "Local work through T3 Code. Shift + Enter for a new line."}</p></div></section>`;
  $("#message").oninput = () => {
    draft = $("#message").value;
    localStorage.setItem("tot:draft", draft);
  };
  $("#message").onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $("#composer").requestSubmit();
    }
  };
  $("#composer").onsubmit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    action(async () => {
      if (!draft.trim()) return;
      const button = $("#composer button");
      button.disabled = true;
      localStorage.setItem("tot:requestId", requestId);
      try {
        const current = workActive();
        await api(
          current ? "/api/steer" : "/api/message",
          current
            ? { workId: current.id, id: requestId, text: draft }
            : { id: requestId, text: draft },
        );
        draft = "";
        requestId = crypto.randomUUID();
        localStorage.removeItem("tot:draft");
        localStorage.removeItem("tot:requestId");
        await refresh();
        $("#message")?.focus();
      } finally {
        button.disabled = false;
      }
    });
  };
  $("#first-request")?.addEventListener("click", () => {
    draft =
      "Read this project’s instructions and README. Suggest the next useful step, with evidence. Do not edit files or launch subagents.";
    $("#message").value = draft;
    $("#message").focus();
  });
  bindWork();
}
function bindWork() {
  document.querySelectorAll<HTMLButtonElement>(".reconcile").forEach((button) => {
    button.onclick = () => action(() => api("/api/reconcile", {}));
  });
  document.querySelectorAll<HTMLButtonElement>(".stop-work").forEach((button) => {
    button.onclick = () => action(() => api("/api/interrupt", { workId: button.dataset.id }));
  });
}
function settings() {
  const p = prefs();
  $("#settings-content").innerHTML =
    `<section class="settings-section"><h3>Your Tot</h3><form id="preferences-form"><div class="avatar-picker">${(["pebble", "bloom", "drop"] as const).map((appearance) => `<label class="avatar-choice ${p.appearance === appearance ? "selected" : ""}"><input type="radio" name="appearance" value="${appearance}" ${p.appearance === appearance ? "checked" : ""}>${avatar("preview", appearance)}<span>${avatarNames[appearance]}</span></label>`).join("")}</div><fieldset class="color-picker"><legend>Color</legend>${Object.entries(
      colors,
    )
      .map(
        ([color, hex]) =>
          `<label class="color-choice ${p.color === color ? "selected" : ""}" style="--swatch:${hex}" title="${color}"><input type="radio" name="color" value="${color}" aria-label="${color}" ${p.color === color ? "checked" : ""}><span></span></label>`,
      )
      .join(
        "",
      )}</fieldset><label class="field-label" for="nickname">Name</label><input id="nickname" name="nickname" maxlength="32" value="${esc(p.nickname)}" required><label class="toggle-row"><span><strong>Gentle motion</strong><small>Bring your Tot to life. Respects reduced motion.</small></span><input name="motion" type="checkbox" ${p.motion ? "checked" : ""} role="switch"></label><label class="toggle-row"><span><strong>Use Hapstack</strong><small>Compact engineering briefs from bundled workflows. Applies to future requests.</small></span><input name="hapstack" type="checkbox" ${p.hapstack ? "checked" : ""} role="switch"></label><button class="primary" type="submit">Save preferences</button></form><p class="help">Hapstack ${esc(state.hapstack?.version)} · <a href="${esc(state.hapstack?.repository)}" target="_blank" rel="noopener">Source & attribution</a><br>Bundled workflow instructions. No global plugin installation is required. Native discovery depends on the provider.</p></section><section class="settings-section"><h3>Orchestrator & project</h3>${state.discovery && state.selection ? selectionForm() : '<p class="help">Choose the main model and project on the welcome screen.</p>'}<button id="refresh-discovery" class="text-button">Refresh from T3</button></section><section class="settings-section"><h3>T3 connection</h3>${connectionLine()}${state.selection ? connectionForm() : '<p class="help">Connection and model selection are on the welcome screen.</p>'}${state.connection ? `<p class="help">${esc(state.connection.version)}<br>Authorization expires ${new Date(state.connection.expiresAt).toLocaleString()}. Reconnect when required.</p>` : ""}<details class="provider-discovery"><summary>Integration details</summary>${discoveryRows()}</details></section><section class="settings-section"><h3>Local history</h3><p class="help">Conversation, project knowledge, goals and work references are saved on this device.</p><code class="data-path">${esc(state.dataDir)}</code></section>`;
  $("#preferences-form").onsubmit = (event) => {
    event.preventDefault();
    action(async () => {
      const form = $("#preferences-form");
      await api("/api/preferences", {
        appearance: form.querySelector<HTMLInputElement>("[name=appearance]")!.value,
        color: form.querySelector<HTMLInputElement>("[name=color]")!.value,
        nickname: form.querySelector<HTMLInputElement>("[name=nickname]")!.value,
        hapstack: form.querySelector<HTMLInputElement>("[name=hapstack]")!.checked,
        motion: form.querySelector<HTMLInputElement>("[name=motion]")!.checked,
      });
      await refresh();
      settings();
      notice("Preferences saved.");
    });
  };
  bindForms($("#settings-content"));
  if (!$("#settings").open) $("#settings").showModal();
}
function projectKnowledge() {
  const selection = state.selection;
  const knowledge = state.knowledge.find((k) => k.project_id === selection?.projectId);
  $("#project-content").innerHTML = selection
    ? `<h3>${esc(selection.projectTitle)}</h3><p class="help">Knowledge is scoped to this project and carried into new model sessions. The full conversation remains saved locally.</p><div class="prose">${knowledge ? markdown(knowledge.text) : "<p>Project knowledge will appear here as you work with Tot.</p>"}</div><h3>Goals & assignments</h3>${
        state.work
          .filter((w) => w.project_id === selection.projectId)
          .map(
            (w) =>
              `<div class="goal-row"><span>${esc(w.request.slice(0, 180))}</span><small>${esc(w.status)}</small>${workLink(w.thread_id)}</div>`,
          )
          .join("") || '<p class="help">Your first assignment starts a retained work record.</p>'
      }`
    : "<p>Choose a project to start building shared knowledge.</p>";
  $("#project").showModal();
}
function render() {
  if (!state) return;
  const focus = document.activeElement?.id;
  const start = $("#message")?.selectionStart;
  const end = $("#message")?.selectionEnd;
  const openWork = [...document.querySelectorAll<HTMLDetailsElement>(".work-card[open]")].map(
    (e) => e.id,
  );
  const previous = $("#conversation");
  const scroll = previous?.scrollTop ?? 0;
  const atBottom =
    !previous || previous.scrollHeight - previous.scrollTop - previous.clientHeight < 80;
  brand();
  if (!state.selection) onboarding();
  else chat();
  for (const id of openWork)
    if (document.getElementById(id))
      (document.getElementById(id) as HTMLDetailsElement).open = true;
  if (focus === "message" && $("#message")) {
    $("#message").focus({ preventScroll: true });
    $("#message").setSelectionRange(start ?? 0, end ?? 0);
  }
  if ($("#conversation"))
    $("#conversation").scrollTop = atBottom ? $("#conversation").scrollHeight : scroll;
}
let queuedRefresh = false;
async function refresh() {
  if (loadingState) {
    queuedRefresh = true;
    return;
  }
  loadingState = true;
  queuedRefresh = false;
  try {
    state = await api<LegacyState>("/api/state");
    render();
  } finally {
    loadingState = false;
    if (queuedRefresh) void refresh();
  }
}
$("#settings-button").onclick = settings;
$("#project-button").onclick = projectKnowledge;
document.querySelectorAll<HTMLButtonElement>(".close-dialog").forEach((button) => {
  button.onclick = () => button.closest("dialog")!.close();
});
const events = new EventSource("/api/events");
events.addEventListener("change", () => action(refresh));
events.addEventListener("open", () => action(refresh));
await action(refresh);
const params = new URLSearchParams(location.search);
if (params.has("connectionError")) notice(params.get("connectionError"));
history.replaceState(null, "", "/");
