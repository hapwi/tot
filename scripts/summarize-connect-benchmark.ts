import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const directory = resolve(process.env.BENCH_DIR ?? "out/connect-performance");
const inputs = await Promise.all(
  ["comparison.json", "shaped.json"].map(async (file) =>
    JSON.parse(await readFile(join(directory, file), "utf8")),
  ),
);
assert.equal(inputs[0].fixtureSha256, inputs[1].fixtureSha256);
assert.deepEqual(inputs[0].sourceSha256, inputs[1].sourceSha256);
const paths = [
  "coldMs",
  "reconnectMs",
  "shellTransferMs",
  "shellParseMs",
  "cold.ms",
  "cold.parseMs",
  "cold.workMs",
  "cold.historyMs",
  "reset.ms",
  "replay.ms",
  "shellJsonBytes",
  "shellEncodedBytes",
  "cold.jsonBytes",
  "cold.wsWireBytes",
  "reset.jsonBytes",
  "reset.wsWireBytes",
  "replay.jsonBytes",
  "replay.wsWireBytes",
  "cold.visibleItems",
];
function value(row: Record<string, unknown>, path: string): number {
  const [key, child] = path.split(".");
  return Number(child === undefined ? row[key] : (row[key] as Record<string, unknown>)[child]);
}
const measurements = inputs.map((input) => {
  assert.equal(input.errors, 0);
  const summary = Object.fromEntries(
    ["before", "after"].map((side) => {
      const rows = input.output.filter((row: { side: string }) => row.side === side);
      assert.equal(rows.length, input.runs);
      return [
        side,
        Object.fromEntries(
          paths.map((path) => {
            const numbers = rows
              .map((row: Record<string, unknown>) => value(row, path))
              .sort((a: number, b: number) => a - b);
            assert.ok(numbers.every(Number.isFinite));
            return [
              path,
              {
                median: numbers[Math.floor(numbers.length / 2)],
                min: numbers[0],
                max: numbers.at(-1),
              },
            ];
          }),
        ),
      ];
    }),
  );
  return { ...input, summary };
});
console.log(
  JSON.stringify(
    {
      description:
        "Observed Tot transport and client-state measurements on deterministic synthetic fixtures. See connect-thread-performance.md for measurement scope and limits.",
      measurements,
    },
    null,
    2,
  ),
);
