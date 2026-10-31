import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  autoUpdatesChannel: Schema.optional(Schema.Literals(["stable", "latest"])),
})));

/** Native Claude releases can lag npm. Compare against the installer's own channel. */
export const claudeNativeLatestVersion = Effect.fn("claudeNativeLatestVersion")(function* (configDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settingsPath = path.join(configDir, "settings.json");
  const settings = (yield* fs.exists(settingsPath))
    ? yield* fs.readFileString(settingsPath).pipe(Effect.flatMap(decodeSettings)) : {};
  const channel = settings.autoUpdatesChannel ?? "latest";
  const http = yield* HttpClient.HttpClient;
  const response = yield* http.execute(HttpClientRequest.get(`https://downloads.claude.ai/claude-code-releases/${channel}`));
  if (response.status !== 200) return null;
  const version = (yield* response.text).trim();
  return /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version) ? version : null;
}, Effect.timeout("4 seconds"), Effect.orElseSucceed(() => null));
