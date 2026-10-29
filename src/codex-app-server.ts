import { spawn } from "node:child_process";

/**
 * A short-lived connection to Codex's own app server, the interface the Codex app uses. Its plugin
 * catalog carries names, logos, starter prompts and details that the CLI listing leaves out, and
 * its install call installs a plugin exactly as the Codex app would.
 */
export async function withCodexAppServer<T>(
  launch: { binary: string; cwd: string; env: NodeJS.ProcessEnv },
  run: (call: (method: string, params: unknown) => Promise<unknown>) => Promise<T>,
  timeoutMs = 60_000,
): Promise<T> {
  const child = spawn(launch.binary, ["app-server"], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let buffer = "";
  let next = 0;
  const fail = (error: Error) => {
    for (const waiter of waiting.values()) waiter.reject(error);
    waiting.clear();
  };
  child.on("error", fail);
  child.on("exit", () => fail(new Error("Codex's app server stopped.")));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = typeof message.id === "number" ? waiting.get(message.id) : undefined;
      if (!waiter) continue;
      waiting.delete(message.id!);
      if (message.error) waiter.reject(new Error(message.error.message ?? "Codex refused the request."));
      else waiter.resolve(message.result);
    }
  });
  const call = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const timer = setTimeout(() => fail(new Error("Codex's app server did not answer in time.")), timeoutMs);
  try {
    await call("initialize", { clientInfo: { name: "tot", title: "Tot", version: "1" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
    return await run(call);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

export type CodexPluginInterface = {
  displayName?: string | null;
  shortDescription?: string | null;
  longDescription?: string | null;
  developerName?: string | null;
  category?: string | null;
  capabilities?: string[];
  defaultPrompt?: string[] | null;
  logoUrl?: string | null;
  logoUrlDark?: string | null;
  composerIconUrl?: string | null;
  brandColor?: string | null;
  websiteUrl?: string | null;
  privacyPolicyUrl?: string | null;
  termsOfServiceUrl?: string | null;
};
export type CodexPluginSummary = {
  id: string;
  name: string;
  version?: string | null;
  installed: boolean;
  enabled: boolean;
  installPolicy?: string;
  interface?: CodexPluginInterface | null;
};
export type CodexCatalog = {
  plugins: (CodexPluginSummary & { marketplace: string; marketplacePath: string | null; remote: boolean })[];
  featured: string[];
};

export async function codexCatalog(launch: Parameters<typeof withCodexAppServer>[0]): Promise<CodexCatalog> {
  return withCodexAppServer(launch, async (call) => {
    const result = (await call("plugin/list", {})) as {
      marketplaces?: { name: string; path?: string | null; plugins?: (CodexPluginSummary & { source?: { type?: string } })[] }[];
      featuredPluginIds?: string[];
    };
    return {
      plugins: (result.marketplaces ?? []).flatMap((market) =>
        (market.plugins ?? []).map((plugin) => ({
          ...plugin,
          marketplace: market.name,
          marketplacePath: market.path ?? null,
          remote: plugin.source?.type === "remote",
        })),
      ),
      featured: result.featuredPluginIds ?? [],
    };
  });
}

export type CodexPluginDetail = {
  description: string | null;
  apps: { name: string; description?: string | null }[];
  skills: { name: string; description?: string | null; shortDescription?: string | null }[];
  mcpServers: string[];
};
/** The full page for one plugin, as the Codex app shows it. */
export async function codexPluginDetail(
  launch: Parameters<typeof withCodexAppServer>[0],
  plugin: CodexCatalog["plugins"][number],
): Promise<CodexPluginDetail> {
  return withCodexAppServer(launch, async (call) => {
    const result = (await call("plugin/read", {
      pluginName: plugin.name,
      ...(plugin.remote ? { remoteMarketplaceName: plugin.marketplace } : { marketplacePath: plugin.marketplacePath }),
    })) as { plugin?: Partial<CodexPluginDetail> };
    const detail = result.plugin ?? {};
    return {
      description: detail.description ?? null,
      apps: detail.apps ?? [],
      skills: detail.skills ?? [],
      mcpServers: detail.mcpServers ?? [],
    };
  });
}
