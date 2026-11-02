import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/"))
      return next(pathToFileURL(resolve("web/src", `${specifier.slice(2)}.ts`)).href, context);
    return next(specifier, context);
  },
});

const { planStep } = await import("../web/src/lib/update-everything.ts");
const plan = { version: "0.5.3", instanceId: "host", requestId: "req", startedAt: Date.now() };
const host = (
  backend: string,
  app: string | null,
  request: object | null = { id: "req", version: "0.5.3", phase: "completed" },
) =>
  ({
    instanceId: "host",
    backendVersion: backend,
    appVersion: app,
    available: true,
    request,
  }) as never;
const app = (phase: string, currentVersion = "0.5.2", mode = "automatic") =>
  ({ phase, currentVersion, version: "0.5.3", mode }) as never;

test("update everything finishes the host before this app downloads or installs", () => {
  assert.deepEqual(planStep(plan, null, app("available")), { kind: "wait-host" });
  assert.deepEqual(
    planStep(plan, host("0.5.2", "0.5.2", { id: "req", phase: "installing" }), app("available")),
    { kind: "wait-host" },
    "this app waits while the host is still installing",
  );
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("available")), {
    kind: "app",
    action: "download",
  });
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("ready")), {
    kind: "app",
    action: "install",
  });
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("downloading")), {
    kind: "wait-app",
  });
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("idle", "0.5.3")), { kind: "done" });
});

test("update everything checks this app once after the host reload, then waits", () => {
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("idle")), {
    kind: "app",
    action: "check",
  });
  assert.deepEqual(planStep({ ...plan, checked: true }, host("0.5.3", "0.5.3"), app("idle")), {
    kind: "wait-app",
  });
});

test("a failed host update or a different host stops the plan before this app changes", () => {
  const failed = planStep(
    plan,
    host("0.5.2", "0.5.2", {
      id: "req",
      phase: "error",
      error: "The backend did not confirm its update pause.",
    }),
    app("available"),
  );
  assert.deepEqual(failed, {
    kind: "host-failed",
    error: "The backend did not confirm its update pause.",
  });
  assert.equal(
    planStep(
      plan,
      { ...(host("0.5.3", "0.5.3") as object), instanceId: "other" } as never,
      app("available"),
    ).kind,
    "host-failed",
  );
});

test("matching versions do not bypass readiness or a different device update", () => {
  for (const request of [
    null,
    { id: "req", version: "0.5.3", phase: "installing" },
    { id: "other", version: "0.5.3", phase: "completed" },
  ]) {
    assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3", request), app("ready")), {
      kind: "wait-host",
    });
  }
});

test("a moving client release cannot replace the exact authorized version", () => {
  const changed = { ...(app("ready") as object), version: "0.5.4" } as never;
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), changed), {
    kind: "host-failed",
    error: "The desktop update offer changed. Check for updates before continuing.",
  });
});
