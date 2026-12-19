import { GitHubPullRequests } from "../github-pull-requests.ts";
import type { PullRequestActivity, PullRequestDetail } from "../../backend/packages/contracts/src/pullRequest.ts";
import { parseChangeRequestUrl } from "../../backend/packages/shared/src/changeRequestUrl.ts";
import { projectAuthorized } from "../connections.ts";
import { safeMemoryText } from "../personal-memory.ts";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import { projectIdentity } from "./specialist-routing.ts";
import { isRecord } from "../shared/json.ts";
import type { ChatProjection } from "./contracts.ts";

export const readPullRequestTool: McpTool = {
  name: "tot_pr_read",
  description: "Read one exact registered project's pull request. Returns its head, state and checks. Add body, discussion or a bounded diff only when useful. Omit the number for the current linked PR in a worker.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      projectId: { type: "string" },
      number: { type: "integer", minimum: 1 },
      url: { type: "string" },
      include: { type: "array", items: { enum: ["body", "discussion", "diff"] }, maxItems: 3 },
      diffOffset: { type: "integer", minimum: 0, description: "Continue an explicitly requested GitHub diff at nextDiffOffset." },
    },
  },
};

export const createPullRequestTool: McpTool = {
  name: "tot_pr_create",
  description: "Open or reuse a GitHub PR from your already-pushed, assigned branch and link it to this worker. For combined work only the integration owner opens the PR, after checking the merged result. Respect all delivery holds. Never pushes, merges or changes an existing PR. Read the receipt before retrying.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 240 },
      body: { type: "string", maxLength: 16000 },
      base: { type: "string", description: "Exact target branch. Omit for the repository’s default." },
      headSha: { type: "string", description: "Exact checked local HEAD that was pushed." },
      draft: { type: "boolean" },
    },
    required: ["title", "body", "headSha"],
  },
};

/** The first delegated input survives follow-ups, provider changes and restarts.
 * Later messages and agent-authored PR text cannot replace the required commits. */
export function projectWorkerDelivery(projection: ChatProjection) {
  const parent = projection.thread.lineage?.parentThreadId;
  if (!parent?.startsWith("tot-project-bot:")) return;
  const initial = projection.runs.find(run => run.ordinal === 1);
  const input = projection.messages.find(message => message.id === initial?.userMessageId);
  const delivery = input?.context?.totWorkerDelivery;
  if (delivery === undefined) return;
  if (input?.createdBy !== "agent" || input.creationSource !== "mcp" || input.senderThreadId !== parent ||
      !isRecord(delivery)) throw new Error("The original worker delivery could not be verified.");
  if (delivery.kind === "integration-input") return { kind: "integration-input" } as const;
  if (delivery.kind !== "integration" || !Array.isArray(delivery.inputs) ||
      delivery.inputs.length < 2 || delivery.inputs.length > 8)
    throw new Error("The original integration inputs could not be verified.");
  const commits = [delivery.base, ...delivery.inputs.map(item => isRecord(item) && item.sha)];
  if (!commits.every((sha): sha is string => typeof sha === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)))
    throw new Error("The original integration commits could not be verified.");
  return { kind: "integration", commits } as const;
}

export type TotPullRequestRef = { projectId: string; host: string; repository: string; number: number };

export const safePrText = (value: string, limit: number) =>
  safeMemoryText(value) ? value.slice(0, limit) : "[Credential-like text omitted]";

export function readExactPullRequest(
  rpc: T3ChatCoordinator["rpc"], ref: TotPullRequestRef, guard: () => void,
): Promise<PullRequestDetail> {
  guard();
  return rpc.request("pullRequests.detail", ref).then((result) => {
    guard();
    if (result.projectId !== ref.projectId || result.repository.toLowerCase() !== ref.repository.toLowerCase() ||
        result.number !== ref.number)
      throw new Error("The forge returned a different pull request. Nothing was changed.");
    return result;
  });
}

export async function readTotPullRequest(
  chat: Pick<T3ChatCoordinator, "store" | "rpc">,
  input: Record<string, unknown>,
  scope: {
    environmentId: string;
    projectId?: string;
    workspaceRoot?: string;
    linkedUrl?: string;
    bindRepository?: (canonicalKey: string) => void;
  },
  guard: () => void,
) {
  const url = input.url ?? (input.number === undefined ? scope.linkedUrl : undefined);
  const parsed = typeof url === "string" && url.length <= 2048 ? parseChangeRequestUrl(url) : null;
  if (url !== undefined && !parsed) throw new Error("Choose a valid pull request URL.");
  const number = parsed?.number ?? input.number;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1 ||
      (parsed && input.number !== undefined && input.number !== number))
    throw new Error("Choose an exact pull request number.");
  const includes = input.include ?? [];
  if (!Array.isArray(includes) || includes.length > 3 ||
      includes.some((section) => !["body", "discussion", "diff"].includes(section)))
    throw new Error("Choose body, discussion or diff.");
  const offset = input.diffOffset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Continue the diff at its returned offset.");
  if (scope.projectId && input.projectId !== undefined && input.projectId !== scope.projectId)
    throw new Error("Read your assigned project, or hand the explicitly requested question to its project bot.");
  const requested = scope.projectId ?? input.projectId;
  const environmentId = scope.environmentId;
  const repoOf = (project: Parameters<typeof projectIdentity>[0]) =>
    projectIdentity(project).repository?.toLowerCase();
  const locator = parsed && `${parsed.host}/${parsed.repository}`.toLowerCase();
  const verify = () => {
    guard();
    if (chat.rpc.runtime().environmentId !== environmentId)
      throw new Error("The Tot host changed before pull request lookup.");
  };
  verify();
  const candidates = (await chat.rpc.projectSnapshot()).filter((project) =>
    !project.deletedAt && projectAuthorized(chat.store, project.id, environmentId) &&
    (scope.workspaceRoot === undefined || scope.workspaceRoot === project.workspaceRoot) &&
    (requested !== undefined ? project.id === requested : locator && repoOf(project) === locator));
  verify();
  const project = candidates.length === 1 ? candidates[0] : null;
  const repo = project && repoOf(project);
  if (!project || !repo || (locator && repo !== locator))
    throw new Error("Choose the exact registered project that owns this pull request.");
  scope.bindRepository?.(repo);
  const [host, ...path] = repo.split("/");
  const ref = { projectId: project.id, host: host!, repository: path.join("/"), number };
  const current = () => {
    verify();
    if (!projectAuthorized(chat.store, project.id, environmentId))
      throw new Error("This project is no longer accessible.");
  };
  // The typical read uses a single request. Discussion is fetched only after the exact identity is verified.
  const detail = await readExactPullRequest(chat.rpc, ref, current);
  const [discussion, diff] = await Promise.all([
    includes.includes("discussion")
      ? chat.rpc.request("pullRequests.activity", ref).catch(() => null) as Promise<PullRequestActivity | null>
      : Promise.resolve(null),
    includes.includes("diff") && host === "github.com"
      ? new GitHubPullRequests(chat.store).diff(project.id, number, ref.repository).catch(() => null)
      : Promise.resolve(null),
  ]);
  current();
  const patch = diff && safeMemoryText(diff.patch) ? diff.patch : null;
  const checks = detail.checks ?? [];
  return {
    projectId: project.id, number, repository: ref.repository,
    url: safePrText(detail.url, 500), title: safePrText(detail.title, 240), state: detail.state,
    draft: detail.isDraft, headSha: detail.headSha, mergeability: detail.mergeability,
    head: detail.headBranch, base: detail.baseBranch, changedFiles: detail.changedFiles,
    checks: checks.slice(0, 12).map(({ name, status, required }) => ({ name: safePrText(name, 100), status, required })),
    checkCount: checks.length,
    ...(includes.includes("body") ? { body: safePrText(detail.body, 3000), bodyTruncated: detail.body.length > 3000 } : {}),
    ...(includes.includes("diff") ? (patch !== null ? {
      diff: patch.slice(offset, offset + 5000), nextDiffOffset: offset + 5000 < patch.length ? offset + 5000 : null,
    } : { diffUnavailable: true, ...(diff ? { diffRedacted: true } : {}) }) : {}),
    ...(includes.includes("discussion") && !discussion ? { discussionUnavailable: true } : {}),
    ...(discussion ? {
      discussion: discussion.comments.slice(-6).map(({ kind, body, url }) =>
        ({ kind, body: safePrText(body, 440), url: url && safePrText(url, 360) })),
      unresolvedThreads: discussion.reviewThreads.filter((item) => !item.isResolved).length,
      discussionTruncated: discussion.commentsTruncated || discussion.reviewThreadsTruncated ||
        discussion.comments.length > 6,
    } : {}),
  };
}


/**
 * Opening a PR for checked work is routine delivery for a full-access worker, so it needs no
 * separate approval. Only a request that holds or forbids pushing or a PR keeps the work local.
 */
export function allowsOpeningPullRequest(request: string) {
  return !(
    /\b(?:don['’]t|do not|never|without|not yet|hold|wait|until|before|unless)\b[^.?!\n]{0,80}\b(?:PRs?|pull requests?|push|publish)\b/iu.test(request) ||
    /\b(?:keep|leave)\b[^.?!\n]{0,40}\blocal(?:ly)?\b/iu.test(request)
  );
}
