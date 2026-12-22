// Adapted from T3 Code's gitHubPullRequestEvents (e64c9c4be9).
// Copyright (c) 2026 T3 Tools Inc. MIT license in backend/LICENSE.
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import { HttpClient, HttpClientRequest } from "effect/http";

import { GitHubApiResponseError, PinnedGitHubCredential } from "./GitHubRequestPolicy.ts";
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
  const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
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
      // The preview can accept gh requests while refusing direct HTTP with the same login.
      // Use gh api so we can distinguish new subscriptions (201) from shared ones (200).
      const cli = credential.source === "gh" ? Option.getOrUndefined(spawner) : undefined;
      const options = {
        extendEnv: true,
        env: { GH_HOST: host, GH_TOKEN: Redacted.value(credential.token), GH_DEBUG: "", GH_PROMPT_DISABLED: "1" },
      };
      const command = (...args: string[]) => ChildProcess.make("gh", ["api", "--hostname", host, ...args], options);
      const create = Effect.gen(function* () {
        if (cli) {
          return yield* cli.string(command("--include", "-X", "POST", "event-subscriptions",
            "-f", `resource_url=${resource}`, ...events.flatMap(type => ["-f", `event_types[]=${type}`]),
          )).pipe(
            Effect.timeout("10 seconds"),
            Effect.flatMap(output => {
              const status = Number(/^HTTP\/[^ ]+ (\d+)/u.exec(output)?.[1]);
              return status === 201 || status === 200
                ? Effect.succeed({ status, body: output.split(/\r?\n\r?\n/u).slice(1).join("\n") })
                : Effect.fail(new GitHubApiResponseError({ host, operation: "subscribePullRequestEvents", status }));
            }),
          );
        }
        return yield* rest.rest({
          host, method: "POST", operation: "subscribePullRequestEvents", path: "event-subscriptions",
          body: { resource_url: resource, event_types: events }, allowReserve: false, timeout: "10 seconds",
        }).pipe(Effect.provideService(PinnedGitHubCredential, pin));
      });
      const subscription = yield* Effect.acquireRelease(
        create.pipe(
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
        held => {
          if (Option.isNone(held) || !held.value.owned) return Effect.void;
          const path = `event-subscriptions/${held.value.id}`;
          if (cli) return cli.string(command("-X", "DELETE", path)).pipe(Effect.timeout("3 seconds"), Effect.ignore);
          return rest.rest({
            host, method: "DELETE", operation: "unsubscribePullRequestEvents", path, timeout: "3 seconds",
          }).pipe(Effect.provideService(PinnedGitHubCredential, pin), Effect.ignore);
        },
      );
      if (Option.isNone(subscription)) return Stream.empty;
      const url = URL.parse(subscription.value.events_url);
      if (url?.origin !== "https://api.github.com" || url.username || url.password) return Stream.empty;

      // Do not keep an old login's stream alive after an account change or sign-out.
      const accountChanged = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep("1 minute");
          if ((yield* rest.credential(host)).fingerprint !== account) return;
        }
      });
      if (cli) {
        const listen = ChildProcess.make("gh", [
          "event", "listen", "--subscription", String(subscription.value.id), "--follow",
        ], options);
        let attached = false;
        return cli.streamLines(listen, { includeStderr: true }).pipe(
          Stream.filter(line => line.startsWith("Listening for events") ||
            Option.exists(cloudEvent(line), event => events.includes(event.type))),
          Stream.tap(() => Effect.sync(() => { attached = true; })),
          Stream.ensuring(Effect.sync(() => {
            // Older gh versions may support the API but lack the event command.
            if (!attached) pauses.set(account, now + 10 * 60_000);
          })),
          Stream.interruptWhen(accountChanged),
          Stream.map(() => undefined),
        );
      }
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
