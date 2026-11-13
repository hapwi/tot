import test from "node:test";
import assert from "node:assert/strict";
import { conciseTaskTitle } from "../src/shared/task-title.ts";

test("task titles are short, outcome-first names", () => {
  assert.equal(
    conciseTaskTitle(
      "Refine payment methods UI and placement with Claude, building on the earlier changes.",
    ),
    "Refine payment methods UI and placement",
  );
  assert.equal(
    conciseTaskTitle("okay can you have claude fix the ui of the payment methods now"),
    "Fix the ui of the payment methods",
  );
  assert.equal(
    conciseTaskTitle("In ledger-lib, add a subtract(a, b) function with a test."),
    "Add a subtract(a, b) function with a test",
  );
  assert.equal(conciseTaskTitle("Fix login"), "Fix login");
  assert.equal(
    conciseTaskTitle("Build a complete, polished trainer app"),
    "Build a complete, polished trainer app",
  );
  assert.equal(
    conciseTaskTitle("Build a complete, modern, polished trainer app"),
    "Build a complete, modern, polished trainer app",
  );
  const long = conciseTaskTitle(
    "Redesign the booking page cards-on-file section and manage-cards dialog to be modern",
  );
  assert.ok(long.length <= 60 && long.endsWith("…") && !/\s…$/.test(long));
});
