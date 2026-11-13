// Adapted from T3 Code preview/BrowserImport/Sources.ts (MIT). See T3-LICENSE.txt.
import { readdir, readFile, readlink, stat, realpath, access } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { hostname, networkInterfaces } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BrowserImportSource, CookieImportFailure } from "./browser-login-types.ts";

export type SourceDefinition = {
  id: string;
  name: string;
  engine: "chromium" | "firefox" | "safari";
  root: string;
  service?: string;
  account?: string;
  application?: string;
};
export type SourceProfile = { id: string; name: string; directory: string; database: string };
export type DiscoveredSource = SourceDefinition & {
  profiles: SourceProfile[];
  unavailable?: CookieImportFailure;
};
const run = promisify(execFile);
export class SourceCheckUnavailable extends Error {}
const safeDirectory = (s: string) => s !== "." && s !== ".." && s.length > 0 && !/[\\/\0]/.test(s);
const exists = async (path: string) =>
  stat(path).then(
    (s) => s.isFile(),
    () => false,
  );
const entries = async (path: string) => readdir(path).catch(() => [] as string[]);
const text = async (path: string) => readFile(path, "utf8").catch(() => "");
const profileId = (path: string) => createHash("sha256").update(path).digest("hex").slice(0, 24);

export function sourceDefinitions(
  home: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): SourceDefinition[] {
  if (platform !== "darwin" && platform !== "linux") return [];
  const mac = platform === "darwin";
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const chromium = [
    [
      "chrome",
      "Chrome",
      "Google/Chrome",
      "google-chrome",
      "Chrome Safe Storage",
      "Chrome",
      "chrome",
    ],
    [
      "chromium",
      "Chromium",
      "Chromium",
      "chromium",
      "Chromium Safe Storage",
      "Chromium",
      "chromium",
    ],
    [
      "edge",
      "Microsoft Edge",
      "Microsoft Edge",
      "microsoft-edge",
      "Microsoft Edge Safe Storage",
      "Microsoft Edge",
      "msedge",
    ],
    [
      "brave",
      "Brave",
      "BraveSoftware/Brave-Browser",
      "BraveSoftware/Brave-Browser",
      "Brave Safe Storage",
      "Brave",
      "brave",
    ],
    ["vivaldi", "Vivaldi", "Vivaldi", "vivaldi", "Vivaldi Safe Storage", "Vivaldi", "vivaldi"],
    ["opera", "Opera", "com.operasoftware.Opera", "opera", "Opera Safe Storage", "Opera", "opera"],
    [
      "helium",
      "Helium",
      "net.imput.helium",
      "net.imput.helium",
      "Helium Storage Key",
      "Helium",
      "chromium",
    ],
    ...(mac ? [["arc", "Arc", "Arc/User Data", "", "Arc Safe Storage", "Arc", ""]] : []),
  ];
  const result: SourceDefinition[] = chromium.map(
    ([id, name, macPath, linuxPath, service, account, application]) => ({
      id,
      name,
      engine: "chromium",
      root: mac ? join(home, "Library/Application Support", macPath) : join(config, linuxPath),
      service,
      account,
      application,
    }),
  );
  result.push({
    id: "firefox",
    name: "Firefox",
    engine: "firefox",
    root: mac ? join(home, "Library/Application Support/Firefox") : join(home, ".mozilla/firefox"),
  });
  // Same Firefox-family source roots as the read-only T3 BrowserImport reference.
  result.push({
    id: "zen",
    name: "Zen",
    engine: "firefox",
    root: mac ? join(home, "Library/Application Support/zen") : join(config, "zen"),
  });
  if (!mac)
    result.push(
      { id: "zen-legacy", name: "Zen", engine: "firefox", root: join(home, ".zen") },
      {
        id: "zen-flatpak",
        name: "Zen (Flatpak)",
        engine: "firefox",
        root: join(home, ".var/app/app.zen_browser.zen/zen"),
      },
    );
  if (!mac) {
    result.push({
      id: "firefox-snap",
      name: "Firefox (Snap)",
      engine: "firefox",
      root: join(home, "snap/firefox/common/.mozilla/firefox"),
    });
    result.push({
      id: "firefox-flatpak",
      name: "Firefox (Flatpak)",
      engine: "firefox",
      root: join(home, ".var/app/org.mozilla.firefox/.mozilla/firefox"),
    });
  } else
    result.push({
      id: "safari",
      name: "Safari",
      engine: "safari",
      root: join(home, "Library/Containers/com.apple.Safari/Data/Library/Cookies"),
    });
  return result;
}

export function parseFirefoxProfiles(
  ini: string,
  root: string,
): { directory: string; name: string }[] {
  const profiles: { directory: string; name: string }[] = [];
  for (const section of ini.split(/(?=^\[)/m)) {
    if (!/^\[Profile\d+\]/i.test(section)) continue;
    const values = Object.fromEntries(
      section
        .split(/\r?\n/)
        .filter((l) => l.includes("="))
        .map((l) => {
          const at = l.indexOf("=");
          return [l.slice(0, at).trim(), l.slice(at + 1).trim()];
        }),
    );
    const path = values.Path;
    if (!path || path.includes("\0") || ![undefined, "0", "1"].includes(values.IsRelative))
      continue;
    const directory = resolve(root, path);
    if (
      values.IsRelative === "0"
        ? !isAbsolute(path)
        : isAbsolute(path) || relative(root, directory).startsWith("..")
    )
      continue;
    profiles.push({ directory, name: values.Name || path });
  }
  return profiles;
}

async function profilesFor(source: SourceDefinition): Promise<SourceProfile[]> {
  let declared: { directory: string; name: string }[] = [];
  if (source.engine === "firefox") {
    declared = parseFirefoxProfiles(await text(join(source.root, "profiles.ini")), source.root);
    if (!declared.length) {
      const roots = [source.root, join(source.root, "Profiles")];
      const listings = await Promise.all(roots.map((root) => entries(root)));
      declared = listings.flatMap((names, index) =>
        names.filter(safeDirectory).map((name) => ({ directory: join(roots[index], name), name })),
      );
    }
  } else if (source.engine === "safari") {
    declared = [{ directory: source.root, name: "Personal" }];
    const stores = resolve(source.root, "../WebKit/WebsiteDataStore");
    declared.push(
      ...(await entries(stores))
        .filter((e) => /^[0-9a-f-]{36}$/i.test(e))
        .map((name) => ({ directory: join(stores, name, "Cookies"), name })),
    );
  } else {
    let cache: Record<string, { name?: string }> = {};
    try {
      cache = JSON.parse(await text(join(source.root, "Local State"))).profile?.info_cache ?? {};
    } catch {}
    const names = [
      ...new Set([...Object.keys(cache), "Default", ...(await entries(source.root))]),
    ].filter(safeDirectory);
    declared = names.map((name) => ({
      directory: join(source.root, name),
      name: typeof cache[name]?.name === "string" ? cache[name].name! : name,
    }));
    if (source.id === "opera") declared.push({ directory: source.root, name: "Opera" });
  }
  const profiles: SourceProfile[] = [];
  for (const p of declared) {
    const names =
      source.engine === "chromium"
        ? ["Network/Cookies", "Cookies"]
        : [source.engine === "firefox" ? "cookies.sqlite" : "Cookies.binarycookies"];
    for (const name of names) {
      const database = join(p.directory, name);
      if (await exists(database)) {
        // Chromium metadata must not use symlinks to escape its own data directory.
        if (source.engine === "chromium") {
          const root = await realpath(source.root).catch(() => "");
          const canonical = await realpath(database).catch(() => "");
          if (!root || !canonical || relative(root, canonical).startsWith("..")) continue;
        }
        profiles.push({ ...p, id: profileId(database), database });
        break;
      }
    }
  }
  return profiles;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
export async function sourceRunning(source: DiscoveredSource): Promise<boolean> {
  if (source.engine === "safari") return false;
  if (source.engine === "chromium") {
    try {
      const target = await readlink(join(source.root, "SingletonLock"));
      const match = /^(.*)-(\d+)$/.exec(target);
      return (
        !match ||
        match[1] !== hostname() ||
        !Number.isSafeInteger(Number(match[2])) ||
        processAlive(Number(match[2]))
      );
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }
  const local = new Set([
    "127.0.0.1",
    "::1",
    ...Object.values(networkInterfaces()).flatMap((rows) => rows?.map((r) => r.address) ?? []),
  ]);
  for (const profile of source.profiles) {
    try {
      const target = await readlink(join(profile.directory, "lock"));
      const match = /^(.*):\+?(\d+)$/.exec(target);
      if (!match || !local.has(match[1]) || processAlive(Number(match[2]))) return true;
    } catch (e) {
      if (!["ENOENT", "EINVAL"].includes((e as NodeJS.ErrnoException).code ?? "")) return true;
    }
    const lock = join(profile.directory, ".parentlock");
    if (await exists(lock)) {
      try {
        const { stdout } = await run(
          "/usr/bin/python3",
          [
            "-c",
            "import fcntl,os,sys\nf=os.open(sys.argv[1],os.O_RDONLY)\ntry: fcntl.lockf(f,fcntl.LOCK_SH|fcntl.LOCK_NB)\nexcept BlockingIOError: print('held')\nelse: print('free')",
            lock,
          ],
          { timeout: 3000 },
        );
        if (stdout.trim() === "held") return true;
        if (stdout.trim() !== "free") throw new SourceCheckUnavailable();
      } catch {
        throw new SourceCheckUnavailable();
      }
    }
  }
  return false;
}

export async function discoverSources(
  home: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Promise<DiscoveredSource[]> {
  const sources: DiscoveredSource[] = [];
  for (const definition of sourceDefinitions(home, platform, env)) {
    const profiles = await profilesFor(definition);
    if (!profiles.length) continue;
    const source: DiscoveredSource = { ...definition, profiles };
    try {
      if (await sourceRunning(source)) source.unavailable = "browserRunning";
    } catch {
      source.unavailable = "sourceCheckUnavailable";
    }
    if (!source.unavailable && source.engine === "safari") {
      try {
        await access(profiles[0].database, 4);
      } catch {
        source.unavailable = "needsFullDiskAccess";
      }
    }
    sources.push(source);
  }
  return sources;
}
export const publicSources = (sources: DiscoveredSource[]): BrowserImportSource[] =>
  sources.map((s) => ({
    id: s.id,
    name: s.name,
    profiles: s.profiles.map((p) => ({ id: p.id, name: p.name })),
    ...(s.unavailable ? { unavailable: s.unavailable } : {}),
  }));
