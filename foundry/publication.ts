import { parseGithubRemote } from "../src/github-deployment-history.ts";
import { projectGit as git, remoteBase } from "../backend/packages/shared/src/projectGitSource.ts";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../src/store.ts";
import { exportPatch, gitFileOid, snapshotRecord } from "./snapshots.ts";

export type TrustedHostPublicationRequest = {
  route?: "project-bot";
  privateOnly?: boolean;
  /** Work the user named in chat. Only a group made entirely of that work may use this request. */
  scope?: ShipmentScope;
  originId: string;
  projectId: string;
  environmentId: string;
  owner: string;
  runId: string;
  dispatch: string;
  requestDigest: string;
};

export type ShipmentScope = { ship: string; keep: string[] };

const normalizedLabel = (label: string) => label.toLowerCase().replace(/[-_/]+/g, " ")
  .replace(/^(?:the|a|an)\s+/, "").replace(/\s+/g, " ").trim();

/** Null when every change in the group is the named work and none is work the user kept out. */
export function shipmentScopeMismatch(
  scope: ShipmentScope,
  work: readonly { title?: string; stream?: string }[],
) {
  const labels = work.map((item) => [item.stream, item.title].filter((label): label is string => !!label));
  if (!labels.length || labels.some((item) => !item.some((label) => normalizedLabel(label) === normalizedLabel(scope.ship))))
    return "it contains work other than " + JSON.stringify(scope.ship);
  const kept = scope.keep.find((phrase) => labels.some((item) => item.some((label) => normalizedLabel(label).includes(normalizedLabel(phrase)))));
  return kept ? "it contains " + JSON.stringify(kept) + ", which the user asked to leave alone" : null;
}

type PublicationScope = {
  snapshot: string;
  combinedSnapshot: string;
  revision: number;
  sourceRevision: number;
};

export type PublicationAuthorization = PublicationScope & (
  | {
      kind: "preview-approval";
      group: string | null;
      checkBasis: string | null;
      token: string | null;
    }
  | TrustedHostPublicationRequest & {
      kind: "trusted-host-request";
      group: string;
      checkBasis: string;
      token: string;
    }
);

export async function publicationStatus(root: string) {
  const { url: _url, ...remote } = await remoteBase(root);
  const readRef = async (ref: string) => {
    try {
      return (await git(root, ["rev-parse", "--verify", ref])).trim();
    } catch {
      return null;
    }
  };
  const localDefault = await readRef("refs/heads/" + remote.branch);
  return {
    ...remote,
    localDefault,
    tracking: await readRef("refs/remotes/" + remote.remote + "/" + remote.branch),
    localMatchesRemote: localDefault === remote.commit,
  };
}
export async function preparePublication(
  store: Store,
  root: string,
  workspace: string,
  base: string,
  head: string,
  token: unknown,
  selectedPaths?: string[],
  revalidate = () => {},
  approvedSnapshot?: string,
  inherited = base,
  refreshSession?: () => Promise<void>,
) {
  const target = await remoteBase(root);
  if (token !== target.token)
    throw new Error(
      "The publication base changed. Review publication-status and its current token.",
    );
  if (refreshSession) await refreshSession();
  revalidate();
  const branch = "tot/review-" + randomUUID(),
    final = join(workspace, branch.slice(4));
  const temp = mkdtempSync(join(workspace, ".preparing-"));
  let patch: string | undefined;
  let staging = true;
  try {
    await git(temp, [
      "init",
      "-q",
      "-b",
      branch,
      "--object-format=" + (target.commit.length === 64 ? "sha256" : "sha1"),
    ]);
    await git(temp, ["config", "core.hooksPath", "/dev/null"]);
    await git(temp, ["remote", "add", "origin", target.url]);
    await git(temp, ["config", "remote.origin.push", `refs/heads/${branch}:refs/heads/${branch}`]);
    await git(temp, [
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--",
      "origin",
      `refs/heads/${target.branch}:refs/remotes/origin/${target.branch}`,
    ]);
    if (
      (await git(temp, ["rev-parse", "refs/remotes/origin/" + target.branch])).trim() !==
      target.commit
    )
      throw new Error(
        "Remote moved during preparation. Read publication-status and review the new base.",
      );
    await git(temp, ["checkout", "-q", "--no-track", "-B", branch, target.commit]);
    const files = (snapshot: string) => new Map(
      snapshotRecord(store, snapshot).files.map((file) => [file.path, file]),
    );
    const paths = new Map(
      (await git(temp, ["ls-files", "--stage", "-z"]))
        .split("\0")
        .filter(Boolean)
        .map((entry) => {
          const pos = entry.indexOf("\t");
          return [entry.slice(pos + 1), entry.slice(0, pos).split(" ")] as const;
        }),
    );
    let before = files(base);
    let applyBase = base;
    const selected = selectedPaths && new Set(selectedPaths);
    const approved = approvedSnapshot && files(approvedSnapshot);
    const algorithm = target.commit.length === 64 ? "sha256" : "sha1";
    const matches = (
      entry: string[] | undefined,
      file: ReturnType<typeof snapshotRecord>["files"][number] | undefined,
    ) =>
      file
        ? entry?.[0] === (file.mode & 0o111 ? "100755" : "100644") &&
          entry[1] === gitFileOid(store, file.blob, algorithm)
        : !entry;
    if (inherited !== base) {
      const forkPoint = files(inherited);
      const changed = [...new Set([...before.keys(), ...forkPoint.keys()])].filter((path) => {
        const old = before.get(path), next = forkPoint.get(path);
        return old?.blob !== next?.blob || old?.mode !== next?.mode;
      });
      for (const path of changed) selected?.add(path);
      // An earlier release may have landed the entire inherited layer already.
      if (changed.length && changed.every((path) => matches(paths.get(path), forkPoint.get(path)))) {
        before = forkPoint;
        applyBase = inherited;
      }
    }
    for (const file of before.values()) {
      const entry = paths.get(file.path);
      if (matches(entry, file)) continue;
      // Another reviewed group can land first. Accept its exact approved bytes only.
      if (
        approved &&
        selected &&
        !selected.has(file.path) &&
        matches(entry, approved.get(file.path))
      )
        continue;
      throw new Error(
        "Publication conflict in " + file.path + ". Read publication-status, then use reconcile-publication on this exact group.",
      );
    }
    if (approved)
      for (const file of approved.values()) {
        if (
          !before.has(file.path) &&
          !selected?.has(file.path) &&
          paths.has(file.path) &&
          !matches(paths.get(file.path), file)
        )
          throw new Error(
            "Publication conflict in " +
              file.path +
            ". Remote contents differ from the approved sibling group. Use reconcile-publication.",
          );
      }
    for (const file of snapshotRecord(store, head).files)
      if (!before.has(file.path) && paths.has(file.path))
        throw new Error(
          "Publication conflict in " + file.path + ". The remote already contains that path. Use reconcile-publication.",
        );
    patch = exportPatch(store, applyBase, head, workspace);
    await git(temp, ["apply", "--check", "--index", "--", patch]);
    await git(temp, ["apply", "--index", "--", patch]);
    const tree = (await git(temp, ["write-tree"])).trim();
    staging = false;
    if (refreshSession) await refreshSession();
    if ((await remoteBase(root)).token !== token)
      throw new Error("Remote moved during preparation. Recheck the base before publication.");
    revalidate();
    renameSync(temp, final);
    return {
      path: final,
      tree,
      repository: parseGithubRemote(target.url)?.fullName ?? null,
      branch,
      baseCommit: target.commit,
      baseBranch: target.branch,
      snapshot: head,
      exportBase: base,
    };
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    if (
      !staging ||
      (error instanceof Error &&
        /^(Publication conflict|Remote moved|Cannot verify)/.test(error.message))
    )
      throw error;
    throw new Error(
      "Could not prepare the reviewed patch on the selected remote base. The workspace snapshot is retained.",
    );
  } finally {
    if (patch) rmSync(patch, { force: true });
  }
}

export type PreparedPublication = Omit<Awaited<ReturnType<typeof preparePublication>>, "exportBase"> & {
  exportBase?: string;
  authorization?: PublicationAuthorization;
  preview?: { snapshot: string; version: number; approvedAt: string; groups: string[] };
};
export async function preparedTreeIsCurrent(workspace: string, prep: PreparedPublication) {
  try {
    return /^tot\/review-[0-9a-f-]{36}$/.test(prep.branch) &&
      prep.path === join(workspace, prep.branch.slice(4)) &&
      realpathSync(prep.path) === prep.path && lstatSync(join(prep.path, ".git")).isDirectory() &&
      (await git(prep.path, ["symbolic-ref", "HEAD"])).trim() === "refs/heads/" + prep.branch &&
      (await git(prep.path, ["write-tree"])).trim() === prep.tree;
  } catch {
    return false;
  }
}
/** A branch name alone does not identify which changes were published. */
export async function matchingPreparedCommit(prep: PreparedPublication, commit: string) {
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(commit)) return false;
  try {
    const metadata = (await git(prep.path, ["show", "-s", "--format=%P%n%T", commit])).trim();
    return metadata === prep.baseCommit + "\n" + prep.tree;
  } catch {
    return false;
  }
}
