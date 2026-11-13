// @effect-diagnostics nodeBuiltinImport:off
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdTotUpdateWorker } from "./totUpdateHold.ts";

it.effect("activation holds all execution until commit and a cancelled hold never runs work", () =>
  Effect.gen(function* () {
    const directory = mkdtempSync(join(tmpdir(), "tot-update-worker-")), marker = join(directory, "hold.json");
    yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(directory, { recursive: true, force: true })));
    writeFileSync(marker, "{}");
    let calls = 0;
    const worker = Effect.sync(() => { calls++; });
    const first = yield* holdTotUpdateWorker(worker, marker).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    expect(calls).toBe(0);
    yield* Fiber.interrupt(first);
    expect(calls).toBe(0);
    const committed = yield* holdTotUpdateWorker(worker, marker).pipe(Effect.forkChild);
    yield* TestClock.adjust("1 second");
    expect(calls).toBe(0);
    rmSync(marker);
    yield* TestClock.adjust("100 millis");
    yield* Fiber.join(committed);
    expect(calls).toBe(1);
  }),
);
