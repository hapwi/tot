import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  officeBytes,
  officePath,
  changeOffice,
  checkOffice,
  restoreOffice,
  officeWorking,
} from "./office-files.ts";
import { isRecord } from "./shared/json.ts";

export const officeTool = {
  name: "tot_office",
  description:
    "Inspect or edit DOCX, XLSX and PPTX. Use the relative path and attachment flag from a document selection. Open with its revision, then call operations with JSON params (omit document). Use schema for operation inputs. Inspect the exact selection before editing. Accept proposals before save. Save verifies and publishes the edits live. Close discards unsaved changes. Delete only on explicit request with the current revision. Restore with restoreKey.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["open", "schema", "call", "save", "close", "delete", "restore"] },
      path: { type: "string" },
      attachment: { type: "boolean" },
      operation: { type: "string" },
      params: { type: "string" },
      revision: { type: "string" },
      restoreKey: { type: "string" },
    },
    required: ["action", "path"],
    additionalProperties: false,
  },
};

export const officeWrite = (action: unknown) =>
  ["save", "delete", "restore"].includes(String(action));
export function allowOfficeEdit(...modes: unknown[]) {
  if (
    modes.some(
      (mode) =>
        mode != null && !["auto-accept-edits", "auto", "full-access"].includes(String(mode)),
    )
  )
    throw new Error("Saving document changes requires an edit-enabled run.");
}

type Context = { root: string; dataDir: string; owner: string; guard: () => void };
const hidden = new Set(["office_files", "office_open", "office_export", "office_close"]);
const edits =
  /^office_(propose|accept|reject)|^(docx|pptx)_edit|^xlsx_(write|edit|find_replace|format|sort|set)/;
const sessions = new Map<string, Session>();
const busy = new Set<string>();

// Run the format engine outside the host. Give it only the current file, never a project root.
async function start(target: string, revision?: string) {
  const file = await officeBytes(target);
  if (revision && revision !== file.revision)
    throw new Error("Selection is stale. Reopen without revision and locate the passage again.");
  await checkOffice(target, file.bytes);
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/client"),
    import("@modelcontextprotocol/client/stdio"),
  ]);
  const ext = extname(target).toLowerCase();
  const root = await mkdtemp(join(tmpdir(), "tot-office-"));
  const client = new Client({ name: "tot", version: "1" });
  const id = randomUUID();
  const close = async () => {
    officeWorking(target, id, false);
    await client.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  };
  try {
    await writeFile(join(root, "source" + ext), file.bytes, { mode: 0o600 });
    const cli = fileURLToPath(new URL("cli.js", import.meta.resolve("@betteroffice/agents")));
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, "--root", root, "--formats", ext.slice(1)],
        stderr: "ignore",
      }),
    );
    const tools = (await client.listTools()).tools.filter((t) => !hidden.has(t.name));
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const data = result.structuredContent;
      if (result.isError || !isRecord(data))
        throw new Error(JSON.stringify(data ?? result.content).slice(0, 1500));
      return data;
    };
    const opened = await invoke("office_open", { path: "source" + ext });
    const call = (name: string, args: Record<string, unknown> = {}) =>
      invoke(name, { ...args, document: opened.document });
    return {
      target,
      id,
      root,
      ext,
      opened,
      tools,
      call,
      close,
      revision: file.revision,
      pending: new Set<string>(),
      timer: undefined as NodeJS.Timeout | undefined,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
type Session = Awaited<ReturnType<typeof start>>;

async function discard(key: string) {
  const session = sessions.get(key);
  if (!session) return;
  sessions.delete(key);
  clearTimeout(session.timer);
  await session.close();
}

export function closeOfficeSessions() {
  return Promise.allSettled([...sessions.keys()].map(discard));
}

export async function runOffice(context: Context, args: Record<string, unknown>) {
  const { action, path, operation, revision } = args;
  if (typeof path !== "string") throw new Error("Choose a relative Office file path.");
  if (args.attachment && !/^Documents\/[a-f0-9]{64}\/[^/]+$/.test(path))
    throw new Error("Use the working copy from a document selection.");
  const root = args.attachment ? join(context.dataDir, "chat", "workspace") : context.root;
  const target = await officePath({ root, path });
  const key = JSON.stringify([context.owner, target]);
  if (busy.has(key)) throw new Error("Wait for the preceding document operation.");
  context.guard();
  busy.add(key);
  try {
    const existing = sessions.get(key);
    clearTimeout(existing?.timer);
    if (action === "close") {
      await discard(key);
      return { closed: true };
    }
    if (action === "restore") {
      return await restoreOffice(target, String(args.restoreKey), context.guard);
    }
    if (action === "delete") {
      if (typeof revision !== "string" || !revision)
        throw new Error("Open the file and supply its current revision.");
      const result = await changeOffice(target, revision, null, context.guard);
      await discard(key);
      return result;
    }
    if (action === "open") {
      if (existing)
        throw new Error(
          "This file is already open. Continue with call or close it first to discard pending edits.",
        );
      if (sessions.size + busy.size > 8)
        throw new Error("Close an inactive Office document first.");
      const session = await start(target, typeof revision === "string" ? revision : undefined);
      sessions.set(key, session);
      return {
        ...session.opened,
        path,
        revision: session.revision,
        operations: session.tools.map((t) => t.name),
      };
    }
    if (!existing) throw new Error("Open the file first. Idle sessions expire after 10 minutes.");
    const s = existing;
    if (action === "save") {
      if (s.pending.size) throw new Error("Accept or reject pending proposals before saving.");
      officeWorking(target, s.id, true);
      const output = randomUUID() + s.ext;
      try {
        const verified = await s.call("office_verify");
        if (!verified.reopened || (isRecord(verified.structure) && !verified.structure.ok))
          throw new Error("Could not verify document structure. Original unchanged.");
        await s.call("office_export", { path: output });
        const { bytes } = await officeBytes(join(s.root, output));
        const saved = await changeOffice(target, s.revision, bytes, context.guard);
        s.revision = saved.revision!;
        return {
          path,
          revision: s.revision,
          verified: verified.checks,
          unchecked: verified.unchecked,
        };
      } finally {
        officeWorking(target, s.id, false);
        await rm(join(s.root, output), { force: true });
      }
    }
    const tool = s.tools.find((t) => t.name === operation);
    if (!tool) throw new Error("Choose one operation from open.");
    if (action === "schema") return tool;
    if (action !== "call") throw new Error("Choose a supported Office action.");
    const params = typeof args.params === "string" ? JSON.parse(args.params) : {};
    if (!isRecord(params)) throw new Error("Supply params as a JSON object.");
    const editing = edits.test(tool.name);
    if (editing) officeWorking(target, s.id, true);
    try {
      const result = await s.call(tool.name, params);
      if (tool.name.startsWith("office_propose") && typeof result.id === "string")
        s.pending.add(result.id);
      if (tool.name === "office_accept" || tool.name === "office_reject")
        s.pending.delete(String(params.proposal));
      return result;
    } catch (error) {
      if (editing) officeWorking(target, s.id, false);
      throw error;
    }
  } finally {
    busy.delete(key);
    const session = sessions.get(key);
    if (session)
      session.timer = setTimeout(() => void discard(key).catch(() => {}), 600000).unref();
  }
}
