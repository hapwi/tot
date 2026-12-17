import test from "node:test";
import assert from "node:assert/strict";
import { plainSummary } from "./fixtures/legacy-client-outcomes.ts";

test("card summaries preserve links, formatting, headings and empty paragraphs", () => {
  assert.equal(
    plainSummary("# Result\n\n> **Fixed** [Tot](https://example.com). ![Proof](image.png)"),
    "Fixed Tot. Proof",
  );
  assert.equal(plainSummary("** **\n\nUseful result\n\nMore evidence"), "Useful result");
  assert.equal(plainSummary("[outer[inner](url) and [second](url)"), "outer[inner and second");
  assert.equal(plainSummary("[not a link] and [yes](url)"), "[not a link] and yes");
  assert.equal(plainSummary("[unclosed](url"), "[unclosed](url");
  assert.equal(plainSummary(""), null);
  assert.equal(plainSummary("A long result", 6), "A lon…");
});
