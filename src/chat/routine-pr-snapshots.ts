import { readTotPullRequest } from "./pull-request-tools.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { McpTool } from "../shared/worker-mcp.ts";

const MAX_NUMBERS = 4;
const MAX_PARALLEL = 2;
const MAX_SNAPSHOT_BYTES = 4_096;
const active = new WeakSet<object>();

export const routinePrSnapshotsTool: McpTool & {
  annotations: { readOnlyHint: true; destructiveHint: false };
} = {
  name: "tot_pr_snapshot_batch",
  description: "For an active saved Main Tot project routine, read 2–4 known PR numbers in its own registered repository. One call returns the same bounded metadata as separate tot_pr_read calls; no writes, bodies, discussion or diffs. Otherwise use tot_pr_read.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["numbers"],
    properties: {
      numbers: {
        type: "array",
        minItems: 2,
        maxItems: MAX_NUMBERS,
        uniqueItems: true,
        items: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      },
    },
  },
};

type Snapshot = Awaited<ReturnType<typeof readTotPullRequest>>;
type Result = { number: number; snapshot: Snapshot } | { number: number; unavailable: true };

export async function readRoutinePrSnapshots(
  chat: Pick<T3ChatCoordinator, "rpc" | "store">,
  args: Record<string, unknown>,
  scope: { environmentId: string; projectId: string; workspaceRoot: string },
  assertCurrent: () => void,
): Promise<{ projectId: string; results: Result[] }> {
  if (Object.keys(args).some((key) => key !== "numbers") ||
      !Array.isArray(args.numbers) || args.numbers.length < 2 || args.numbers.length > MAX_NUMBERS ||
      [...args.numbers].some((item) => typeof item !== "number" || !Number.isSafeInteger(item) || item < 1) ||
      new Set(args.numbers).size !== args.numbers.length) {
    throw new Error("Choose two to four distinct PR numbers from the saved project; use tot_pr_read for one.");
  }
  const numbers = [...args.numbers] as number[];
  assertCurrent();
  if (active.has(chat)) throw new Error("Wait for the project's existing PR snapshot batch.");
  active.add(chat);
  let repository: string | undefined;
  let repositoryChanged = false;
  const guard = () => {
    assertCurrent();
    if (repositoryChanged) throw new Error("The saved project's repository changed during the snapshot batch.");
  };
  const pinned = { ...scope, bindRepository(canonicalKey: string) {
    if (repository !== undefined && repository !== canonicalKey) repositoryChanged = true;
    guard();
    repository = canonicalKey;
  } };
  try {
    const results: Result[] = [];
    for (let start = 0; start < numbers.length; start += MAX_PARALLEL) {
      guard();
      const group = numbers.slice(start, start + MAX_PARALLEL);
      const settled = await Promise.allSettled(group.map(async (number) => {
        guard();
        const snapshot = await readTotPullRequest(chat, { number }, pinned, guard);
        guard();
        if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_SNAPSHOT_BYTES)
          throw new Error("The PR snapshot exceeded the batch size limit.");
        return snapshot;
      }));
      // If the routine or project stopped being current, do not expose even completed reads.
      guard();
      settled.forEach((result, index) => {
        const number = group[index]!;
        results.push(result.status === "fulfilled"
          ? { number, snapshot: result.value }
          : { number, unavailable: true });
      });
    }
    return { projectId: scope.projectId, results };
  } finally {
    active.delete(chat);
  }
}
