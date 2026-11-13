// @effect-diagnostics nodeBuiltinImport:off - the update hold is a synchronous file check shared with the Tot host.
import { existsSync } from "node:fs";
import * as Effect from "effect/Effect";

/** Keep persisted effects unclaimed until Tot commits or rolls back its host update. */
export const holdTotUpdateWorker = <A, E, R>(worker: Effect.Effect<A, E, R>, marker: string) =>
  Effect.gen(function* () {
    while (existsSync(marker)) yield* Effect.sleep("100 millis");
    return yield* worker;
  });
