// Adapted from T3 Code's gitHubPullRequestEvents tests (e64c9c4be9).
// Copyright (c) 2026 T3 Tools Inc. MIT license in backend/LICENSE.
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import { GitHubApiResponseError } from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as Events from "./gitHubPullRequestEvents.ts";

const target = { host: "github.com", repository: "owner/repo", number: 7 };
const url = "https://api.github.com/event-subscriptions/123/events";
const setup = Effect.fn("setup")(function* (status: number, eventsUrl = url, silent = false) {
  const requests: GitHubRest.GitHubRestInput[] = [];
  const connections: string[] = [];
  const rest = GitHubRest.GitHubRest.of({
    credential: () => Effect.succeed({ token: Redacted.make("test"), fingerprint: "test" }),
    rest: input => {
      requests.push(input);
      if (status >= 400) return Effect.fail(new GitHubApiResponseError({
        status, host: target.host, operation: input.operation,
      }));
      return Effect.succeed({
        status, body: JSON.stringify({ id: 123, events_url: eventsUrl }),
        headers: {}, truncated: false, invalidUtf8: false,
      });
    },
  });
  const client = HttpClient.make(request => Effect.sync(() => {
    connections.push(request.url);
    const body = silent ? new ReadableStream() : [
      "event: com.github.pull_request.state.changed.v1\ndata: {}\n\n",
      'data: {"type":"com.github.pull_request.head.changed.v1"}\n\n',
      "event: unrelated\ndata: {}\n\n",
      "event: github.stream.end\ndata: {}\n\n",
      "event: com.github.pull_request.head.changed.v1\ndata: {}\n\n",
    ].join("");
    return HttpClientResponse.fromWeb(request, new Response(body));
  }));
  const events = yield* Events.make.pipe(
    Effect.provideService(GitHubRest.GitHubRest, rest),
    Effect.provideService(HttpClient.HttpClient, client),
  );
  return { events, requests, connections };
});

it.effect("catches up on attach, accepts only PR hints and releases only its own subscription", () =>
  Effect.gen(function* () {
    for (const status of [201, 200]) {
      const { events, requests, connections } = yield* setup(status);
      assert.equal(yield* Stream.runCount(events(target)), 3);
      assert.deepEqual(connections, [url]);
      assert.deepEqual(requests.map(r => r.method), status === 201 ? ["POST", "DELETE"] : ["POST"]);
      assert.deepInclude(requests[0]!.body, { resource_url: "https://github.com/owner/repo/pull/7" });
    }
  }));

it.effect("never sends a credential to another origin and pauses a refused account", () =>
  Effect.gen(function* () {
    const unsafe = yield* setup(201, "https://example.com/events");
    assert.equal(yield* Stream.runCount(unsafe.events(target)), 0);
    assert.deepEqual(unsafe.connections, []);
    const refused = yield* setup(403);
    yield* Stream.runDrain(refused.events({ ...target, host: "github.example.com" }));
    yield* Stream.runDrain(refused.events(target));
    yield* Stream.runDrain(refused.events({ ...target, number: 8 }));
    assert.equal(refused.requests.length, 1);
    yield* TestClock.adjust("61 minutes");
    yield* Stream.runDrain(refused.events(target));
    assert.equal(refused.requests.length, 2);
  }));

it.effect("ends a silent connection so polling can resume", () =>
  Effect.gen(function* () {
    const { events, requests } = yield* setup(201, url, true);
    const fiber = yield* events(target).pipe(Stream.runCount, Effect.forkChild);
    yield* TestClock.adjust("46 seconds");
    assert.equal(yield* Fiber.join(fiber), 1);
    assert.equal(requests[1]?.path, "event-subscriptions/123");
  }));
