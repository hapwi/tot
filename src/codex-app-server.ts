import { spawn } from "node:child_process";

/**
 * A short-lived connection to Codex's own app server, the interface the Codex app uses. Its plugin
 * catalog carries names, logos, starter prompts and details that the CLI listing leaves out, and
 * its install call installs a plugin exactly as the Codex app would.
 */
export async function withCodexAppServer<T>(
  launch: { binary: string; cwd: string; env: NodeJS.ProcessEnv },
  run: (call: (method: string, params: unknown) => Promise<unknown>) => Promise<T>,
  timeoutMs = 15_000,
): Promise<T> {
  const child = spawn(launch.binary, ["app-server"], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let buffer = "";
  let next = 0;
  let stopped: Error | null = null;
  let rejectOperation: (error: Error) => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectOperation = reject;
  });
  const fail = (error: Error) => {
    if (stopped) return;
    stopped = error;
    for (const waiter of waiting.values()) waiter.reject(error);
    waiting.clear();
    rejectOperation(error);
  };
  child.on("error", () =>
    fail(
      new Error("Codex's app server could not start. Check the provider executable on the host."),
    ),
  );
  child.on("exit", () =>
    fail(new Error("Codex's app server stopped. Retry or inspect the provider on the host.")),
  );
  child.stdin.on("error", () =>
    fail(new Error("Codex's app server connection closed. Retry the request.")),
  );
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 16 * 1024 * 1024) {
      fail(new Error("Codex's response exceeded the size limit. Use native provider setup."));
      return;
    }
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message: { id?: number | string; method?: string; result?: unknown; error?: unknown };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!message || typeof message !== "object") continue;
      if (message.method) {
        if (message.id !== undefined)
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Complete interactive setup in the native provider." } })}\n`,
          );
        continue;
      }
      if (typeof message.id !== "number") continue;
      const waiter = waiting.get(message.id);
      if (!waiter) continue;
      waiting.delete(message.id!);
      if (message.error)
        waiter.reject(
          new Error(
            "Codex refused the request. Complete required setup in the provider, then retry. Native output is withheld because it may contain credentials.",
          ),
        );
      else waiter.resolve(message.result);
    }
  });
  const call = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      if (stopped) return reject(stopped);
      const id = ++next;
      waiting.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const timer = setTimeout(
    () =>
      fail(
        new Error(
          "Codex did not answer in time. Retry, or complete setup in the native provider. No service access is confirmed.",
        ),
      ),
    timeoutMs,
  );
  try {
    return await Promise.race([
      aborted,
      (async () => {
        await call("initialize", { clientInfo: { name: "tot", title: "Tot", version: "1" } });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
        return run(call);
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    stopped ??= new Error("Codex's app server connection is closed.");
    for (const waiter of waiting.values()) waiter.reject(stopped);
    waiting.clear();
    child.kill();
    const kill = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 1000);
    kill.unref();
    child.once("exit", () => clearTimeout(kill));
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
  authPolicy?: "ON_INSTALL" | "ON_USE";
  interface?: CodexPluginInterface | null;
};
export type CodexCatalog = {
  plugins: (CodexPluginSummary & {
    marketplace: string;
    marketplacePath: string | null;
    remote: boolean;
  })[];
  featured: string[];
};

export async function codexCatalog(
  launch: Parameters<typeof withCodexAppServer>[0],
): Promise<CodexCatalog> {
  return withCodexAppServer(launch, async (call) => {
    const result = (await call("plugin/list", {})) as {
      marketplaces?: {
        name: string;
        path?: string | null;
        plugins?: (CodexPluginSummary & { source?: { type?: string } })[];
      }[];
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
  apps: { id: string; name: string; description?: string | null; installUrl?: string | null }[];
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
      ...(plugin.remote
        ? { remoteMarketplaceName: plugin.marketplace }
        : { marketplacePath: plugin.marketplacePath }),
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

export type CodexInstalledApp = {
  id: string;
  runtimeName: string | null;
  enabled: boolean;
  callable: boolean;
  name?: string;
  description?: string;
  icon?: string;
};

/** Read Codex's committed tool snapshot, using the selected profile's existing account. */
export async function codexInstalledApps(
  launch: Parameters<typeof withCodexAppServer>[0],
): Promise<CodexInstalledApp[]> {
  const started = Date.now();
  return withCodexAppServer(
    launch,
    async (call) => {
      const result = (await call("app/installed", { forceRefresh: false })) as { apps?: unknown[] };
      if (!Array.isArray(result?.apps))
        throw new Error("Codex returned an unsupported installed-app snapshot.");
      const apps: CodexInstalledApp[] = result.apps.map((value) => {
        const app = value as Partial<CodexInstalledApp> | null;
        if (
          !app ||
          typeof app.id !== "string" ||
          !app.id ||
          typeof app.enabled !== "boolean" ||
          typeof app.callable !== "boolean" ||
          (app.runtimeName !== null && typeof app.runtimeName !== "string")
        )
          throw new Error("Codex returned an unsupported installed-app entry.");
        return {
          id: app.id,
          runtimeName: app.runtimeName,
          enabled: app.enabled,
          callable: app.callable,
        };
      });
      // Metadata decorates only observed installed apps. It never supplies runtime enablement.
      const budget = Math.min(2000, 4500 - (Date.now() - started));
      if (!apps.length || budget <= 0) return apps;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const metadata = (await Promise.race([
          call("app/read", {
            appIds: apps.slice(0, 100).map((app) => app.id),
            includeTools: false,
          }),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), budget);
          }),
        ])) as { apps?: unknown[] } | null;
        if (Array.isArray(metadata?.apps)) {
          const appsById = new Map(apps.map((app) => [app.id, app]));
          for (const item of metadata.apps) {
            if (!item || typeof item !== "object") continue;
            const value = item as Record<string, unknown>;
            const app = typeof value.id === "string" ? appsById.get(value.id) : undefined;
            if (!app) continue;
            if (typeof value.name === "string" && value.name.trim()) app.name = value.name;
            if (typeof value.description === "string" && value.description.trim())
              app.description = value.description;
            const icon = [value.iconUrl, value.iconUrlDark].find((value) => {
              if (typeof value !== "string") return false;
              try {
                const url = new URL(value);
                return url.protocol === "https:" && !url.username && !url.password;
              } catch {
                return false;
              }
            });
            if (typeof icon === "string") app.icon = icon;
          }
        }
      } catch {
        // Older providers and unavailable metadata still return their authoritative installed state.
      } finally {
        clearTimeout(timer);
      }
      return apps;
    },
    5000,
  );
}
