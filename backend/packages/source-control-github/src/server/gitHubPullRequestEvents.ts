// Adapted from T3 Code's gitHubPullRequestEvents (e64c9c4be9).
// Copyright (c) 2026 T3 Tools Inc. MIT license in backend/LICENSE.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import { HttpClient, HttpClientRequest } from "effect/http";

import { PinnedGitHubCredential } from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const events = [
  "com.github.pull_request.review.submitted.v1",
  "com.github.pull_request.head.changed.v1",
  "com.github.pull_request.state.changed.v1",
  "com.github.pull_request.merge_conflict.v1",
  "com.github.pull_request.check_suite.status.changed.v1",
];

const cloudEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ type: Schema.String })));
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({
  id: Schema.Union([Schema.String, Schema.Number]),
  events_url: Schema.String,
})));

/** A notification is only a hint. Never take a PR identity or state from the payload. */
export const make = Effect.gen(function* () {
  const rest = yield* GitHubRest.GitHubRest;
  const client = yield* HttpClient.HttpClient;
  const pauses = new Map<string, number>();

  return (input: { host: string; repository: string; number: number }): Stream.Stream<void> => {
    const { host, repository, number } = input;
    if (host !== "github.com" || !/^[\w.-]+\/[\w.-]+$/u.test(repository) ||
        repository.split("/").some(part => part === "." || part === "..") ||
        !Number.isSafeInteger(number) || number < 1) return Stream.empty;
    const resource = `https://github.com/${repository}/pull/${number}`;
    return Stream.unwrap(Effect.gen(function* () {
      const credential = yield* rest.credential(host);
      const account = credential.fingerprint;
      const key = account + "\n" + resource;
      const now = yield* Clock.currentTimeMillis;
      for (const [id, until] of pauses) if (until <= now) pauses.delete(id);
      if (pauses.has(account) || pauses.has(key)) return Stream.empty;

      // Pin creation and cleanup to the same login, even if the user switches accounts.
      const pin = { host, token: credential.token, credentialFingerprint: account };
      const subscription = yield* Effect.acquireRelease(
        rest.rest({
          host, method: "POST", operation: "subscribePullRequestEvents", path: "event-subscriptions",
          body: { resource_url: resource, event_types: events }, allowReserve: false, timeout: "10 seconds",
        }).pipe(
          Effect.provideService(PinnedGitHubCredential, pin),
          Effect.tapError(error => Effect.sync(() => {
            if (error._tag === "GitHubApiResponseError" && error.status === 403)
              pauses.set(account, now + 60 * 60_000);
            else if (error._tag === "GitHubApiResponseError" && error.status === 422)
              pauses.set(account, now + 10 * 60_000);
            else if (error._tag === "GitHubApiNotFoundError") pauses.set(key, now + 60 * 60_000);
            else if (error._tag === "GitHubApiRateLimitError") pauses.set(account, error.retryAt ?? now + 60_000);
            else pauses.set(key, now + 60_000);
          })),
          Effect.map(response => decode(response.body).pipe(
            Option.filter(value => /^[a-zA-Z0-9_-]+$/u.test(String(value.id))),
            Option.map(value => ({ ...value, owned: response.status === 201 })),
          )),
        ),
        held => Option.isSome(held) && held.value.owned
          ? rest.rest({
              host, method: "DELETE", operation: "unsubscribePullRequestEvents",
              path: `event-subscriptions/${encodeURIComponent(String(held.value.id))}`, timeout: "3 seconds",
            }).pipe(Effect.provideService(PinnedGitHubCredential, pin), Effect.ignore)
          : Effect.void,
      );
      if (Option.isNone(subscription)) return Stream.empty;
      const url = URL.parse(subscription.value.events_url);
      if (url?.origin !== "https://api.github.com" || url.username || url.password) return Stream.empty;

      const response = yield* client.execute(HttpClientRequest.get(url.href).pipe(
        HttpClientRequest.setHeaders({
          accept: "text/event-stream", "x-github-api-version": "2022-11-28",
          "user-agent": "tot", authorization: `Bearer ${Redacted.value(credential.token)}`,
        }),
      )).pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true), Effect.timeout("15 seconds"));
      if (response.status !== 200) {
        pauses.set(key, now + 10 * 60_000);
        return Stream.empty;
      }
      // Do not keep an old login's stream alive after an account change or sign-out.
      const accountChanged = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep("1 minute");
          if ((yield* rest.credential(host)).fingerprint !== account) return;
        }
      });
      // GitHub does not replay missed events. Catch up once on every attachment.
      return response.stream.pipe(
        Stream.timeoutOrElse({ duration: "45 seconds", orElse: () => Stream.empty }),
        Stream.decodeText,
        Stream.pipeThroughChannel(Sse.decode()),
        Stream.takeWhile(frame => frame.event !== "github.stream.end"),
        Stream.filter(frame => events.includes(frame.event) ||
          (frame.event === "message" && Option.exists(cloudEvent(frame.data), event => events.includes(event.type)))),
        Stream.interruptWhen(accountChanged),
        Stream.map(() => undefined),
        Stream.prepend([undefined]),
      );
    })).pipe(Stream.catch(() => Stream.empty));
  };
});
