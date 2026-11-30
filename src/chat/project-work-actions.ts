import type { Store } from "../store.ts";
import { checkProjectSnapshot } from "./project-check.ts";
import { preparePublication, publicationStatus } from "./project-publication.ts";
import { recordGroupCheck, recordGroupPreparation, traceGroup } from "./project-streams.ts";
import { sharedProjectWork, teamSummary } from "./shared-project-work.ts";

/** Authenticate and pin the local decision before asynchronous process or transport work. */
export async function runProjectWork(
  store: Store,
  actor: Parameters<typeof sharedProjectWork>[1],
  args: Record<string, unknown>,
  guard = () => {},
) {
  if (args.action === "check") {
    const result = await checkProjectSnapshot(store, actor, args);
    if (typeof args.group === "string") {
      const board = teamSummary(
        store,
        actor.environmentId,
        typeof args.workspace === "string" ? args.workspace : actor.checkout,
      )!;
      recordGroupCheck(store, board, args.group, {
        command: String(args.command),
        runId: actor.runId,
        at: new Date().toISOString(),
        passed: result.passed,
        exitCode: result.exitCode,
        output: (result.stdout + "\n" + result.stderr).trim().slice(-4096),
      });
    }
    return result;
  }
  const operation = sharedProjectWork(store, actor, args);
  if ("trace" in operation && operation.trace)
    return traceGroup(store, operation.trace.board, operation.trace.id);
  if (!("publication" in operation) || !operation.publication) return operation;
  const plan = operation.publication;
  if (plan.kind === "status") return publicationStatus(plan.root);
  const receipt = await preparePublication(
    store,
    plan.root,
    plan.workspace,
    plan.base,
    plan.head,
    plan.token,
    plan.paths ?? undefined,
    () => {
      guard();
      sharedProjectWork(store, actor, args);
    },
  );
  if (plan.group) {
    const board = teamSummary(
      store,
      actor.environmentId,
      typeof args.workspace === "string" ? args.workspace : actor.checkout,
    )!;
    recordGroupPreparation(store, board, plan.group, receipt);
  }
  return receipt;
}
