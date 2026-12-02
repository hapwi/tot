// Only the original user message can select these destructive operations.
export type ResetScope = "worktrees" | "branches" | "worktrees-and-branches" | "foundry";

export function projectResetIntent(text: string): ResetScope | null {
  const words = text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:(?:ok(?:ay)?|yes|yeah)[, ]+|please )+/, "")
    .replace(/(?:,? please)?[.!]?$/, "");
  if (
    /^reset foundry (?:back )?(?:to|with) (?:local )?main(?:[,;]? (?:and )?(?:remove|discard|delete) all (?:foundry )?(?:workspaces and snapshots|snapshots and workspaces))?$/.test(
      words,
    ) ||
    /^(?:sync foundry (?:to|with)|(?:(?:i|we) (?:just )?)?want foundry (?:back |to be )?in sync with) (?:local )?main[,;]? (?:with )?no (?:other )?(?:workspaces (?:or|and) snapshots|snapshots (?:or|and) workspaces)(?: at all)?$/.test(
      words,
    ) ||
    /^(?:delete|discard|remove) all foundry (?:workspaces and snapshots|snapshots and workspaces)(?: (?:in|for) this project)?$/.test(
      words,
    )
  )
    return "foundry";
  const cleanup =
    /^(?:delete|discard|remove|clean up|get rid of) all (?:the )?(?:(?:git|local) )?(work ?trees(?: and (?:all )?(?:local )?branches)?|branches)(?: (?:in|for) this project)?(?:[,;]? (?:except|but|keeping|keep) (?:the )?main(?: branch| checkout| worktree)?)?$/.exec(
      words,
    )?.[1];
  if (!cleanup) return null;
  return cleanup.includes(" and ")
    ? "worktrees-and-branches"
    : cleanup === "branches"
      ? "branches"
      : "worktrees";
}
