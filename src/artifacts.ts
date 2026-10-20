import type { T3 } from "./t3.ts";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, sep } from "node:path";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { localWorkerConnection } from "./provider/host-source.ts";
import type { Store } from "./store.ts";

const types = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
export function localMediaPath(source: string | URL) {
  try {
    const path = source.startsWith("file:") ? new URL(source).pathname : source;
    const decoded = decodeURIComponent(path);
    return isAbsolute(decoded) && types[extname(decoded).toLowerCase()] ? decoded : null;
  } catch {
    return null;
  }
}

// A media reference published by the assistant is an allowlist entry, never a general file reader.
export function rememberMedia(store: Store, messageId: string, text: string) {
  const sources = [
    ...String(text).matchAll(/!\[[^\]\n]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g),
  ].map((m) => m[1] ?? m[2]);
  const paths = [...new Set(sources.filter(localMediaPath))];
  if (JSON.stringify(store.get(`media-message:${messageId}`, [])) !== JSON.stringify(paths))
    store.set(`media-message:${messageId}`, paths);
}

function mediaFile(store: Store, source) {
  const path = localMediaPath(source);
  if (!path) throw new Error("Unsupported media reference.");
  const real = realpathSync(path);
  const projects = localWorkerConnection(store.get("connection"))
    ? (store.get("discovery")?.projects ?? [])
    : [];
  const roots = [
    ...projects.map((p) => p.workspaceRoot),
    "/tmp",
    `${homedir()}/.codex/generated_images`,
    `${homedir()}/.t3/userdata/attachments`,
  ].filter(Boolean);
  if (!roots.some((root) => real.startsWith(root.replace(/\/$/, "") + sep)))
    throw new Error("This media is outside the connected local workspaces.");
  const info = statSync(real);
  if (!info.isFile() || info.size > 40 * 1024 * 1024)
    throw new Error("Media must be a file up to 40 MB.");
  return {
    bytes: readFileSync(real),
    mimeType: types[extname(real).toLowerCase()] ?? types[extname(path).toLowerCase()],
  };
}

export function readMedia(store: Store, messageId: string | null, source: string | null) {
  const message = store.all("messages", "id=? AND role='assistant'", messageId)[0];
  if (message) rememberMedia(store, messageId, message.text);
  if (
    !localMediaPath(source) ||
    !store
      .get(`media-message:${messageId}`, [])
      .some((ref) => localMediaPath(ref) === localMediaPath(source))
  )
    throw new Error("This media was not published in the selected message.");
  const backend = message && store.get(`work-source:${message.work_id}`)?.backend;
  if (
    !["tot-t3", "tot-provider"].includes(backend) &&
    !localWorkerConnection(store.get("connection"))
  )
    throw new Error("Remote T3 media paths are not files on the Tot host.");
  return mediaFile(store, source);
}

function toolOutput(value: string) {
  if (typeof value === "string") {
    try {
      return toolOutput(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  if (value.htmlRender) return value.htmlRender;
  if (value.structuredContent) return toolOutput(value.structuredContent);
  for (const entry of value.content ?? []) {
    const found = toolOutput(entry.text);
    if (found) return found;
  }
  return null;
}

// Read the supported html_render tool's published input/output, without T3 private storage access.
export function captureArtifacts(store: Store, workId: string, items) {
  const refs = new Map(store.get(`artifacts:${workId}`, []).map((a) => [a.id, a]));
  for (const item of items) {
    if (item.type !== "dynamic_tool" || !/completed|succeeded/.test(item.status ?? "")) continue;
    let tool;
    try {
      tool = JSON.parse(item.text);
    } catch {
      continue;
    }
    if (!/(?:^|[_.:/-])html_render$/.test(tool.toolName ?? "")) continue;
    let input = tool.input;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        continue;
      }
    }
    const published = toolOutput(tool.output);
    if (!published?.attachmentId || typeof input?.html !== "string" || input.html.length > 512000)
      continue;
    const old = [...refs.values()].find((ref) => ref.itemId === item.itemId);
    const id =
      old?.id ??
      createHash("sha256")
        .update(`${item.sourceThreadId ?? workId}:${published.attachmentId}`)
        .digest("hex");
    if (refs.has(id) && refs.get(id).attachmentId) continue;
    // Match T3's self-contained-document contract for local image references.
    const html = input.html.replace(
      /(?:file:\/\/)?\/(?:[^\s"'<>`()[\]{};]+\/)*[^\s"'<>`()[\]{};]+\.(?:png|jpe?g|webp|gif|svg)\b/gi,
      (source) => {
        if (!localWorkerConnection(store.get("connection"))) return source;
        try {
          const media = mediaFile(store, source);
          return `data:${media.mimeType};base64,${media.bytes.toString("base64")}`;
        } catch {
          return source;
        }
      },
    );
    store.set(`artifact:${id}`, { html });
    store.set(`artifact-item:${workId}:${item.itemId}`, true);
    const heights = Array.isArray(published.heights)
      ? published.heights
          .filter(
            (pair) =>
              Array.isArray(pair) &&
              pair.length === 2 &&
              pair.every(Number.isFinite) &&
              pair[0] > 0,
          )
          .slice(0, 24)
          .sort((a: number[], b: number[]) => a[0] - b[0])
      : undefined;
    refs.set(id, {
      id,
      itemId: item.itemId,
      attachmentId: published.attachmentId,
      runId: item.runId,
      position: item.position,
      threadId: item.sourceThreadId,
      createdAt: item.createdAt ?? item.updatedAt,
      title: String(published.title ?? input.title ?? "Visualization").slice(0, 200),
      height: Math.min(2000, Math.max(80, Number(published.height) || 480)),
      ...(heights?.length ? { heights } : {}),
    });
  }
  store.set(`artifacts:${workId}`, [...refs.values()]);
}

// T3 projects html_render as its own timeline entry, not an assistant text item.
// Keep that identity in Tot too; tool and assistant IDs are deliberately different.
export function persistArtifactMessages(store: Store, work: WorkRow, environmentId?: string) {
  for (const artifact of store.get(`artifacts:${work.id}`, [])) {
    const key =
      `thread-visual:${artifact.threadId ?? work.thread_id}:${artifact.itemId ?? artifact.attachmentId ?? artifact.id}` as const;
    const id = store.get(key) ?? `visual:${artifact.id}`;
    const existing = store.all("messages", "id=?", id)[0];
    if (existing && existing.work_id !== work.id) continue;
    if (!existing)
      store.put("messages", {
        id,
        project_id: work.project_id,
        role: "assistant",
        text: "",
        work_id: work.id,
        created_at: artifact.createdAt ?? work.updated_at,
      });
    store.set(key, id);
    store.set(`message-artifacts:${id}`, [artifact.id]);
    store.set(`message-source:${id}`, {
      itemId: artifact.itemId,
      runId: artifact.runId ?? work.run_id,
      position: artifact.position,
      kind: "html-render",
      streaming: false,
    });
    if (environmentId) store.set(`message-environment:${id}`, environmentId);
  }
}

export function messageArtifacts(store: Pick<Store, "get">, message: MessageRow) {
  if (message.role !== "assistant" || !message.work_id) return [];
  const ids = new Set(store.get(`message-artifacts:${message.id}`, []));
  return store
    .get(`artifacts:${message.work_id}`, [])
    .filter((artifact: { id: unknown }) => ids.has(artifact.id));
}

export async function readPublishedArtifacts(
  store: Store,
  t3: T3,
  workId: string,
  threadId: string,
  items,
) {
  const visuals = [];
  for (const item of items) {
    if (
      item.type !== "dynamic_tool" ||
      !/completed|succeeded/.test(item.status ?? "") ||
      !item.text?.includes("html_render") ||
      store.get(`artifact-item:${workId}:${item.itemId}`)
    )
      continue;
    let full = { ...item };
    while (full.nextTextOffset != null && full.text.length < 1100000) {
      const page = await t3.call("t3_thread_read", {
        threadId,
        itemId: item.itemId,
        textOffset: full.nextTextOffset,
        maxCharsPerItem: 12000,
      });
      const piece = page.items.find((i) => i.itemId === item.itemId);
      if (!piece || piece.nextTextOffset === full.nextTextOffset) break;
      full = {
        ...full,
        text: full.text + (piece.text ?? ""),
        nextTextOffset: piece.nextTextOffset,
      };
    }
    visuals.push(full);
  }
  captureArtifacts(store, workId, visuals);
}

export function artifactDocument(store: Store, id: string | null) {
  const artifact = store.get(`artifact:${id}`);
  if (!artifact) throw new Error("This visual is no longer available.");
  const bootstrap = `<style>:root{color-scheme:light dark}html,body{margin:0;font-family:var(--font-sans,system-ui);color:var(--foreground);background:transparent}img,video,svg{max-width:100%}</style><script>addEventListener('message',e=>{if(e.source!==parent||e.data?.type!=='tot:theme')return;for(const [k,v] of Object.entries(e.data.values??{}))if(k.startsWith('--'))document.documentElement.style.setProperty(k,v)});new ResizeObserver(()=>parent.postMessage({type:'tot:height',height:Math.ceil(document.body.getBoundingClientRect().height)},'*')).observe(document.documentElement);parent.postMessage({type:'tot:ready'},'*');</script>`;
  return artifact.html.includes("</head>")
    ? artifact.html.replace("</head>", bootstrap + "</head>")
    : bootstrap + artifact.html;
}
