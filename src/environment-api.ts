import type { Connections } from "./connections.ts";
import type { EnvironmentStreams } from "./environment-streams.ts";
import { environmentLabel } from "./shared/environments.ts";
import { isRecord } from "./shared/json.ts";

export const ENVIRONMENT_CALLBACK = "/auth/environment/callback";

export interface EnvironmentApiContext {
  connections: Connections;
  /** True only for the Tot host's own owner session, the same gate as connecting T3. */
  hostControls: boolean;
  /** Origin the browser reaches Tot at; T3 redirects the approval back here. */
  redirectOrigin: string;
  /** Event streams for additional environments; without them remote work cannot report back. */
  streams?: EnvironmentStreams;
  /** Called after any change so open clients and recovery see it. */
  changed: () => void;
}

function view({ connections, streams }: EnvironmentApiContext) {
  // A newly added remote needs its stream state on the first read, or the UI has no pairing form.
  streams?.sync();
  const environments = connections.environmentsView();
  return {
    ...environments,
    environments: environments.environments.map((environment) => ({
      ...environment,
      stream: environment.kind === "remote" ? (streams?.view(environment.key) ?? null) : undefined,
    })),
  };
}

export type EnvironmentApiResult = { status: number; body: unknown } | { redirect: string } | null;

const text = (input: unknown, key: string) => {
  const value = isRecord(input) ? input[key] : undefined;
  if (typeof value !== "string" || !value) throw new Error(`${key} is required.`);
  return value;
};
const flag = (input: unknown) => {
  const value = isRecord(input) ? input.enabled : undefined;
  if (typeof value !== "boolean") throw new Error("Choose on or off.");
  return value;
};

/**
 * Worker-environment routes for the ONE Tot conversation. Returns null for any other path.
 * Reads are open to authorized clients; every change needs host controls.
 */
export async function handleEnvironmentRequest(
  method: string,
  pathname: string,
  input: unknown,
  query: URLSearchParams,
  ctx: EnvironmentApiContext,
): Promise<EnvironmentApiResult> {
  const { connections } = ctx;
  if (method === "GET" && pathname === "/api/environments") return { status: 200, body: view(ctx) };
  if (method === "GET" && pathname === ENVIRONMENT_CALLBACK) {
    try {
      await connections.finishEnvironmentAuth(query);
      ctx.changed();
      return { redirect: "/?connected=1" };
    } catch (error) {
      // Never echo codes, state or tokens.
      const message = error instanceof Error ? error.message : "Connection failed.";
      return { redirect: `/?connectionError=${encodeURIComponent(message)}` };
    }
  }
  if (method !== "POST" || !pathname.startsWith("/api/environments/")) return null;
  if (!ctx.hostControls)
    return {
      status: 403,
      body: { error: "Change worker environments from Tot on the host computer." },
    };
  const action = pathname.slice("/api/environments/".length);
  let body: unknown = { ok: true };
  switch (action) {
    case "local":
      connections.setLocalEnabled(flag(input));
      break;
    case "add": {
      const entry = connections.addEnvironment({
        endpoint: text(input, "endpoint"),
        label: environmentLabel(isRecord(input) ? input.label : undefined),
      });
      body = { slot: entry.slot };
      break;
    }
    case "enable":
      connections.setEnvironmentEnabled(text(input, "slot"), flag(input));
      break;
    case "remove":
      connections.removeEnvironment(text(input, "slot"));
      break;
    case "connect":
      body = await connections.beginEnvironmentAuth(
        text(input, "slot"),
        `${ctx.redirectOrigin}${ENVIRONMENT_CALLBACK}`,
      );
      break;
    case "stream":
      if (!ctx.streams) throw new Error("Remote event streams are unavailable on this host.");
      body = await ctx.streams.authorize(text(input, "slot"), text(input, "credential"));
      break;
    case "discover":
      body = { failures: await connections.discoverEnvironments() };
      break;
    default:
      return { status: 404, body: { error: "Unknown worker environment action." } };
  }
  ctx.changed();
  return { status: 200, body };
}

/**
 * Keeps additional environments' project catalogs and approval state fresh so they stay launchable.
 * It only reads catalogs; it never starts, stops or reconciles work.
 */
export function watchEnvironments(connections: Connections, changed: () => void, everyMs = 60_000) {
  let running = false;
  const timer = setInterval(() => {
    if (running || !connections.remotes.size) return;
    running = true;
    connections
      .discoverEnvironments()
      .then(changed)
      .catch(() => {})
      .finally(() => {
        running = false;
      });
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
