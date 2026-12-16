import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, writeFile, link } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

export const officeLimit = 50 * 1024 * 1024;
export const editableOffice = (name: string) => /\.(docx|xlsx|pptx)$/i.test(name);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const token = () => randomBytes(32).toString("base64url");
export const officePolicy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
export type OfficeTarget = { root: string; path: string };
export type ResolveOffice = () => Promise<OfficeTarget>;

export async function officePath({ root, path }: OfficeTarget) {
  const { relativePath } = await import("./workbench.ts");
  const name = relativePath(path);
  if (!editableOffice(name)) throw new Error("Choose a DOCX, XLSX or PPTX file.");
  const target = resolve(await realpath(root), name);
  if ((await realpath(dirname(target))) !== dirname(target))
    throw new Error("Choose a file inside this workspace without symlinks.");
  return target;
}

export async function officeBytes(target: string) {
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > officeLimit || stat.nlink !== 1)
      throw new Error("Choose a regular Office file up to 50 MiB.");
    const bytes = await file.readFile();
    if (bytes.length !== stat.size) throw new Error("File changed while reading. Try again.");
    return { bytes, revision: hash(bytes), mode: stat.mode & 0o777 };
  } finally {
    await file.close();
  }
}

// Check the container without inflating document content or following external relationships.
export async function checkOffice(name: string, bytes: Buffer) {
  if (bytes.length < 4 || bytes.length > officeLimit || bytes.readUInt32LE(0) !== 0x04034b50)
    throw new Error("Expected an unencrypted Office file up to 50 MiB.");
  const { default: Zip } = await import("jszip");
  const zip = await Zip.loadAsync(bytes);
  const main = {
    ".docx": "word/document.xml",
    ".xlsx": "xl/workbook.xml",
    ".pptx": "ppt/presentation.xml",
  }[extname(name).toLowerCase()];
  if (
    !main ||
    !zip.file(main) ||
    !zip.file("[Content_Types].xml") ||
    zip.file(/vbaProject\.bin$/i).length
  )
    throw new Error("The file does not match its Office format or contains macros.");
}

// Signal actual editing activity only. File timestamps also cover other processes.
const working = new Map<string, Set<string>>();
export function officeWorking(target: string, id: string, active: boolean) {
  const editors = working.get(target) ?? new Set<string>();
  if (active) editors.add(id);
  else editors.delete(id);
  if (editors.size) working.set(target, editors);
  else working.delete(target);
}

const changes = new Set<string>();
export async function changeOffice(
  target: string,
  revision: string,
  bytes: Buffer | null,
  guard = () => {},
) {
  if (changes.has(target)) throw new Error("Another save is in progress. Try again.");
  changes.add(target);
  const stage = join(dirname(target), ".tot-" + randomUUID());
  try {
    if (bytes) {
      await checkOffice(target, bytes);
      await writeFile(stage, bytes, { flag: "wx", mode: 0o600 });
    }
    const current = await officeBytes(target);
    if (current.revision !== revision)
      throw Object.assign(new Error("This file changed. Reopen it and check the latest version."), {
        status: 409,
      });
    if (!bytes) {
      const key = randomUUID();
      guard();
      await rename(
        target,
        join(dirname(target), ".tot-trash-" + hash(Buffer.from(basename(target) + key))),
      );
      return { deleted: true, restoreKey: key };
    }
    const handle = await open(stage, constants.O_WRONLY | constants.O_NOFOLLOW);
    try {
      await handle.chmod(current.mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    guard();
    await rename(stage, target);
    return { revision: hash(bytes) };
  } finally {
    changes.delete(target);
    if (bytes) await rm(stage, { force: true });
  }
}

export async function restoreOffice(target: string, key: string, guard = () => {}) {
  if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error("Use the restore key returned by delete.");
  const source = join(dirname(target), ".tot-trash-" + hash(Buffer.from(basename(target) + key)));
  await checkOffice(target, (await officeBytes(source)).bytes);
  guard();
  await link(source, target); // Never overwrite a new document with the same name.
  await rm(source);
  return { restored: true };
}

type Grant = {
  resolveFile: ResolveOffice;
  origin: string;
  device: string | null;
  expires: number;
  pending: boolean;
  target: string;
  stamp?: string;
  revision?: string;
  path: string;
  attachment: boolean;
};
const stamp = async (target: string) => {
  const info = await lstat(target, { bigint: true });
  return [info.ino, info.ctimeNs, info.size].join("-");
};
export class OfficeSessions {
  private grants = new Map<string, Grant>();
  private selections = new Map<string, { grant: Grant; text: string; expires: number }>();
  async issue(
    resolveFile: ResolveOffice,
    origin: string,
    device: string | null,
    attachment = false,
  ) {
    const location = await resolveFile();
    const target = await officePath(location);
    for (const [key, grant] of this.grants) if (grant.expires < Date.now()) this.grants.delete(key);
    if (this.grants.size >= 256) throw new Error("Too many open documents.");
    const key = token();
    this.grants.set(key, {
      resolveFile,
      origin,
      device,
      target,
      attachment,
      path: location.path,
      expires: Date.now() + 60000,
      pending: true,
    });
    return { token: key, office: true };
  }

  async attachment(
    root: string,
    file: { name: string; bytes: Buffer },
    origin: string,
    device: string | null,
  ) {
    await checkOffice(file.name, file.bytes);
    const name = basename(file.name).replace(/[^\p{L}\p{N} ._-]/gu, "_");
    const path = "Documents/" + hash(file.bytes) + "/" + name;
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const dir of ["Documents", dirname(path)]) {
      const folder = join(root, dir);
      await mkdir(folder, { mode: 0o700 }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
      if (!(await lstat(folder)).isDirectory()) throw new Error("Invalid document folder.");
    }
    const target = await officePath({ root, path });
    await writeFile(target, file.bytes, { flag: "wx", mode: 0o600 }).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
    return this.issue(async () => ({ root, path }), origin, device, true);
  }

  take(key: string, origin: string, device: string | null) {
    const item = this.selections.get(key);
    if (
      !item ||
      item.expires < Date.now() ||
      item.grant.origin !== origin ||
      item.grant.device !== device
    )
      return null;
    this.selections.delete(key);
    return item.text;
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    action: string,
    origin: string | undefined,
    active: (id: string) => boolean,
  ) {
    let key = String(req.headers["x-tot-office"]);
    const grant = this.grants.get(key);
    res.setHeader("cache-control", "no-store");
    const fail = (status: number, error: string) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error }));
    };
    if (
      req.method !== "POST" ||
      !origin ||
      req.headers.origin !== origin ||
      req.headers["x-tot-request"] !== "1" ||
      !grant ||
      grant.origin !== origin ||
      grant.pending !== (action === "open") ||
      grant.expires < Date.now() ||
      (grant.device && !active(grant.device))
    )
      return fail(403, "Open the document again from Tot.");
    if (grant.pending) {
      this.grants.delete(key);
      key = token();
      grant.pending = false;
      this.grants.set(key, grant);
    }
    grant.expires = Date.now() + 12 * 60 * 60 * 1000;
    try {
      if (action === "version") {
        res.setHeader("content-type", "application/json");
        const current = await stamp(grant.target).catch(() => null);
        res.end(
          JSON.stringify({
            working: working.has(grant.target),
            changed: current !== grant.stamp,
            missing: !current,
          }),
        );
        return;
      }
      if (action === "select") {
        if (
          !grant.revision ||
          req.headers["x-tot-revision"] !== grant.revision ||
          grant.stamp !== (await stamp(grant.target))
        )
          return fail(409, "This document changed. Select the updated content again.");
        let body = "";
        req.setEncoding("utf8");
        for await (const part of req) {
          body += part;
          if (body.length > 8192) return fail(413, "Choose a shorter selection.");
        }
        const { anchor, quote } = JSON.parse(body);
        if (
          typeof anchor !== "string" ||
          !anchor ||
          anchor.length > 512 ||
          typeof quote !== "string" ||
          quote.length > 3000
        )
          return fail(400, "Choose a smaller selection.");
        for (const [id, item] of this.selections)
          if (item.expires < Date.now()) this.selections.delete(id);
        if (this.selections.size >= 128) return fail(429, "Too many pending selections.");
        const id = token();
        const text =
          "Document selection " +
          JSON.stringify({
            path: grant.path,
            revision: grant.revision,
            anchor,
            ...(quote ? { quote } : {}),
            ...(grant.attachment ? { attachment: true } : {}),
          });
        this.selections.set(id, { grant, text, expires: Date.now() + 30000 });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id, text }));
        return;
      }
      if (action !== "open" && action !== "reload") return fail(403, "This viewer is read-only.");
      const location = await grant.resolveFile();
      const target = await officePath(location);
      if (target !== grant.target) return fail(409, "The workspace changed. Open the file again.");
      const current = await stamp(target);
      const file = await officeBytes(target);
      await checkOffice(target, file.bytes);
      grant.revision = file.revision;
      grant.stamp = current;
      res.setHeader("x-tot-path", encodeURIComponent(location.path));
      res.setHeader("x-tot-office", key);
      res.setHeader("x-tot-revision", file.revision);
      res.setHeader("content-type", "application/octet-stream");
      res.end(file.bytes);
    } catch {
      return fail(
        422,
        "Couldn’t read this Office file. Check its format, location and permissions.",
      );
    }
  }
}
