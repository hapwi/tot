// Only the original user message can select these destructive operations.
export type ResetScope = "worktrees" | "branches" | "worktrees-and-branches" | "sync-main";

export function projectResetIntent(text: string): ResetScope | null {
  const words = text
    .toLowerCase()
    .replace(/’/g, "'")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:(?:ok(?:ay)?|yes|yeah)[, ]+|please )+/, "")
    .replace(/(?:,? please)?[.!]?$/, "");
  if (syncMainIntent(words)) return "sync-main";
  // Require both a cleanup instruction and an explicit statement of what can go.
  const closeout = words
    .replace(/^(?:and )?(?:also )?(?:yeah )?(?:everything (?:is |has been )?shipped[,.]? (?:so )?)?/, "")
    .replace(/^dothe /, "do the ");
  if (/^(?:do (?:the )?(?:proper )?clean ?up|clean up)(?: now)?[.,;]? (?:we|i) (?:don't|dont|do not) need any (?:of the )?other work ?trees (?:or|and) (?:local )?bra?nches$/.test(closeout))
    return "worktrees-and-branches";
  const cleanup =
    /^(?:delete|discard|remove|clean up|get rid of) (?:all (?:the )?(?:other )?|the other )(?:(?:git|local) )?(work ?trees(?: and (?:all )?(?:local )?branches)?|branches)(?: (?:in|for) this project)?(?:[,;]? (?:except|but|keeping|keep) (?:the )?main(?: branch| checkout| worktree)?)?$/.exec(
      words,
    )?.[1];
  if (!cleanup) return null;
  return cleanup.includes(" and ")
    ? "worktrees-and-branches"
    : cleanup === "branches"
      ? "branches"
      : "worktrees";
}


// Both the discard and the target must be in the authenticated user message. Parse
// whole clauses, so quoting a command or adding a retention condition can't opt in.
function syncMainIntent(words: string) {
  const clauses = words.replace(/\bplease\b/g, "").split(/[.!;]+|,? and (?=(?:just )?(?:sync|(?:get|bring) (?:everything|the checkout))\b)/)
    .map((clause) => clause.trim().replace(/\s+/g, " ").replace(/,$/, ""))
    .filter(Boolean);
  const discard = /^(?:we (?:don't|dont|do not) need any local work|(?:discard|delete|remove|get rid of) (?:all |the )?(?:remaining )?local (?:work|changes|edits))$/;
  const sync = /^(?:just )?(?:(?:get|bring) (?:everything|the (?:checkout|repo|repository)) (?:back )?in sync|sync(?: (?:everything|the (?:checkout|repo|repository)))?) (?:with|to) (?:remote main|origin\/main)$/;
  const supporting = /^(?:we can get rid of anything (?:that's|thats|that is) not accounted for|so (?:for )?the remaining things just get rid of them)$/;
  return clauses.some((clause) => discard.test(clause)) &&
    clauses.some((clause) => sync.test(clause)) &&
    clauses.every((clause) => discard.test(clause) || sync.test(clause) || supporting.test(clause));
}
