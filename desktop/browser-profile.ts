import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { SafeStorage, Session } from "electron";

type Encryption = Pick<SafeStorage, "encryptString" | "decryptString">;
const maxBytes = 16 * 1024 * 1024;

export function readBrowserProfile<T>(file: string, storage: Encryption): T | undefined {
  try {
    if (statSync(file).size > maxBytes) throw new Error("Invalid browser profile file.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  return JSON.parse(storage.decryptString(readFileSync(file))) as T;
}

export function writeBrowserProfile(file: string, storage: Encryption, value: unknown) {
  const content = storage.encryptString(JSON.stringify(value));
  if (content.length > maxBytes) throw new Error("The browser profile snapshot is too large.");
  const temporary = `${file}.${randomUUID()}`;
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

type Cookie = Electron.Cookie;
type DebugCookie = Omit<Cookie, "hostOnly" | "sameSite"> & {
  sameSite?: "Strict" | "Lax" | "None";
  partitionKey?: unknown;
  partitionKeyOpaque?: boolean;
};
const cookieKey = (cookie: Cookie) =>
  JSON.stringify([cookie.domain, cookie.path, cookie.name, Boolean(cookie.hostOnly)]);
type UpdateCookies = { version: string; expiresAt: number; cookies: Cookie[] };
const updateGrace = 30 * 60_000;

export async function flushBrowserProfile(browser: Session) {
  browser.flushStorageData();
  await browser.cookies.flushStore();
}

export async function checkpointBrowserUpdate(
  browser: Session,
  file: string,
  storage: Encryption,
  version: string,
  inspect: () => Promise<DebugCookie[]>,
) {
  await flushBrowserProfile(browser);
  // Electron's Cookies API drops the partition key, and setting such a cookie
  // through that API would turn it into an unpartitioned cookie.
  const cookies: Cookie[] = (await inspect()).flatMap((cookie) => {
    if (
      !cookie.session ||
      !cookie.domain ||
      !cookie.path ||
      cookie.partitionKey ||
      cookie.partitionKeyOpaque
    )
      return [];
    const { domain, path, name, value, secure, httpOnly, sameSite } = cookie;
    return [
      {
        name,
        value,
        domain,
        path,
        secure,
        httpOnly,
        hostOnly: !domain.startsWith("."),
        sameSite:
          sameSite === "None"
            ? "no_restriction"
            : sameSite === "Lax"
              ? "lax"
              : sameSite === "Strict"
                ? "strict"
                : "unspecified",
      },
    ];
  });
  writeBrowserProfile(file, storage, { version, expiresAt: Date.now() + updateGrace, cookies });
}

export async function restoreBrowserUpdate(
  browser: Session,
  file: string,
  storage: Encryption,
  version: string,
) {
  const saved = readBrowserProfile<UpdateCookies>(file, storage);
  if (!saved) return;
  if (saved.version !== version || saved.expiresAt < Date.now() || !Array.isArray(saved.cookies)) {
    rmSync(file, { force: true });
    return;
  }
  const existing = new Set((await browser.cookies.get({})).map(cookieKey));
  const counts = new Map<string, number>();
  for (const cookie of saved.cookies) {
    const key = cookieKey(cookie);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const cookie of saved.cookies) {
    const key = cookieKey(cookie);
    if (!cookie.domain || counts.get(key) !== 1 || existing.has(key)) continue;
    const url = new URL(cookie.secure ? "https://localhost" : "http://localhost");
    url.hostname = cookie.domain.replace(/^\./, "");
    if (url.hostname !== cookie.domain.replace(/^\./, "")) continue;
    await browser.cookies
      .set({
        url: url.href,
        name: cookie.name,
        value: cookie.value,
        ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
      })
      .catch(() => {});
  }
  await flushBrowserProfile(browser);
  rmSync(file, { force: true });
}
