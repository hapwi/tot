/**
 * Worker environments for the ONE Tot conversation.
 *
 * Tot keeps a single primary chat host and conversation. A worker environment is a separate T3
 * server that runs project work: the T3 on this Tot host ("local"), plus any number of explicitly
 * authorized remote T3 servers (for example a Mac). Tot Chat's own runtime and the managed
 * coordinator runtime are not worker environments and never appear here.
 */

export const REMOTE_SLOT = /^env-[a-z0-9]{10,24}$/;

export interface RemoteEnvironmentEntry {
  /** Tot-local registry key. Stable across reconnects; not a T3 identifier. */
  slot: string;
  label: string;
  /** Exact HTTPS origin the user authorized on the host. Credentials never leave this binding. */
  endpoint: string;
  /** Off: no new work routes here. Existing work stays visible and controllable. */
  enabled: boolean;
  addedAt: number;
  /** Kept only so earlier external T3 runs stay readable. Never a worker for new project work. */
  historical?: true;
}

/** The label Tot gave the earlier external T3 connection when it took over project execution. */
export const PREVIOUS_T3_LABEL = "Previous T3 work";
/** Entries saved before `historical` existed are recognized by their migration label. */
export const isHistoricalEnvironment = (
  entry: Pick<RemoteEnvironmentEntry, "label" | "historical">,
) => entry.historical === true || entry.label === PREVIOUS_T3_LABEL;

export interface EnvironmentRegistry {
  version: 1;
  /** Whether the T3 on this Tot host may receive NEW work. Missing means on. */
  localEnabled?: boolean;
  remotes: RemoteEnvironmentEntry[];
}

export type EnvironmentKind = "local" | "remote";

export interface EnvironmentView {
  /** `primary` for the original worker connection, otherwise the registry slot. */
  key: string;
  kind: EnvironmentKind;
  label: string;
  endpoint: string | null;
  /** T3's own environment id once authorized. */
  environmentId: string | null;
  version: string | null;
  connected: boolean;
  authorized: boolean;
  expiresAt: number | null;
  /** Accepts new work. Existing work is unaffected by this flag. */
  enabled: boolean;
  projectCount: number;
  /** Saved work that still references this environment. Blocks removal. */
  workCount: number;
  /** Live-event read grant for a remote. Without it, finished work is only found by manual refresh. */
  stream?: { authenticated: boolean; phase: string; reason: string | null } | null;
  /** A connected environment that new work cannot use, with the plain reason. */
  unavailable: string | null;
  /** Earlier external T3 work kept for history. Not configurable as a worker. */
  historical?: boolean;
}

export interface EnvironmentsView {
  /** The one Tot conversation host. Informational: it is not toggled here. */
  host: { chatEnvironmentId: string | null };
  /** `tot` once Tot's own backend runs project work; remote T3 entries are then history only. */
  projectExecution?: "tot" | null;
  /** The primary worker T3 is on this host's loopback. Null when it is not (nothing to toggle). */
  local: {
    enabled: boolean;
    environmentId: string | null;
    connected: boolean;
  } | null;
  environments: EnvironmentView[];
  /** Authorizations started from the host and not yet approved in the remote T3. */
  pending: {
    slot: string;
    label: string;
    endpoint: string;
    expired: boolean;
  }[];
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
export const isLoopbackEndpoint = (endpoint: string | null | undefined) => {
  try {
    return Boolean(endpoint) && LOOPBACK.has(new URL(endpoint!).hostname);
  } catch {
    return false;
  }
};

/**
 * A remote worker must be an exact HTTPS origin. Loopback, unspecified and link-local/metadata
 * addresses are refused so a "remote" entry can never be the host's own T3 or an internal service.
 */
export function validateRemoteEndpoint(input: string | URL) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Enter the remote T3 address, for example https://my-mac.tailnet.ts.net.");
  }
  const host = url.hostname;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", "/mcp"].includes(url.pathname)
  )
    throw new Error("Use the remote T3's exact HTTPS address, with no path, login or query.");
  if (
    isLoopbackEndpoint(url.origin) ||
    host === "0.0.0.0" ||
    host === "[::]" ||
    host.startsWith("169.254.") ||
    /^\[fe80:/i.test(host) ||
    !host.includes(".") ||
    host.endsWith(".local")
  )
    throw new Error(
      "A remote worker needs a reachable HTTPS address (for example a Tailscale name), not this computer's own T3.",
    );
  return url.origin;
}

export const environmentLabel = (value: unknown, fallback = "Remote computer") => {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text && text.length <= 64 ? text : fallback;
};
