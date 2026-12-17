import assert from "node:assert/strict";
import test from "node:test";
import {
  routineReference,
  routineMessage,
  withRoutineLinks,
} from "../native-viewers/src/lib/chat/routine-references.ts";

test("several scheduled cards keep their exact targets alongside the user's question", () => {
  const cards = [
    routineReference("routine-" + "1".repeat(40), "Daily review"),
    routineReference("routine-" + "2".repeat(40), "Weekly review"),
  ];
  assert.deepEqual(routineMessage(withRoutineLinks("What ran?", cards)), {
    text: "What ran?",
    cards,
  });
  assert.match(withRoutineLinks("", cards), /recent results/);
});
