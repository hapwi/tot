import { ownerRequestId } from "./request-owner.ts";
import type { T3 } from "./t3.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./store.ts";
import type { ReleaseCoverage } from "./shared/task-records.ts";
import { isRecord } from "./shared/json.ts";
export interface ReleaseCoverageInput {
  releaseId: string;
  workId: string;
  threadId: string;
  runId: string;
  itemId: string;
  commit: string;
  reason: string;
}
const execute = promisify(execFile);
const root = (store: Store, id: string) => ownerRequestId(store, id);

// Inclusion requires exact native ownership and ancestry of the shipped commit, never a label.
export async function recordReleaseCoverage(
  store: Store,
  t3: T3,
  input: ReleaseCoverageInput,
  {
    readGithub = async (path: string): Promise<unknown> =>
      JSON.parse(
        (await execute("gh", ["api", path], { timeout: 15000, maxBuffer: 1000000 })).stdout,
      ),
  } = {},
) {
  const release = store.get("release-events", []).find((release) => release.id === input.releaseId),
    source = store.get(`release-source:${input.releaseId}`);
  const environmentId = t3.connection()?.environmentId;
  const rows = store
    .all("work")
    .filter((work) => root(store, work.id) === root(store, input.workId));
  const worker = rows
    .flatMap((work) => store.get(`workers:${work.id}`, []))
    .find(
      (worker) =>
        worker.threadId === input.threadId &&
        worker.runId === input.runId &&
        worker.environmentId === environmentId,
    );
  if (
    release?.status !== "shipped" ||
    source?.verification !== "github_default_branch_and_package_version" ||
    source.environmentId !== environmentId ||
    !environmentId ||
    !worker?.runId ||
    worker.projectId !== release.projectId ||
    !/^[a-f0-9]{40}$/.test(input.commit ?? "") ||
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 2000
  )
    throw new Error(
      "Select a verified release and exact accepted contribution in its project, with a full commit and evidence.",
    );
  const page = await t3.call("t3_thread_read", {
    threadId: worker.threadId,
    itemId: input.itemId,
    limit: 1,
    runLimit: 50,
    maxCharsPerItem: 24000,
  });
  const item = page.items?.find(
    (item) =>
      item.itemId === input.itemId &&
      item.runId === worker.runId &&
      item.sourceThreadId === worker.threadId &&
      item.createdBy === "agent" &&
      item.visibility === "local" &&
      ["message", "assistant_message"].includes(item.type),
  );
  const mentionsCommit = item?.text
    ?.match(/\b[a-f0-9]{8,40}\b/g)
    ?.some((commit) => input.commit.startsWith(commit));
  if (
    page.thread?.threadId !== worker.threadId ||
    page.thread.projectId !== release.projectId ||
    page.recentRuns?.find((run) => run.runId === worker.runId)?.status !== "completed" ||
    !item?.text?.trim() ||
    !mentionsCommit ||
    item.textTruncated ||
    item.nextTextOffset != null
  )
    throw new Error(
      "Inspect the complete accepted successful result identifying this contribution commit.",
    );
  const repository = new URL(release.repositoryUrl).pathname.slice(1);
  const included = async (commit: string) => {
    const comparison = await readGithub(
      `repos/${repository}/compare/${commit}...${release.commit}`,
    );
    return (
      isRecord(comparison) &&
      typeof comparison.status === "string" &&
      ["identical", "ahead"].includes(comparison.status) &&
      isRecord(comparison.merge_base_commit) &&
      comparison.merge_base_commit.sha === commit
    );
  };
  if (!(await included(input.commit)))
    throw new Error("This contribution commit is not covered by the exact verified shipment.");
  const pullRequests: ReleaseCoverage["pullRequests"] = [];
  for (const pr of (page.thread.pullRequests ?? [])
    .filter(
      (pr: { host: string; repository: string }) =>
        pr.host === "github.com" && pr.repository.toLowerCase() === repository.toLowerCase(),
    )
    .slice(0, 20)) {
    // eslint-disable-next-line react-doctor/async-await-in-loop -- GitHub asks integrations to make API requests serially
    const live = await readGithub(`repos/${repository}/pulls/${pr.number}`);
    if (
      isRecord(live) &&
      live.html_url === pr.url &&
      live.merged_at &&
      typeof live.merge_commit_sha === "string" &&
      /^[a-f0-9]{40}$/.test(live.merge_commit_sha) &&
      (await included(live.merge_commit_sha))
    )
      pullRequests.push({
        repository: pr.repository,
        number: pr.number,
        url: pr.url,
        commit: live.merge_commit_sha,
      });
  }
  const receipt: ReleaseCoverage = {
    releaseId: release.id,
    version: release.version,
    workId: root(store, input.workId),
    contributionWorkId: input.workId,
    projectId: release.projectId,
    environmentId,
    threadId: worker.threadId,
    runId: worker.runId,
    itemId: item.itemId,
    commit: input.commit,
    pullRequests,
    reason: input.reason,
    verification: "accepted_result_and_shipped_commit_ancestry",
  };
  store.transaction(() => {
    if (
      t3.connection()?.environmentId !== environmentId ||
      !rows.some((row) =>
        store
          .get(`workers:${row.id}`, [])
          .some(
            (saved) =>
              saved.threadId === worker.threadId &&
              saved.runId === worker.runId &&
              saved.environmentId === environmentId,
          ),
      )
    )
      throw new Error("Contribution ownership changed during verification.");
    const prior = store.get("release-coverages", []),
      index = prior.findIndex(
        (entry) =>
          entry.releaseId === receipt.releaseId &&
          entry.workId === receipt.workId &&
          entry.threadId === receipt.threadId &&
          entry.runId === receipt.runId &&
          entry.commit === receipt.commit,
      );
    if (index < 0) prior.push(receipt);
    else prior[index] = receipt;
    store.set("release-coverages", prior);
  });
  return receipt;
}
