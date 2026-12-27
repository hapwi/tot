import test from "node:test";
import assert from "node:assert/strict";
import {
  customizeRequest,
  personaInvocation,
  retainedPersonaSelection,
} from "../../Panels/lib/persona-routing.ts";
test("/customize addresses Tot for one turn even from a selected or quoted persona", () => {
  const personas = [{ id: "reviewer", name: "Reviewer" }];
  const text = "  /CUSTOMIZE Make the composer wider";
  const target = personaInvocation(text, personas, "reviewer", "reviewer");
  assert.equal(customizeRequest(text), "Make the composer wider");
  assert.equal(customizeRequest("/customize "), "");
  assert.equal(customizeRequest("/customize-more"), null);
  assert.equal(customizeRequest("What is /customize?"), null);
  assert.deepEqual(target, { type: "ordinary" });
  assert.equal(retainedPersonaSelection(target, "reviewer"), "reviewer");
});
