import { isRecord } from "./shared/json.ts";
import type { WorkRow, MessageRow } from "./shared/records.ts";
type ArtifactItem = {
  itemId: string;
  type: string;
  status?: string | null;
  text?: string | null;
  nextTextOffset?: number | null;
  sourceThreadId?: string;
  runId?: string | null;
  position?: number;
  createdAt?: unknown;
  updatedAt?: string;
};
import type { T3 } from "./t3.ts";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, sep } from "node:path";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { localWorkerConnection } from "./provider/host-source.ts";
import type { Store } from "./store.ts";
import { isHtmlRenderTool } from "./shared/visual-tool.ts";

const types: Record<string, string> = {
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
export function localMediaPath(source: unknown) {
  try {
    if (typeof source !== "string") return null;
    const path = source.startsWith("file:") ? new URL(source).pathname : source;
    const decoded = decodeURIComponent(path);
    return isAbsolute(decoded) && types[extname(decoded).toLowerCase()] ? decoded : null;
  } catch {
    return null;
  }
}

// A media reference published by the assistant is an allowlist entry, never a general file reader.
export function rememberMedia(store: Store, messageId: string, text: string) {
  const raw = String(text);
  const paths = raw.includes("](")
    ? [
        ...new Set(
          [...raw.matchAll(/\[[^\]\n]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g)]
            .map((m) => m[1] ?? m[2])
            .filter(localMediaPath),
        ),
      ]
    : [];
  const key = `media-message:${messageId}`;
  const existing = store.statement("SELECT value FROM settings WHERE key=?").get(key) as
    | { value: string }
    | undefined;
  const serialized = paths.length ? JSON.stringify(paths) : "[]";
  if (paths.length === 0 ? !existing || existing.value === "[]" : existing?.value === serialized)
    return;
  store.set(key, paths);
}

export const browserScreenshotDirectory = (dataDir: string) =>
  join(realpathSync(dataDir), "chat", "backend-data", "userdata", "browser-artifacts");

function mediaFile(store: Store, source: unknown) {
  const path = localMediaPath(source);
  if (!path) throw new Error("Unsupported media reference.");
  const real = realpathSync(path);
  const projects = localWorkerConnection(store.get("connection"))
    ? (store.get("discovery")?.projects ?? [])
    : [];
  const roots = [
    ...projects.map((p) => p.workspaceRoot),
    join(realpathSync(store.directory), "chat", "workspace"),
    realpathSync("/tmp"),
    `${homedir()}/.codex/generated_images`,
    `${homedir()}/.t3/userdata/attachments`,
  ].filter((root): root is string => typeof root === "string" && Boolean(root));
  // The bundled backend writes preview captures here, independently of the project checkout.
  const browserScreenshots = browserScreenshotDirectory(store.directory);
  const bundledScreenshot =
    dirname(real) === browserScreenshots && extname(real).toLowerCase() === ".png";
  if (!bundledScreenshot && !roots.some((root) => real.startsWith(root.replace(/\/$/, "") + sep)))
    throw new Error("This media is outside the connected local workspaces.");
  const info = statSync(real);
  if (!info.isFile() || info.size > 40 * 1024 * 1024)
    throw new Error("Media must be a file up to 40 MB.");
  const mimeType = types[extname(real).toLowerCase()];
  if (!mimeType || mimeType !== types[extname(path).toLowerCase()])
    throw new Error("The linked file type changed.");
  const bytes = readFileSync(real);
  if (mimeType === "application/zip" && !["504b0304", "504b0506"].includes(bytes.subarray(0, 4).toString("hex")))
    throw new Error("This file is not a ZIP archive.");
  return {
    bytes,
    mimeType,
  };
}

export function readMedia(store: Store, messageId: string | null, source: string | null) {
  const message = store.all("messages", "id=? AND role='assistant'", messageId)[0];
  if (message) rememberMedia(store, message.id, message.text);
  if (
    !localMediaPath(source) ||
    !store
      .get(`media-message:${messageId}`, [])
      .some((ref) => localMediaPath(ref) === localMediaPath(source))
  )
    throw new Error("This media was not published in the selected message.");
  const backend = message && store.get(`work-source:${message.work_id}`)?.backend;
  if (
    !["tot-t3", "tot-provider"].includes(backend ?? "") &&
    !localWorkerConnection(store.get("connection"))
  )
    throw new Error("Remote T3 media paths are not files on the Tot host.");
  return mediaFile(store, source);
}

function toolOutput(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 6) return null;
  if (typeof value === "string") {
    try {
      return toolOutput(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value))
    return (
      value
        .slice(0, 100)
        .map((entry) =>
          isRecord(entry) && entry.type === "text" ? toolOutput(entry.text, depth + 1) : null,
        )
        .find((entry) => entry !== null) ?? null
    );
  if (!isRecord(value) || value.isError === true) return null;
  if (isRecord(value.htmlRender)) return value.htmlRender;
  return toolOutput(value.structuredContent, depth + 1) ?? toolOutput(value.content, depth + 1);
}

// Read the supported html_render tool's published input/output, without T3 private storage access.
export function captureArtifacts(
  store: Store,
  workId: string,
  items: ArtifactItem[],
  environmentId?: string,
) {
  const refs = new Map(store.get(`artifacts:${workId}`, []).map((a) => [a.id, a]));
  for (const item of items) {
    if (item.type !== "dynamic_tool" || !/completed|succeeded/.test(item.status ?? "")) continue;
    let tool: unknown;
    try {
      tool = JSON.parse(item.text ?? "");
    } catch {
      continue;
    }
    if (!isRecord(tool) || typeof tool.toolName !== "string" || !isHtmlRenderTool(tool.toolName))
      continue;
    let input = tool.input;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch {
        input = null;
      }
    }
    const published = toolOutput(tool.output);
    if (typeof published?.attachmentId !== "string" || !published.attachmentId) continue;
    const { attachmentId } = published;
    const native =
      environmentId && /^[a-z0-9_-]{1,120}-html$/i.test(attachmentId)
        ? { environmentId, attachmentId }
        : null;
    const inline =
      isRecord(input) && typeof input.html === "string" && input.html.length <= 512000
        ? input.html
        : null;
    if (!native && inline === null) continue;
    const old = [...refs.values()].find((ref) => ref.itemId === item.itemId);
    const id =
      old?.id ??
      createHash("sha256")
        .update(`${item.sourceThreadId ?? workId}:${published.attachmentId}`)
        .digest("hex");
    if (refs.has(id) && refs.get(id)?.attachmentId) continue;
    // Match T3's self-contained-document contract for local image references.
    const html = inline?.replace(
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
    if (native) store.set(`artifact:${id}`, native);
    else if (html !== undefined) store.set(`artifact:${id}`, { html });
    store.set(`artifact-item:${workId}:${item.itemId}`, true);
    const heights = Array.isArray(published.heights)
      ? published.heights
          .filter(
            (pair): pair is [number, number] =>
              Array.isArray(pair) &&
              pair.length === 2 &&
              pair.every((value) => typeof value === "number" && Number.isFinite(value)) &&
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
      createdAt: typeof item.createdAt === "string" ? item.createdAt : item.updatedAt,
      title: String(
        published.title ?? (isRecord(input) ? input.title : null) ?? "Visualization",
      ).slice(0, 200),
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
  if (!ids.size) return [];
  return store.get(`artifacts:${message.work_id}`, []).filter((artifact) => ids.has(artifact.id));
}

export async function readPublishedArtifacts(
  store: Store,
  t3: T3,
  workId: string,
  threadId: string,
  items: ArtifactItem[],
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
    let full = { ...item, text: item.text };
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
  const connection = t3.connection();
  const native =
    connection?.owner === "tot" &&
    connection.environmentId === store.get("chat-t3-runtime")?.environmentId
      ? connection.environmentId
      : undefined;
  captureArtifacts(store, workId, visuals, native);
}

export function prepareArtifactDocument(html: string) {
  const bootstrap = `<style>:root{color-scheme:light dark}html,body{margin:0;font-family:var(--font-sans,system-ui);color:var(--foreground);background:transparent}img,video,svg{max-width:100%}</style><script>addEventListener('message',e=>{if(e.source!==parent||e.data?.type!=='tot:theme')return;for(const [k,v] of Object.entries(e.data.values??{}))if(k.startsWith('--'))document.documentElement.style.setProperty(k,v)});new ResizeObserver(()=>parent.postMessage({type:'tot:height',height:Math.ceil(document.body.getBoundingClientRect().height)},'*')).observe(document.documentElement);parent.postMessage({type:'tot:ready'},'*');</script>`;
  return html.includes("</head>")
    ? html.replace("</head>", bootstrap + "</head>")
    : bootstrap + html;
}

export function artifactDocument(store: Store, id: string | null) {
  const artifact = store.get(`artifact:${id}`);
  if (!artifact || !("html" in artifact)) throw new Error("This visual is no longer available.");
  return prepareArtifactDocument(artifact.html);
}
