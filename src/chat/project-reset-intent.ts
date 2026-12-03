// Only the original user message can select these destructive operations.
export type ResetScope = "worktrees" | "branches" | "worktrees-and-branches";

export function projectResetIntent(text: string): ResetScope | null {
  const words = text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:(?:ok(?:ay)?|yes|yeah)[, ]+|please )+/, "")
    .replace(/(?:,? please)?[.!]?$/, "");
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
