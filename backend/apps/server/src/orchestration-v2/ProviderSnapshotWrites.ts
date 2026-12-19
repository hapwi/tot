import type { OrchestrationV2DomainEvent, OrchestrationV2StoredEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";

import type { EventSinkV2Error, EventSinkV2Shape } from "./EventSink.ts";
import { serializedSize } from "./LiveStreamBudget.ts";

interface Snapshot extends Request.Request<OrchestrationV2StoredEvent, EventSinkV2Error> {
  readonly _tag: "ProviderSnapshot";
  readonly event: OrchestrationV2DomainEvent;
}
const snapshot = Request.tagged<Snapshot>("ProviderSnapshot");

// Each run consumes its stream serially and awaits the durable result before
// submitting another event. Share a commit only across concurrent producers
// already runnable this turn, with no timer or additional background queue.
export function snapshotWriter(write: EventSinkV2Shape["write"]) {
  const resolver = RequestResolver.make<Snapshot>((entries) =>
    Effect.gen(function* () {
      let start = 0;
      while (start < entries.length) {
        let end = start;
        let bytes = 0;
        while (end < entries.length) {
          if (entries.length > 1) bytes += serializedSize(entries[end]!.request.event);
          if (end > start && bytes > 1024 * 1024) break;
          end++;
        }
        const group = entries.slice(start, end);
        const result = yield* Effect.exit(write({ events: group.map(e => e.request.event) }));
        // An ambiguous commit must never be retried as individual events.
        for (const [i, entry] of group.entries()) {
          entry.completeUnsafe(Exit.isSuccess(result) ? Exit.succeed(result.value[i]!) : Exit.failCause(result.cause));
        }
        start = end;
      }
    }),
  ).pipe(RequestResolver.batchN(64));
  return (event: OrchestrationV2DomainEvent) => Effect.request(snapshot({ event }), resolver);
}
