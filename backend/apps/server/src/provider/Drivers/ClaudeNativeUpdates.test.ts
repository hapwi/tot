import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import { claudeNativeLatestVersion } from "./ClaudeNativeUpdates.ts";

it.effect.each(["latest", "stable", "unavailable", "invalid", "invalid-settings"] as const)(
  "native Claude installer version (%s)", scenario => Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    if (scenario === "stable" || scenario === "invalid-settings")
      yield* fs.writeFileString(`${dir}/settings.json`, JSON.stringify({ autoUpdatesChannel: scenario === "stable" ? "stable" : "invalid" }));
    const urls: string[] = [];
    const http = HttpClient.make(request => Effect.sync(() => {
      urls.push(request.url);
      return HttpClientResponse.fromWeb(request, new Response(scenario === "invalid" ? "<html>error</html>" : "2.1.314\n", {
        status: scenario === "unavailable" ? 503 : 200,
      }));
    }));
    const version = yield* claudeNativeLatestVersion(dir).pipe(Effect.provideService(HttpClient.HttpClient, http));
    assert.strictEqual(version, ["latest", "stable"].includes(scenario) ? "2.1.314" : null);
    assert.deepStrictEqual(urls, scenario === "invalid-settings" ? [] : [
      `https://downloads.claude.ai/claude-code-releases/${scenario === "stable" ? "stable" : "latest"}`,
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
