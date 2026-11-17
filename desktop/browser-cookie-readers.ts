// Adapted from T3 Code preview/BrowserImport cookie readers (MIT). See T3-LICENSE.txt.
import { DatabaseSync, backup } from "node:sqlite";
import { mkdtemp, chmod, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setImmediate } from "node:timers/promises";
import type { CookieImportFailure } from "./browser-login-types.ts";
import type { DiscoveredSource, SourceProfile } from "./browser-import-sources.ts";
import { parseBinaryCookies } from "./browser-safari-cookies.ts";

export type ImportedCookie = {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expirationDate?: number;
  sameSite: "unspecified" | "no_restriction" | "lax" | "strict";
};
export type CookieReadResult = {
  cookies: ImportedCookie[];
  skipped: number;
  warnings?: CookieImportFailure[];
};
export class CookieReadError extends Error {
  readonly reason: CookieImportFailure;
  constructor(reason: CookieImportFailure) {
    super(reason);
    this.reason = reason;
  }
}
export function cookieScope(host: string, path: string, secure: boolean) {
  const bare = host.startsWith(".") ? host.slice(1) : host;
  const authority = bare.includes(":") && !bare.startsWith("[") ? `[${bare}]` : bare;
  return {
    url: `${secure ? "https" : "http"}://${authority}${path}`,
    ...(host.startsWith(".") ? { domain: host } : {}),
  };
}

export async function withCookieSnapshot<T>(
  path: string,
  read: (database: DatabaseSync) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "tot-cookie-import-"));
  await chmod(directory, 0o700);
  let source: DatabaseSync | undefined;
  let copy: DatabaseSync | undefined;
  try {
    source = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    const target = join(directory, "Cookies");
    await backup(source, target);
    source.close();
    source = undefined;
    await chmod(target, 0o600);
    copy = new DatabaseSync(target, { readOnly: true, allowExtension: false });
    return await read(copy);
  } finally {
    copy?.close();
    source?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const run = promisify(execFile);
const derive = (secret: string, mac: boolean) =>
  pbkdf2Sync(secret, "saltysalt", mac ? 1003 : 1, 16, "sha1");
export async function chromiumKeys(
  source: DiscoveredSource,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<{ v10: Buffer; v11?: Buffer; empty?: Buffer; keyMissing?: boolean }> {
  if (platform === "darwin") {
    try {
      const { stdout } = await run(
        "/usr/bin/security",
        ["find-generic-password", "-s", source.service!, "-a", source.account!, "-w"],
        { signal, maxBuffer: 65536 },
      );
      const secret = stdout.replace(/\r?\n$/, "");
      if (!secret) throw new CookieReadError("keyringUnavailable");
      return { v10: derive(secret, true) };
    } catch {
      signal.throwIfAborted();
      throw new CookieReadError("permissionDenied");
    }
  }
  if (platform !== "linux") throw new CookieReadError("unsupportedEncryption");
  let v11: Buffer | undefined;
  try {
    const { stdout } = await run("secret-tool", ["lookup", "application", source.application!], {
      signal,
      timeout: 120000,
      maxBuffer: 65536,
    });
    const secret = stdout.replace(/\r?\n$/, "");
    if (secret) v11 = derive(secret, false);
  } catch {
    signal.throwIfAborted();
  }
  // An unlocked keyring holding other Chromium keys but not this one means the browser's key is
  // gone, not that the keyring is locked; the user needs different advice. SearchItems returns
  // item paths only, never another application's secret.
  let keyMissing = false;
  if (!v11)
    try {
      const { stdout } = await run(
        "busctl",
        [
          "--user",
          "call",
          "org.freedesktop.secrets",
          "/org/freedesktop/secrets",
          "org.freedesktop.Secret.Service",
          "SearchItems",
          "a{ss}",
          "1",
          "xdg:schema",
          "chrome_libsecret_os_crypt_password_v2",
        ],
        { signal, timeout: 10000, maxBuffer: 65536 },
      );
      keyMissing = Number(/^aoao (\d+)/.exec(stdout)?.[1] ?? 0) > 0;
    } catch {
      signal.throwIfAborted();
    }
  return { v10: derive("peanuts", false), empty: derive("", false), v11, keyMissing };
}

export function decryptChromiumCookie(
  encrypted: Uint8Array,
  key: Buffer | undefined,
  host: string,
  version: number,
): string | null {
  if (!key) return null;
  const buffer = Buffer.from(encrypted);
  const prefix = buffer.subarray(0, 3).toString();
  if (prefix !== "v10" && prefix !== "v11") return null;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    let value = Buffer.concat([decipher.update(buffer.subarray(3)), decipher.final()]);
    if (version >= 24) {
      const binding = createHash("sha256").update(host).digest();
      if (value.length < 32 || !value.subarray(0, 32).equals(binding)) return null;
      value = value.subarray(32);
    }
    return value.toString("utf8");
  } catch {
    return null;
  }
}

const sameSite = (raw: unknown, firefox: boolean): ImportedCookie["sameSite"] =>
  raw === 1
    ? "lax"
    : raw === 2
      ? "strict"
      : raw === 0 && !firefox
        ? "no_restriction"
        : "unspecified";
export async function readSqliteCookies(
  database: DatabaseSync,
  engine: "chromium" | "firefox",
  signal: AbortSignal,
  keys?: Awaited<ReturnType<typeof chromiumKeys>>,
): Promise<CookieReadResult> {
  const cookies: ImportedCookie[] = [];
  let skipped = 0;
  const warnings = new Set<CookieImportFailure>();
  const chromium = engine === "chromium";
  const versionRow = database
    .prepare(chromium ? "select value from meta where key='version'" : "pragma user_version")
    .get();
  const version = Number(chromium ? versionRow?.value : versionRow?.user_version);
  const columns = new Set(
    database
      .prepare(`pragma table_info(${chromium ? "cookies" : "moz_cookies"})`)
      .all()
      .map((row) => String(row.name)),
  );
  const rows = database
    .prepare(
      chromium
        ? `select host_key as host,name,value,encrypted_value,path,expires_utc/1000000 as expiry,is_secure as secure,is_httponly as httpOnly,samesite as sameSite,${columns.has("top_frame_site_key") ? "top_frame_site_key" : "''"} as partitionKey from cookies`
        : `select host,name,value,path,expiry,isSecure as secure,isHttpOnly as httpOnly,${columns.has("sameSite") ? "sameSite" : "null"} as sameSite,${version >= 10 && version <= 14 && columns.has("rawSameSite") ? "rawSameSite" : "null"} as rawSameSite,originAttributes from moz_cookies`,
    )
    .iterate();
  let processed = 0;
  for (const row of rows) {
    if (++processed % 200 === 0) await setImmediate();
    signal.throwIfAborted();
    if (chromium ? row.partitionKey !== "" : row.originAttributes !== "") {
      skipped++;
      continue;
    }
    if (
      typeof row.host !== "string" ||
      typeof row.name !== "string" ||
      typeof row.path !== "string" ||
      typeof row.value !== "string"
    ) {
      skipped++;
      continue;
    }
    let value: string | null = row.value;
    if (chromium && row.encrypted_value instanceof Uint8Array && row.encrypted_value.length) {
      const prefix = Buffer.from(row.encrypted_value.subarray(0, 3)).toString();
      const key = prefix === "v10" ? keys?.v10 : prefix === "v11" ? keys?.v11 : undefined;
      value =
        decryptChromiumCookie(row.encrypted_value, key, row.host, version) ??
        (key && keys?.empty
          ? decryptChromiumCookie(row.encrypted_value, keys.empty, row.host, version)
          : null);
    }
    if (value === null) {
      skipped++;
      const prefix =
        row.encrypted_value instanceof Uint8Array
          ? Buffer.from(row.encrypted_value.subarray(0, 3)).toString()
          : "";
      warnings.add(
        prefix === "v11" && !keys?.v11
          ? keys?.keyMissing
            ? "browserKeyMissing"
            : "keyringUnavailable"
          : "unsupportedEncryption",
      );
      continue;
    }
    const expiry = Number(row.expiry);
    const expirationDate =
      expiry <= 0
        ? undefined
        : chromium
          ? expiry - 11644473600
          : version >= 16
            ? Math.floor(expiry / 1000)
            : expiry;
    if (expirationDate !== undefined && expirationDate <= Date.now() / 1000) {
      skipped++;
      continue;
    }
    cookies.push({
      ...cookieScope(row.host, row.path || "/", row.secure === 1),
      name: row.name,
      value,
      path: row.path || "/",
      secure: row.secure === 1,
      httpOnly: row.httpOnly === 1,
      expirationDate,
      sameSite:
        !chromium && row.sameSite === 1 && row.rawSameSite === 0
          ? "unspecified"
          : sameSite(row.sameSite, !chromium),
    });
  }
  return { cookies, skipped, warnings: [...warnings] };
}

export async function readSourceCookies(
  source: DiscoveredSource,
  profile: SourceProfile,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<CookieReadResult> {
  try {
    signal.throwIfAborted();
    if (source.engine === "safari") {
      const all = [...parseBinaryCookies(await readFile(profile.database, { signal }))];
      const cookies = all.filter(
        (cookie) =>
          cookie.expirationDate === undefined || cookie.expirationDate > Date.now() / 1000,
      );
      return { cookies, skipped: all.length - cookies.length };
    }
    const keys =
      source.engine === "chromium" ? await chromiumKeys(source, platform, signal) : undefined;
    const result = await withCookieSnapshot(profile.database, (db) =>
      readSqliteCookies(db, source.engine as "chromium" | "firefox", signal, keys),
    );
    return result;
  } catch (e) {
    signal.throwIfAborted();
    if (e instanceof CookieReadError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    throw new CookieReadError(
      code === "EPERM" && source.engine === "safari"
        ? "needsFullDiskAccess"
        : code === "EACCES"
          ? "permissionDenied"
          : "readFailed",
    );
  }
}
