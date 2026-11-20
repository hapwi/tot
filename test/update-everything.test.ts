import test from "node:test";
import type { UpdateState } from "../desktop/updates.ts";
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
const app = (
  phase: UpdateState["phase"],
  currentVersion = "0.5.2",
  mode: UpdateState["mode"] = "automatic",
): UpdateState => ({ phase, currentVersion, version: "0.5.3", mode, track: "stable" });

test("update everything waits without a host view, then downloads and installs after the receipt", () => {
  assert.deepEqual(planStep(plan, null, app("available")), { kind: "wait-host" });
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
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("checking")), { kind: "wait-app" });
  assert.deepEqual(
    planStep(plan, host("0.5.3", "0.5.3"), { ...app("ready"), installStage: "saving" }),
    { kind: "wait-app" },
  );
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("idle", "0.5.3")), { kind: "done" });
});

test("this app may download while the host updates, but not install until the receipt matches", () => {
  const updating = (phase: string) =>
    host("0.5.2", "0.5.2", { id: "req", version: "0.5.3", phase });
  for (const phase of ["queued", "downloading", "installing"]) {
    const step = planStep(plan, updating(phase), app("available"));
    assert.deepEqual(step, { kind: "download-app" });
    assert.notEqual(step.kind, "app");
  }
  assert.deepEqual(planStep(plan, updating("installing"), app("downloading")), {
    kind: "download-app",
  });
  assert.deepEqual(planStep(plan, updating("installing"), app("ready")), { kind: "wait-host" });
  assert.deepEqual(planStep(plan, host("0.5.3", "0.5.3"), app("ready")), {
    kind: "app",
    action: "install",
  });
  for (const phase of ["available", "ready"] as const) {
    const failed = planStep(
      plan,
      host("0.5.2", "0.5.2", {
        id: "req",
        version: "0.5.3",
        phase: "error",
        error: "The backend did not confirm its update pause.",
      }),
      app(phase),
    );
    assert.deepEqual(failed, {
      kind: "host-failed",
      error: "The backend did not confirm its update pause.",
    });
  }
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
  const offered = { ...(app("available") as object), version: "0.5.4" } as never;
  assert.equal(
    planStep(
      plan,
      host("0.5.2", "0.5.2", { id: "req", version: "0.5.3", phase: "installing" }),
      offered,
    ).kind,
    "host-failed",
  );
});
