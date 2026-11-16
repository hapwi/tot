/** `size` is set on the first result of a stack: how many results it holds. */
export type Stack = { above: boolean; below: boolean; size?: number };

type StackRow = {
  key: string;
  kind: string;
  row?: { item: { type: string; messageId?: unknown } };
};

/** Worker results that arrive back to back read as one stack instead of separate cards. */
export function resultStacks(rows: readonly StackRow[]) {
  const result = rows.map(
    (row) =>
      row.kind === "message" &&
      row.row?.item.type === "assistant_message" &&
      /^tot-fact:[a-f0-9]{40}$/.test(String(row.row.item.messageId)),
  );
  const stacks = new Map<string, Stack>();
  rows.forEach((row, index) => {
    if (!result[index]) return;
    const above = Boolean(result[index - 1]),
      below = Boolean(result[index + 1]);
    if (!(above || below)) return;
    let size = 0;
    if (!above) while (result[index + size]) size++;
    stacks.set(row.key, above ? { above, below } : { above, below, size });
  });
  return stacks;
}
