import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import JSON5 from "json5";
import { parse } from "smol-toml";
import { appHttpsUrl } from "./app-connection-network.ts";
import { isRecord } from "./shared/json.ts";

export type HostMcp = {
  id: string;
  name: string;
  source: string;
  url?: string;
  stdio?: { command: string; args: string[]; env?: Record<string, string>; cwd?: string };
  reason?: string;
  inherit?: string[];
};
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((x) => typeof x === "string" && !x.includes("\0"));
}

function describe(source: string, name: string, config: Record<string, unknown>): HostMcp {
  // Pin the reviewed definition. A later edit in another app must never silently change what Tot runs.
  const id =
    "found-" +
    createHash("sha256")
      .update(JSON.stringify([source, name, config]))
      .digest("hex");
  const item = { source, name, id };
  if (config.enabled_tools || config.disabled_tools || config.allowedTools || config.excludedTools)
    return { ...item, reason: "Tool restrictions require manual setup." };
  if (typeof config.url === "string") {
    try {
      const url = appHttpsUrl(config.url);
      if (
        url.search ||
        config.headers ||
        config.http_headers ||
        config.env_http_headers ||
        config.bearer_token_env_var ||
        config.type === "sse" ||
        config.url.includes("{")
      )
        return { ...item, reason: "Requires separate authentication or transport settings." };
      return { ...item, url: url.href };
    } catch {
      return { ...item, reason: "Requires a public HTTPS endpoint." };
    }
  }
  const parts =
    typeof config.command === "string" && strings(config.args ?? [])
      ? [config.command, ...((config.args as string[]) ?? [])]
      : config.command;
  const env = config.environment ?? config.env ?? {};
  const names = config.env_vars ?? [];
  if (
    !strings(parts) ||
    !parts[0]?.trim() ||
    parts.length > 128 ||
    !isRecord(env) ||
    !strings(Object.values(env)) ||
    !strings(names) ||
    (config.cwd !== undefined && (typeof config.cwd !== "string" || !isAbsolute(config.cwd))) ||
    [...parts, ...Object.values(env)].some(
      (arg) => typeof arg !== "string" || /\$\{|\{(?:env|file):/.test(arg),
    )
  )
    return { ...item, reason: "Needs manual configuration." };
  return {
    ...item,
    inherit: names,
    stdio: {
      command: parts[0],
      args: parts.slice(1),
      env: env as Record<string, string>,
      ...(typeof config.cwd === "string" ? { cwd: config.cwd } : {}),
    },
  };
}

// User-level configuration only. Never search project folders or run provider CLIs during discovery.
export async function discoverMcp(home = homedir(), env = process.env) {
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const desktop =
    process.platform === "darwin" ? join(home, "Library", "Application Support") : config;
  const opencode = env.OPENCODE_CONFIG_DIR || join(config, "opencode");
  const sources = [
    ["Codex", join(env.CODEX_HOME || join(home, ".codex"), "config.toml"), "mcp_servers"],
    ["Claude Code", join(home, ".claude.json"), "mcpServers"],
    ["Claude Desktop", join(desktop, "Claude", "claude_desktop_config.json"), "mcpServers"],
    ["Cursor", join(home, ".cursor", "mcp.json"), "mcpServers"],
    ["OpenCode", join(opencode, "opencode.json"), "mcp"],
    ["OpenCode", join(opencode, "opencode.jsonc"), "mcp"],
    ["VS Code", join(desktop, "Code", "User", "mcp.json"), "servers"],
    ["Pi", join(home, ".pi", "agent", "mcp.json"), "mcpServers"],
  ];
  const lists = await Promise.all(
    sources.map(async ([source, path, key]) => {
      const found: HostMcp[] = [];
      try {
        const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
        let text: string;
        try {
          const st = await file.stat();
          if (!st.isFile() || st.size > 4 * 1024 * 1024) return found;
          text = await file.readFile("utf8");
        } finally {
          await file.close();
        }
        const data = path.endsWith(".toml") ? parse(text) : JSON5.parse(text);
        if (!isRecord(data) || !isRecord(data[key])) return found;
        for (const [name, value] of Object.entries(data[key])) {
          // oxlint-disable-next-line no-control-regex -- Explicitly filter control bytes.
          if (!isRecord(value) || !name.trim() || name.length > 80 || /[\x00-\x1f]/.test(name))
            continue;
          found.push(describe(source, name, value));
          if (found.length === 128) break;
        }
      } catch {
        /* An absent or invalid config must not hide other sources. */
      }
      return found;
    }),
  );
  const unique = new Map<string, HostMcp>();
  for (const item of lists.flat()) unique.set(item.source + "\0" + item.name, item);
  return [...unique.values()];
}

// Never return arguments, environment variables, tokens or full URLs to settings.
export function publicMcp({ id, name, source, url, stdio, reason }: HostMcp) {
  return {
    id,
    name,
    source,
    local: !!stdio,
    detail:
      reason ??
      (stdio ? basename(stdio.command).slice(0, 80) + " · Local command" : new URL(url!).host),
    available: !reason,
  };
}
