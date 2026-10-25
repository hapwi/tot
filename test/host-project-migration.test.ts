import test from "node:test";
import assert from "node:assert/strict";
import { sameHostIdentity } from "../scripts/host-install.ts";

test("host replacement accepts only the recorded transition into its existing native environment", () => {
  const previous = {
    instanceId: "instance",
    chatEnvironmentId: "chat",
    workerEnvironmentId: "external",
  };
  assert.equal(sameHostIdentity(previous, previous), true);
  const owned = {
    ...previous,
    workerEnvironmentId: "chat",
    projectExecution: "tot",
    previousWorkerEnvironmentId: "external",
  };
  assert.equal(sameHostIdentity(previous, owned), true);
  for (const change of [
    { instanceId: "other" },
    { chatEnvironmentId: "other" },
    { workerEnvironmentId: "other" },
    { projectExecution: null },
    { previousWorkerEnvironmentId: null },
    { previousWorkerEnvironmentId: "other" },
  ])
    assert.equal(sameHostIdentity(previous, { ...owned, ...change }), false);
});
