/** Content identities for bounded serialized result rows, including identical repeated entries. */
export function keyedEntries<T>(values: readonly T[]) {
  const occurrences = new Map<string, number>();
  return values.map((value) => {
    const content = JSON.stringify(value);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { value, key: JSON.stringify([content, occurrence]) };
  });
}
