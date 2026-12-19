// @effect-diagnostics nodeBuiltinImport:off - Repository helpers also run directly in the Node host without an Effect runtime.
import { dirname, join, relative, sep } from "node:path";

// Old contributor identities and their private checkouts were issued with narrower permissions.
// Their records stay readable, but must never resume as ordinary native project workers.
export function retiredContributorId(threadId: string) {
  return /^thread:delegated-task:command%3Amcp%3A.+%3Adelegate-task%3Atot-team-[a-f0-9]{32}$/.test(threadId);
}

export function retiredProjectSession(threadId: string, cwd?: string | null) {
  if (retiredContributorId(threadId)) return true;
  const secretFile = process.env.TOT_CHAT_GATEWAY_SECRET_FILE;
  if (!cwd || !secretFile) return false;
  const path = relative(join(dirname(secretFile), "project-workspaces"), cwd).split(sep).join("/");
  return /^[0-9a-f]{64}\/[0-9a-f]{64}(?:\/|$)/.test(path);
}
