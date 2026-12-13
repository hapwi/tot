// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off - gh is a host CLI and its fields are checked before use.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function githubBranchInUse(
  cwd: string,
  repo: string,
  branch: string,
  remoteExists: boolean,
) {
  const query = async (...args: string[]): Promise<unknown> =>
    JSON.parse((await exec("gh", args, { cwd, timeout: 15_000, maxBuffer: 128 * 1024 })).stdout);

  const [head, base, rules, protection] = await Promise.all([
    query(
      "pr",
      "list",
      "--repo",
      repo,
      "--head",
      branch,
      "--state",
      "open",
      "--limit",
      "1",
      "--json",
      "number",
    ),
    query(
      "pr",
      "list",
      "--repo",
      repo,
      "--base",
      branch,
      "--state",
      "open",
      "--limit",
      "1",
      "--json",
      "number",
    ),
    query("api", `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`),
    remoteExists ? query("api", `repos/${repo}/branches/${encodeURIComponent(branch)}`) : null,
  ]);
  if (
    !Array.isArray(head) ||
    !Array.isArray(base) ||
    !Array.isArray(rules) ||
    (remoteExists &&
      (typeof protection !== "object" || protection === null || !("protected" in protection)))
  )
    throw new Error("Branch protection or PR inventory could not be verified.");
  if (head.length || base.length) return "an open pull request uses this branch";
  if (rules.length || (typeof protection === "object" && protection && "protected" in protection && protection.protected !== false))
    return "remote branch is protected";
  return null;
}
