import test from "node:test";
import assert from "node:assert/strict";
import { plainSummary } from "../web/src/lib/outcomes.ts";
import { workerUpdate } from "../web/src/lib/chat/worker-update.ts";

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

test("large malformed Markdown stays available in card details without blocking summary selection", () => {
  const tail = "[".repeat(50000);
  const body = `Fixed connection.\n\n${tail}`;
  const card = workerUpdate(
    `tot-fact:${"a".repeat(40)}`,
    `**Worker update** · Run completed · Tot: Connection\n\n${body}`,
  )!;
  assert.equal(card.summary, "Fixed connection.");
  assert.equal(card.result, body);
  assert.equal(card.body, body);
  assert.equal(plainSummary(tail), `${"[".repeat(219)}…`);
  assert.equal(plainSummary("[a](".repeat(10000)), `${"[a](".repeat(55).slice(0, 219)}…`);
});
