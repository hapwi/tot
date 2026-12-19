import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse } from "smol-toml";
import type { ChatCatalog } from "./chat/contracts.ts";
import type { Skill } from "./shared-skills.ts";

type Provider = ChatCatalog["providers"][number];
type Context = { provider?: Provider; cwd?: string; home?: string; profile?: string };
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
};
const dirs = async (root: string) => (await readdir(root, { withFileTypes: true }).catch(() => []))
  .filter(entry => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()))
  .map(entry => entry.name).sort().slice(0, 512);

async function codexSettings(home: string) {
  const text = await readFile(join(home, "config.toml"), "utf8").catch(() => "");
  const config = parse(text) as {
    skills?: { config?: { name?: string; path?: string; enabled?: boolean }[] };
    plugins?: Record<string, { enabled?: boolean }>;
    features?: { plugins?: boolean; remote_plugin?: boolean };
  };
  return config;
}

// The native skills/list response can omit installed app skills. A cache directory
// alone is not an installation. Require Codex's install record and current manifest.
async function codexApps(home: string, settings: Awaited<ReturnType<typeof codexSettings>>) {
  if (settings.features?.plugins === false || settings.features?.remote_plugin === false) return [];
  const market = "openai-curated-remote";
  const cache = join(home, "plugins", "cache", market);
  return (await Promise.all((await dirs(cache)).map(async name => {
    if (settings.plugins?.[`${name}@${market}`]?.enabled === false) return [];
    const root = join(cache, name);
    try {
      const marker = JSON.parse(await readFile(join(root, ".codex-remote-plugin-install.json"), "utf8"));
      if (!marker.remote_plugin_id) return [];
      const version = (await dirs(root)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
      if (!version) return [];
      const plugin = join(root, version);
      const manifest = JSON.parse(await readFile(join(plugin, "plugin.json"), "utf8"));
      if (manifest.name !== name || manifest.version !== version) return [];
      const skills = join(plugin, "skills");
      return (await dirs(skills)).map(skill => ({ path: join(skills, skill, "SKILL.md"), name: name + ":" + skill }));
    } catch { return []; }
  }))).flat();
}

export async function localSkills({ provider, cwd, home = homedir(), profile }: Context): Promise<Skill[]> {
  const workspace = cwd && isAbsolute(cwd) ? await realpath(cwd).catch(() => undefined) : undefined;
  const snapshot = provider?.workspaceSnapshots?.find(row => workspace && resolve(row.cwd) === workspace);
  const listed = [...(snapshot?.skills ?? []), ...(provider?.skills ?? [])];
  const disabled = new Set<string>();
  const manual = new Set<string>();
  for (const skill of listed) {
    if (skill.userInvocationOnly) manual.add(skill.path);
    if (skill.enabled === false || skill.userInvocable === false) {
      disabled.add(skill.path);
      disabled.add(skill.name.toLowerCase());
    }
  }
  const candidates: { path: string; name?: string; project?: boolean; provider?: boolean }[] = [];
  const scan = async (root: string, project = false, provider = false) => {
    for (const dir of await dirs(root)) candidates.push({ path: join(root, dir, "SKILL.md"), project, provider });
  };
  if (workspace) await scan(join(workspace, ".agents", "skills"), true);
  await scan(join(home, ".agents", "skills"));
  for (const skill of listed) {
    if (!skill.path || !isAbsolute(skill.path) || basename(skill.path) !== "SKILL.md") continue;
    const project = /^(project|repo|local|workspace)$/i.test(skill.scope ?? "") || Boolean(workspace && inside(workspace, skill.path));
    if (project && (!workspace || !inside(workspace, skill.path))) continue;
    candidates.push({ path: skill.path, name: skill.name, project, provider: true });
  }
  const base = provider?.runtimePaths?.homePath || profile;
  if (provider?.driver === "codex" && base && isAbsolute(base)) {
    const settings = await codexSettings(base).catch(() => null);
    if (settings && (!settings.skills?.config || Array.isArray(settings.skills.config))) {
      for (const item of settings.skills?.config ?? []) {
        if (item?.enabled !== false) continue;
        if (typeof item?.name === "string") disabled.add(item.name.toLowerCase());
        if (item.path) disabled.add(item.path);
      }
      await scan(join(base, "skills"), false, true);
      candidates.push(...await codexApps(base, settings));
    }
  }
  const seen = new Set<string>();
  const result: Skill[] = [];
  for (const item of candidates) {
    try {
      const root = await realpath(dirname(item.path));
      if (seen.has(root) || disabled.has(item.path) || (item.project && (!workspace || !inside(workspace, root)))) continue;
      const path = join(root, "SKILL.md");
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > 256 * 1024 || disabled.has(path)) continue;
      const text = await readFile(path, "utf8");
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
      if (!header || /^user-invocable:\s*false\s*$/im.test(header)) continue;
      const name = (item.name ?? /^name:[ \t]*["']?([^"'\s]+)/m.exec(header)?.[1])?.toLowerCase();
      if (!name || !/^[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)?$/.test(name) ||
          name.startsWith("hapstack:") || disabled.has(name) || disabled.has(name.split(":").at(-1)!)) continue;
      const description = /^description:[ \t]*([^\n]*(?:\n[ \t]+[^\n]*)*)/m.exec(header)?.[1]
        ?.replace(/^[>|][-+]?/, "").trim().replace(/^["']|["']$/g, "").replace(/\s+/g, " ").slice(0, 1024);
      const source = item.project ? "project" : item.provider || item.name ? "provider" : "agents";
      const id = source + ":" + name;
      if (id.length > 160 || seen.has(id)) continue;
      seen.add(root);
      seen.add(id);
      result.push({ id, description: description || name, root, source: source === "provider" ? provider!.driver : source,
        revision: createHash("sha256").update(text).digest("hex"),
        ...(manual.has(item.path) || /^disable-model-invocation:\s*true\s*$/im.test(header) ? { userInvocationOnly: true } : {}) });
    } catch { /* Missing or unreadable packages don't hide other skills. */ }
  }
  return result;
}
