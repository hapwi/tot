import type { T3 } from "./t3.ts";
import { verifyFocusedReadiness } from "./autonomous-coordination.ts";
import { workerEnvironment, workerClient } from "./connections.ts";
import { shipmentId, closeoutAttempt } from "./shipment-closeout.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { localWorkerConnection } from "./provider/host-source.ts";
import { cleanupReceipt } from "./shipment-cleanup.ts";
import type { Store } from "./store.ts";
import { isRecord } from "./shared/json.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";
import type { Project } from "../native-viewers/src/lib/api.ts";
const execute = promisify(execFile);
const shortText = (value: string, limit: number) =>
  typeof value === "string" && value.trim() && value.length <= limit;

async function verifyRelease(
  store: Store,
  t3: T3,
  input: TotToolArguments["tot_record_shipment"],
  options: {
    readRepository?: (project: Project) => Promise<string>;
    readGithub?: (path: string) => Promise<unknown>;
  } = {},
) {
  const {
    readRepository = async (project: Project) => {
      if (!project.workspaceRoot)
        throw new Error("The authorized project has no local checkout root.");
      return (
        await execute("git", ["-C", project.workspaceRoot, "remote", "get-url", "origin"], {
          timeout: 5000,
        })
      ).stdout.trim();
    },
    readGithub = async (path: string): Promise<unknown> =>
      JSON.parse(
        (await execute("gh", ["api", path], { timeout: 15000, maxBuffer: 1000000 })).stdout,
      ),
  } = options;
  const work = store.all("work", "id=?", input.workId)[0];
  // The assignment's own computer verifies its worker, which may not be this host's T3.
  let route: ReturnType<typeof workerClient> | undefined;
  try {
    route = workerClient(store, t3, input.workId);
  } catch {}
  if (!work || !route || store.get(`stop:${work.id}`))
    throw new Error("The release assignment is unavailable or belongs to another environment.");
  const { client, environmentId } = route;
  const worker = store
    .get(`workers:${work.id}`, [])
    .find(
      (worker) =>
        worker.threadId === input.threadId &&
        worker.runId === input.runId &&
        worker.projectId === input.projectId,
    );
  const project = client.catalog()?.projects.find((project) => project.id === input.projectId);
  if (!worker || !project || (worker.environmentId && worker.environmentId !== environmentId))
    throw new Error("This release has no tracked worker in the authorized project.");
  if (
    !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(input.repository ?? "") ||
    !/^[a-f0-9]{40}$/.test(input.commit ?? "") ||
    !/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,79}$/.test(input.version ?? "")
  )
    throw new Error("Provide an exact repository, commit and version.");
  // The repository binding is read from a checkout on this host. A project on another computer has
  // none here, so refuse before registering a closeout that could never be verified or settled.
  if (!options.readRepository && !localWorkerConnection(client.connection()))
    throw new Error(
      "Repository verification requires a local Tot-host checkout. This project's files and Git are on another computer, so Tot cannot verify or record its shipment here.",
    );
  if (
    !shortText(input.summary, 500) ||
    ![input.changes, input.checks].every(
      (list) =>
        Array.isArray(list) &&
        list.length > 0 &&
        list.length <= 12 &&
        list.every((value) => shortText(value, 300)),
    )
  )
    throw new Error("Provide concise release changes and actual check summaries.");
  const id = shipmentId(environmentId, project.id, input.repository, input.commit, input.version);
  if (!closeoutAttempt(store, id))
    store.transaction(() => {
      store.set("shipment-closeouts", [
        ...store.get("shipment-closeouts", []),
        {
          delivery: {
            id,
            workId: work.id,
            projectId: project.id,
            projectTitle: project.title,
            status: "unverified",
            version: input.version,
            commit: input.commit,
            summary: input.summary.trim(),
            changes: input.changes,
            checks: input.checks,
            shippedAt: "",
            // Owner/repository and commit are validated above before recording the receipt.
            // react-doctor-disable-next-line react-doctor/git-provider-url-injection-risk
            repositoryUrl: `https://github.com/${input.repository}`,
            commitUrl: `https://github.com/${input.repository}/commit/${input.commit}`,
          },
          source: {
            environmentId,
            threadId: worker.threadId,
            runId: input.runId,
            itemId: input.itemId,
          },
          registeredAt: new Date().toISOString(),
        },
      ]);
      store.set(`shipment-cleanup:${id}`, cleanupReceipt(store, { id }));
    });
  const readiness = await verifyFocusedReadiness(store, client, work.id);
  const data = await client.call("t3_thread_read", {
    threadId: worker.threadId,
    itemId: input.itemId,
    runLimit: 50,
    maxCharsPerItem: 12000,
  });
  const run = data.recentRuns?.find((run) => run.runId === worker.runId);
  const item = data.items.find(
    (item) => item.itemId === input.itemId && item.runId === worker.runId,
  );
  if (
    data.thread.projectId !== project.id ||
    run?.status !== "completed" ||
    !run.completedAt ||
    !item ||
    item.createdBy !== "agent" ||
    !["message", "assistant_message"].includes(item.type) ||
    item.nextTextOffset != null ||
    item.textTruncated ||
    !item.text?.trim()
  )
    throw new Error(
      "Read a complete terminal release receipt from the exact tracked worker run first.",
    );
  const repository = input.repository.toLowerCase();
  const remote = await readRepository(project);
  const boundRepository = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/
    .exec(remote)?.[1]
    ?.toLowerCase();
  if (boundRepository !== repository)
    throw new Error("The release repository does not match the authorized project remote.");
  const githubObject = async (path: string) => {
    const value = await readGithub(path);
    if (!isRecord(value)) throw new Error("GitHub returned invalid release verification data.");
    return value;
  };
  const repo = await githubObject(`repos/${repository}`);
  if (
    typeof repo.full_name !== "string" ||
    repo.full_name.toLowerCase() !== repository ||
    typeof repo.default_branch !== "string" ||
    !repo.default_branch
  )
    throw new Error("GitHub returned a different repository.");
  const comparison = await githubObject(
    `repos/${repository}/compare/${input.commit}...${encodeURIComponent(repo.default_branch)}`,
  );
  if (
    !["identical", "ahead"].includes(String(comparison.status)) ||
    !isRecord(comparison.merge_base_commit) ||
    comparison.merge_base_commit.sha !== input.commit
  )
    throw new Error("The commit is not shipped on the repository default branch.");
  const manifest = await githubObject(
    `repos/${repository}/contents/package.json?ref=${input.commit}`,
  );
  let version;
  try {
    if (typeof manifest.content !== "string") throw new Error("Missing package manifest content.");
    const value: unknown = JSON.parse(Buffer.from(manifest.content, "base64").toString());
    version = isRecord(value) ? value.version : undefined;
  } catch {}
  if (version !== input.version)
    throw new Error("The shipped package version does not match the receipt.");
  const [repositoryOwner, repositoryName] = repo.full_name.split("/");
  const repositoryUrl = new URL(
    `${encodeURIComponent(repositoryOwner)}/${encodeURIComponent(repositoryName)}`,
    "https://github.com/",
  ).href;
  const commitUrl = new URL(`commit/${encodeURIComponent(input.commit)}`, `${repositoryUrl}/`).href;
  const event = {
    id,
    workId: work.id,
    projectId: project.id,
    projectTitle: project.title,
    version: input.version,
    status: "shipped",
    shippedAt: run.completedAt,
    summary: input.summary.trim(),
    changes: input.changes.map((value: string) => value.trim()),
    checks: input.checks.map((value: string) => value.trim()),
    repositoryUrl,
    commit: input.commit,
    commitUrl,
  };
  if (readiness !== (await verifyFocusedReadiness(store, client, work.id)))
    throw new Error("The focused contribution owners changed during release verification.");
  store.transaction(() => {
    if (
      store.get(`stop:${work.id}`) ||
      workerEnvironment(store, work.id) !== client.connection()?.environmentId
    )
      throw new Error("The assignment stopped or changed environment during verification.");
    const events = store.get("release-events", []);
    if (!events.some((previous: { id: string }) => previous.id === id))
      store.set("release-events", [...events, event]);
    if (!store.get(`release-source:${id}`))
      store.set(`release-source:${id}`, {
        environmentId,
        threadId: worker.threadId,
        runId: worker.runId,
        itemId: item.itemId,
        verifiedAt: new Date().toISOString(),
        verification: "github_default_branch_and_package_version",
      });
    if (!store.get(`shipment-cleanup:${id}`))
      store.set(`shipment-cleanup:${id}`, cleanupReceipt(store, event));
  });
  const recorded = store.get("release-events", []).find((event) => event.id === id);
  if (!recorded) throw new Error("The verified release receipt could not be read back.");
  return recorded;
}

export async function recordRelease(...args: Parameters<typeof verifyRelease>) {
  try {
    return await verifyRelease(...args);
  } catch (error) {
    const [store, t3, input] = args;
    let environmentId: string | undefined;
    try {
      environmentId = workerClient(store, t3, input.workId).environmentId;
    } catch {}
    const id = environmentId
      ? shipmentId(environmentId, input.projectId, input.repository, input.commit, input.version)
      : undefined;
    if (id && closeoutAttempt(store, id))
      store.set(
        "shipment-closeouts",
        store
          .get("shipment-closeouts", [])
          .map((entry) =>
            entry.delivery.id === id
              ? { ...entry, error: error instanceof Error ? error.message : String(error) }
              : entry,
          ),
      );
    if (id && closeoutAttempt(store, id))
      throw new Error(
        `${error instanceof Error ? error.message : String(error)} Closeout remains required: ${id}. Inspect tot_cleanup and finish independent checks.`,
        { cause: error },
      );
    throw error;
  }
}

/**
 * Verified releases from the given T3 environment(s), each checked against that environment's own
 * project catalog. Pass every connected worker environment to show work from other computers.
 */
export function releaseEvents(
  store: Pick<Store, "get">,
  environmentId: string | readonly string[] | undefined,
) {
  const allowed = new Set([environmentId ?? []].flat());
  const catalogs = [
    store.get("discovery"),
    ...(store.get("environment-registry")?.remotes ?? []).map((entry) =>
      store.get(`discovery:${entry.slot}` as `discovery:env-${string}`),
    ),
  ];
  const listed = (environmentId: string, projectId: string) =>
    catalogs.some(
      (catalog) =>
        (!catalog?.environmentId || catalog.environmentId === environmentId) &&
        catalog?.projects.some((project) => project.id === projectId),
    );
  return store.get("release-events", []).flatMap((event) => {
    const source = store.get(`release-source:${event.id}`);
    return source &&
      allowed.has(source.environmentId) &&
      listed(source.environmentId, event.projectId)
      ? [
          {
            ...event,
            verifiedAt: source.verifiedAt,
            verification: source.verification,
            settlement: store.get(`shipment-settlement:${event.id}`),
            cleanup: cleanupReceipt(store, event),
          },
        ]
      : [];
  });
}
