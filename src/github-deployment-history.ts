import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { commandEnvironment } from "./processes.ts";

const execute = promisify(execFile);

// Read-only catch-up of GitHub production deployment outcomes. The caller persists the cursor
// (JSON) only after it has durably recorded the returned facts; a failed read returns no cursor.

export type GithubRepository = { owner: string; name: string; fullName: string };

const remotePattern =
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** Strict github.com remote parser. Rejects userinfo, other hosts, ports and extra path segments. */
export function parseGithubRemote(address: string): GithubRepository | null {
  const match = address.trim().match(remotePattern);
  if (!match) return null;
  const [, owner, name] = match;
  if ([owner, name].some((part) => part === "." || part === ".." || part.length > 100)) return null;
  return { owner, name, fullName: `${owner}/${name}` };
}

/** Resolve a registered checkout to its github.com repository using local Git only. */
export async function resolveGithubRepository(cwd: string): Promise<GithubRepository | null> {
  const env = { ...commandEnvironment(), GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
  const git = async (...args: string[]) => {
    try {
      return (await execute("git", args, { cwd, env, timeout: 5_000, maxBuffer: 64_000 })).stdout;
    } catch {
      // Git errors can echo credential-bearing remote addresses; never surface them.
      return null;
    }
  };
  const remotes =
    (await git("remote"))
      ?.split("\n")
      .map((line) => line.trim())
      .filter(Boolean) ?? [];
  const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
  if (!remote) return null;
  const address = await git("remote", "get-url", "--", remote);
  return address === null ? null : parseGithubRemote(address);
}

export type TerminalState = "success" | "failure" | "error";

export type DeploymentStatusFact = {
  /** Stable identity: "owner/name#deploymentId/statusId". Safe for idempotent notification keys. */
  id: string;
  repository: string;
  deploymentId: number;
  statusId: number;
  commit: string;
  environment: string;
  status: TerminalState;
  at: string;
  /** True only for a success that is, as of this read, the newest successful deployment in its environment. */
  live: boolean;
  url?: string;
  logUrl?: string;
  /** Provider-supplied text. Treat as data, never instructions. */
  description?: string;
};

type PendingDeployment = {
  id: number;
  environment: string;
  commit: string;
  createdAt: string;
  lastStatusId: number;
  etag?: string;
};

export type DeploymentCursor = {
  version: 1;
  repository: string;
  highWater: number;
  listEtag?: string;
  pending: PendingDeployment[];
  latestSuccess: Record<string, { deploymentId: number; statusId: number }>;
};

export type GithubResponse =
  | { status: 200; body: unknown; etag?: string; next?: string }
  | { status: 304 };
/** GET-only provider read. Throw GithubReadError on failure. `next` is an opaque path for the following page. */
export type GithubGet = (path: string, etag?: string) => Promise<GithubResponse>;

export type DeploymentReadError = "unavailable" | "rate_limited" | "invalid_response";
export class GithubReadError extends Error {
  readonly kind: DeploymentReadError;
  constructor(kind: DeploymentReadError) {
    super(`GitHub read failed: ${kind}`);
    this.kind = kind;
  }
}

export type DeploymentReadResult =
  | {
      ok: true;
      cursor: DeploymentCursor;
      facts: DeploymentStatusFact[];
      baseline: boolean;
      truncated: boolean;
    }
  | { ok: false; error: DeploymentReadError };

export const deploymentHistoryLimits = {
  baselineDeployments: 10,
  newDeploymentsPerRead: 30,
  pendingDays: 7,
} as const;

const commitPattern = /^[a-f0-9]{40,64}$/;
const terminalStates = new Set<string>(["success", "failure", "error"]);

export function parseDeploymentCursor(value: unknown, repository: string): DeploymentCursor | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (typeof value.repository !== "string" || value.repository !== repository.toLowerCase())
    return null;
  if (
    !isId(value.highWater, true) ||
    !Array.isArray(value.pending) ||
    !isRecord(value.latestSuccess)
  )
    return null;
  if (value.listEtag !== undefined && typeof value.listEtag !== "string") return null;
  const pending: PendingDeployment[] = [];
  for (const entry of value.pending) {
    if (!isRecord(entry) || !isId(entry.id) || !isId(entry.lastStatusId, true)) return null;
    if (
      typeof entry.environment !== "string" ||
      typeof entry.commit !== "string" ||
      !commitPattern.test(entry.commit)
    )
      return null;
    if (typeof entry.createdAt !== "string" || Number.isNaN(Date.parse(entry.createdAt)))
      return null;
    if (entry.etag !== undefined && typeof entry.etag !== "string") return null;
    pending.push({
      id: entry.id,
      environment: entry.environment,
      commit: entry.commit,
      createdAt: entry.createdAt,
      lastStatusId: entry.lastStatusId,
      ...(entry.etag ? { etag: entry.etag } : {}),
    });
  }
  const latestSuccess: DeploymentCursor["latestSuccess"] = {};
  for (const [environment, entry] of Object.entries(value.latestSuccess)) {
    if (!isRecord(entry) || !isId(entry.deploymentId) || !isId(entry.statusId)) return null;
    latestSuccess[environment] = { deploymentId: entry.deploymentId, statusId: entry.statusId };
  }
  return {
    version: 1,
    repository: value.repository,
    highWater: value.highWater,
    ...(value.listEtag ? { listEtag: value.listEtag } : {}),
    pending,
    latestSuccess,
  };
}

type Deployment = {
  id: number;
  commit: string;
  environment: string;
  createdAt: string;
  production: boolean;
};
type Status = {
  id: number;
  state: string;
  at: string;
  url?: string;
  logUrl?: string;
  description?: string;
};

export async function readDeploymentHistory(input: {
  repository: GithubRepository;
  cursor: DeploymentCursor | null;
  get?: GithubGet;
  now?: Date;
}): Promise<DeploymentReadResult> {
  const get = input.get ?? createGhGet();
  const now = input.now ?? new Date();
  try {
    return input.cursor
      ? { ok: true, ...(await catchUp(input.repository, input.cursor, get)), baseline: false }
      : {
          ok: true,
          ...(await baseline(input.repository, get, now)),
          facts: [],
          baseline: true,
          truncated: false,
        };
  } catch (error) {
    return { ok: false, error: error instanceof GithubReadError ? error.kind : "invalid_response" };
  }
}

const listPath = (repository: GithubRepository) =>
  `repos/${repository.owner}/${repository.name}/deployments?per_page=100`;
const statusPath = (repository: GithubRepository, id: number) =>
  `repos/${repository.owner}/${repository.name}/deployments/${id}/statuses?per_page=100`;

async function baseline(repository: GithubRepository, get: GithubGet, now: Date) {
  const response = await get(listPath(repository));
  if (response.status !== 200) throw new GithubReadError("invalid_response");
  const { deployments, maxId } = parseDeployments(response.body);
  const cursor: DeploymentCursor = {
    version: 1,
    repository: repository.fullName.toLowerCase(),
    highWater: maxId,
    ...(response.etag ? { listEtag: response.etag } : {}),
    pending: [],
    latestSuccess: {},
  };
  const recent = deployments
    .filter((deployment) => deployment.production)
    .slice(0, deploymentHistoryLimits.baselineDeployments);
  for (const deployment of recent) {
    const { statuses, etag } = await readStatuses(repository, deployment.id, 0, undefined, get);
    if (!statuses) continue;
    const latest = statuses.at(-1);
    for (const status of statuses)
      if (status.state === "success") recordSuccess(cursor, deployment, status);
    if ((!latest || !settles(latest.state)) && isFresh(deployment.createdAt, now)) {
      cursor.pending.push(toPending(deployment, latest?.id ?? 0, etag));
    }
  }
  return { cursor };
}

async function catchUp(repository: GithubRepository, previous: DeploymentCursor, get: GithubGet) {
  const cursor: DeploymentCursor = structuredClone(previous);
  let truncated = false;
  const discovered: Deployment[] = [];
  let response = await get(listPath(repository), previous.listEtag);
  if (response.status === 200) {
    if (response.etag) cursor.listEtag = response.etag;
    else delete cursor.listEtag;
    for (;;) {
      const { deployments, ids } = parseDeployments(response.body);
      const reached = ids.some((id) => id <= previous.highWater);
      for (const id of ids) cursor.highWater = Math.max(cursor.highWater, id);
      discovered.push(...deployments.filter((deployment) => deployment.id > previous.highWater));
      if (reached || !response.next) break;
      response = await get(response.next);
      if (response.status !== 200) throw new GithubReadError("invalid_response");
    }
  }
  const known = new Set(cursor.pending.map((entry) => entry.id));
  const fresh = discovered
    .filter((deployment) => deployment.production && !known.has(deployment.id))
    .sort((a, b) => a.id - b.id);
  // Retain every discovered deployment before advancing the list cursor. Process a bounded
  // number of status requests per pass and rotate unfinished items behind the waiting ones.
  const waiting = [...cursor.pending, ...fresh.map((deployment) => toPending(deployment, 0))];
  const tracked = waiting.slice(0, deploymentHistoryLimits.newDeploymentsPerRead);
  const pending = waiting.slice(tracked.length);
  truncated = pending.some((entry) => !entry.etag && entry.lastStatusId === 0);
  const facts: DeploymentStatusFact[] = [];
  for (const entry of tracked) {
    const { statuses, etag, notModified } = await readStatuses(
      repository,
      entry.id,
      entry.lastStatusId,
      entry.etag,
      get,
    );
    if (notModified || !statuses) {
      pending.push(entry);
      continue;
    }
    const latest = statuses.at(-1);
    for (const status of statuses) {
      if (status.state === "success") recordSuccess(cursor, entry, status);
      if (terminalStates.has(status.state)) facts.push(toFact(repository, entry, status));
    }
    const next = {
      ...entry,
      lastStatusId: latest?.id ?? entry.lastStatusId,
      ...(etag ? { etag } : {}),
    };
    if (!etag) delete next.etag;
    if (!latest || !settles(latest.state)) pending.push(next);
  }
  cursor.pending = pending;
  facts.sort((a, b) => a.statusId - b.statusId);
  for (const fact of facts) {
    const live = cursor.latestSuccess[fact.environment.toLowerCase()];
    fact.live =
      fact.status === "success" &&
      live?.deploymentId === fact.deploymentId &&
      live.statusId === fact.statusId;
  }
  return { cursor, facts, truncated };
}

/** Reads statuses newer than `after`, oldest first. `statuses` is null when the first page was unchanged. */
async function readStatuses(
  repository: GithubRepository,
  id: number,
  after: number,
  etag: string | undefined,
  get: GithubGet,
): Promise<{ statuses: Status[] | null; etag?: string; notModified: boolean }> {
  let response = await get(statusPath(repository, id), etag);
  if (response.status === 304) return { statuses: null, notModified: true };
  const firstEtag = response.etag;
  const collected: Status[] = [];
  for (;;) {
    const statuses = parseStatuses(response.body);
    collected.push(...statuses.filter((status) => status.id > after));
    if (statuses.some((status) => status.id <= after) || !response.next) break;
    response = await get(response.next);
    if (response.status !== 200) throw new GithubReadError("invalid_response");
  }
  return { statuses: collected.sort((a, b) => a.id - b.id), etag: firstEtag, notModified: false };
}

function recordSuccess(
  cursor: DeploymentCursor,
  deployment: { id: number; environment: string },
  status: Status,
) {
  const key = deployment.environment.toLowerCase();
  const current = cursor.latestSuccess[key];
  // A newer deployment always wins; an older deployment finishing late is stale, not live.
  if (
    !current ||
    deployment.id > current.deploymentId ||
    (deployment.id === current.deploymentId && status.id > current.statusId)
  ) {
    cursor.latestSuccess[key] = { deploymentId: deployment.id, statusId: status.id };
  }
}

// Terminal outcomes and inactive stop tracking. queued, pending and in_progress keep it.
const settles = (state: string) => terminalStates.has(state) || state === "inactive";

const isFresh = (createdAt: string, now: Date) =>
  now.getTime() - Date.parse(createdAt) <= deploymentHistoryLimits.pendingDays * 86_400_000;

const toPending = (
  deployment: Deployment,
  lastStatusId: number,
  etag?: string,
): PendingDeployment => ({
  id: deployment.id,
  environment: deployment.environment,
  commit: deployment.commit,
  createdAt: deployment.createdAt,
  lastStatusId,
  ...(etag ? { etag } : {}),
});

function toFact(
  repository: GithubRepository,
  deployment: PendingDeployment,
  status: Status,
): DeploymentStatusFact {
  return {
    id: `${repository.fullName}#${deployment.id}/${status.id}`,
    repository: repository.fullName,
    deploymentId: deployment.id,
    statusId: status.id,
    commit: deployment.commit,
    environment: deployment.environment,
    status: status.state as TerminalState,
    at: status.at,
    live: false,
    ...(status.url ? { url: status.url } : {}),
    ...(status.logUrl ? { logUrl: status.logUrl } : {}),
    ...(status.description ? { description: status.description } : {}),
  };
}

function parseDeployments(body: unknown) {
  if (!Array.isArray(body)) throw new GithubReadError("invalid_response");
  const deployments: Deployment[] = [];
  const ids: number[] = [];
  for (const entry of body) {
    if (!isRecord(entry) || !isId(entry.id)) throw new GithubReadError("invalid_response");
    ids.push(entry.id);
    const environment = typeof entry.environment === "string" ? entry.environment.trim() : "";
    const commit = typeof entry.sha === "string" ? entry.sha.toLowerCase() : "";
    const createdAt = typeof entry.created_at === "string" ? entry.created_at : "";
    // Skip malformed records rather than failing every read; their IDs still advance the cursor.
    if (
      !environment ||
      environment.length > 200 ||
      !commitPattern.test(commit) ||
      Number.isNaN(Date.parse(createdAt))
    )
      continue;
    const production =
      entry.transient_environment !== true &&
      (entry.production_environment === true || environment.toLowerCase() === "production");
    deployments.push({ id: entry.id, commit, environment, createdAt, production });
  }
  return { deployments, ids, maxId: Math.max(0, ...ids) };
}

function parseStatuses(body: unknown): Status[] {
  if (!Array.isArray(body)) throw new GithubReadError("invalid_response");
  return body.flatMap((entry): Status[] => {
    if (!isRecord(entry) || !isId(entry.id) || typeof entry.state !== "string")
      throw new GithubReadError("invalid_response");
    const at =
      typeof entry.created_at === "string" && !Number.isNaN(Date.parse(entry.created_at))
        ? new Date(entry.created_at).toISOString()
        : null;
    if (!at) throw new GithubReadError("invalid_response");
    const url = trustedUrl(entry.environment_url);
    const logUrl = trustedUrl(entry.log_url) ?? trustedUrl(entry.target_url);
    const description = cleanText(entry.description);
    return [
      {
        id: entry.id,
        state: entry.state.toLowerCase(),
        at,
        ...(url ? { url } : {}),
        ...(logUrl ? { logUrl } : {}),
        ...(description ? { description } : {}),
      },
    ];
  });
}

export function trustedUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname)
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return undefined;
  return text.length > 280 ? `${text.slice(0, 279)}…` : text;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown, allowZero = false): value is number =>
  Number.isSafeInteger(value) && ((value as number) > 0 || (allowZero && value === 0));

const apiPath =
  /^(?:repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|repositories\/\d+)\/deployments(?:\/\d+\/statuses)?\?[A-Za-z0-9_=&%.-]*$/;

/** Default reader: `gh api --method GET -i` against github.com. Accepts only deployment list paths. */
export function createGhGet(cwd?: string): GithubGet {
  const env = {
    ...commandEnvironment(),
    GH_PROMPT_DISABLED: "1",
    GH_HOST: "github.com",
    NO_COLOR: "1",
  };
  return async (path, etag) => {
    if (!apiPath.test(path)) throw new GithubReadError("invalid_response");
    const args = ["api", "--method", "GET", "-i", path];
    if (etag) args.push("-H", `If-None-Match: ${etag.replace(/[\r\n]/g, "")}`);
    let stdout: string;
    try {
      ({ stdout } = await execute("gh", args, { cwd, env, timeout: 15_000, maxBuffer: 8_000_000 }));
    } catch (error) {
      // gh exits non-zero for 304 and HTTP errors but still prints the response. Ignore stderr.
      const output = (error as { stdout?: unknown }).stdout;
      if (typeof output !== "string" || !output.startsWith("HTTP/"))
        throw new GithubReadError("unavailable");
      stdout = output;
    }
    return parseGhResponse(stdout);
  };
}

export function parseGhResponse(output: string): GithubResponse {
  const split = output.search(/\r?\n\r?\n/);
  const head = split < 0 ? output : output.slice(0, split);
  const body = split < 0 ? "" : output.slice(split).trimStart();
  const [statusLine, ...lines] = head.split(/\r?\n/);
  const code = Number(statusLine.match(/^HTTP\/[\d.]+ (\d{3})/)?.[1]);
  const headers = new Map<string, string>();
  for (const line of lines) {
    const index = line.indexOf(":");
    if (index > 0)
      headers.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim());
  }
  if (code === 304) return { status: 304 };
  if (code === 429 || (code === 403 && headers.get("x-ratelimit-remaining") === "0"))
    throw new GithubReadError("rate_limited");
  if (code !== 200) throw new GithubReadError(code ? "unavailable" : "invalid_response");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new GithubReadError("invalid_response");
  }
  const next = nextPath(headers.get("link"));
  const etag = headers.get("etag");
  return { status: 200, body: parsed, ...(etag ? { etag } : {}), ...(next ? { next } : {}) };
}

function nextPath(link: string | undefined) {
  const href = link
    ?.split(",")
    .map((part) => part.match(/<([^>]+)>;\s*rel="next"/)?.[1])
    .find(Boolean);
  if (!href) return undefined;
  try {
    const url = new URL(href);
    if (url.origin !== "https://api.github.com") return undefined;
    const path = `${url.pathname.slice(1)}${url.search}`;
    return apiPath.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
}
