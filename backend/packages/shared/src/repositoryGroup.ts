// @effect-diagnostics nodeBuiltinImport:off - Repository helpers also run directly in the Node host without an Effect runtime.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { projectGit } from "./projectGitSource.ts";

type Registration = { id: string; workspaceRoot: string };
type Member = Registration & { identity: string; folder: string };
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const git = async (cwd: string, ...args: string[]) => (await projectGit(cwd, args)).trim();

// Group identity travels between hosts. Paths and local-only repositories belong to one host.
async function memberInfo(registration: Registration, environment: string) {
  const workspaceRoot = await realpath(registration.workspaceRoot);
  if (await realpath(await git(workspaceRoot, "rev-parse", "--show-toplevel")) !== workspaceRoot)
    throw new Error("Choose the top-level folder of each Git repository.");
  const remote = await git(workspaceRoot, "remote", "get-url", "origin").catch(() => "");
  const scp = remote.match(/^(?:[^/@:]+@)?([\w.-]+):([^/].*)$/);
  let identity = "local:" + digest(JSON.stringify([environment, workspaceRoot]));
  let origin = "";
  if (scp || /^(?:https?|ssh|git):\/\//.test(remote)) {
    const url = new URL(scp ? "ssh://" + scp[1] + "/" + scp[2] : remote);
    const path = url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
    identity = url.host.toLowerCase() + "/" + path;
    url.password = "";
    if (url.protocol !== "ssh:") url.username = "";
    url.search = "";
    url.hash = "";
    origin = scp ? remote : url.toString();
  }
  const name = basename(identity.startsWith("local:") ? workspaceRoot : identity);
  const folder = name.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 80) || "repository";
  return { ...registration, workspaceRoot, identity, folder, origin };
}

async function publishDirectory(target: string, create: (stage: string) => Promise<void>) {
  if (await stat(target).then(s => s.isDirectory(), e => {
    if (e.code === "ENOENT") return false;
    throw e;
  })) return;
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(dirname(target), ".prepare-"));
  try {
    await create(stage);
    await rename(stage, target).catch(e => {
      if (e.code !== "EEXIST" && e.code !== "ENOTEMPTY") throw e;
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function checkout(parent: string, member: Member & { origin: string }, base: string, branch?: string, fromOrigin = false) {
  if (branch) await git(member.workspaceRoot, "check-ref-format", "--branch", branch);
  const target = join(parent, member.folder);
  await git(parent, "clone", "--no-local", "--no-checkout", "--", member.workspaceRoot, target);
  await git(target, "remote", "remove", "origin");
  if (member.origin) await git(target, "remote", "add", "origin", member.origin);
  if (fromOrigin && member.origin) {
    const ref = base === "HEAD" ? "HEAD" : "refs/heads/" + base.replace(/^(?:refs\/remotes\/origin\/|origin\/|refs\/heads\/)/, "");
    if (ref !== "HEAD") await git(target, "check-ref-format", ref);
    await git(target, "fetch", "--no-tags", "--", "origin", ref);
  }
  const sha = fromOrigin && member.origin
    ? await git(target, "rev-parse", "--verify", "FETCH_HEAD^{commit}")
    : await git(member.workspaceRoot, "rev-parse", "--verify", "--end-of-options", base + "^{commit}");
  if (branch) await git(target, "checkout", "-B", branch, sha);
  else await git(target, "checkout", "--detach", sha);
}

export async function createRepositoryGroup(baseDir: string, environment: string, projects: Registration[]) {
  if (projects.length < 2 || projects.length > 32) throw new Error("Select between 2 and 32 repositories.");
  const entries = await Promise.all(projects.map(p => memberInfo(p, environment)));
  entries.sort((a, b) => a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0);
  if (new Set(entries.map(e => e.identity)).size !== entries.length)
    throw new Error("Choose one checkout per repository.");
  const key = digest(JSON.stringify(entries.map(e => e.identity)));
  const root = join(baseDir, "repository-groups", key);
  const used = new Set<string>();
  for (const e of entries) {
    while (used.has(e.folder.toLowerCase())) e.folder += "-" + digest(e.identity).slice(0, 8);
    used.add(e.folder.toLowerCase());
  }
  await publishDirectory(root, async stage => {
    const project = join(stage, "project");
    await mkdir(project);
    for (const e of entries) await checkout(project, e, "HEAD");
    await writeFile(join(stage, "members.json"), JSON.stringify({
      environment, members: entries.map(({ origin: _omitted, ...member }) => member),
    }), { mode: 0o600 });
  });
  const saved = await readGroup(root);
  if (!entries.every((e, i) => saved.members[i]?.workspaceRoot === e.workspaceRoot && saved.members[i]?.id === e.id))
    throw new Error("This group already uses another set of checkouts on this computer.");
  return { projectId: "tot-group:" + key, workspaceRoot: join(root, "project") };
}

async function readGroup(root: string): Promise<{ environment: string; members: Member[] }> {
  return JSON.parse(await readFile(join(root, "members.json"), "utf8"));
}

export function isGroupProjectPath(projectRoot: string) {
  const root = dirname(projectRoot);
  return basename(projectRoot) === "project" && /^[0-9a-f]{64}$/.test(basename(root)) &&
    basename(dirname(root)) === "repository-groups";
}

export function repositoryGroupRoot(baseDir: string, projectRoot: string) {
  const root = dirname(projectRoot);
  return isGroupProjectPath(projectRoot) && dirname(root) === resolve(baseDir, "repository-groups") ? root : null;
}

export async function groupWorkerFolder(root: string, threadId: string, resolveRegistration: (id: string) => Promise<string | undefined>, base = "HEAD", branch?: string, fromOrigin = false) {
  const folder = join(root, "workers", digest(threadId));
  const group = await readGroup(root);
  const members = await Promise.all(group.members.map(async member => {
    const registered = await resolveRegistration(member.id);
    if (!registered || await realpath(registered) !== member.workspaceRoot)
      throw new Error("A group member's checkout is no longer registered on this host.");
    const current = await memberInfo(member, group.environment);
    if (current.identity !== member.identity) throw new Error("A group member now points to a different repository.");
    return { ...current, folder: member.folder };
  }));
  await publishDirectory(folder, async stage => {
    const workerBranch = branch ?? "tot-work-" + digest(threadId).slice(0, 12);
    for (const member of members) await checkout(stage, member, base, workerBranch, fromOrigin);
  });
  return folder;
}
