// @effect-diagnostics nodeBuiltinImport:off -- The SDK must load from disk beside its Webpack chunks.
import * as NodeModule from "node:module";

// Cursor's Webpack chunks and local helpers must stay beside the SDK entry.
// createRequire also loads that disk-backed package from a Node SEA executable.
// Loaded lazily on first Cursor call so server cold boot never pays ~150 ms
// evaluating @cursor/sdk when Cursor isn't actively invoked.
const requireCursorSdk = NodeModule.createRequire(import.meta.url);
let cachedSdk: typeof import("@cursor/sdk") | undefined;
let cachedSqlite: typeof import("@cursor/sdk/sqlite") | undefined;

export function loadCursorSdk(): typeof import("@cursor/sdk") {
  return (cachedSdk ??= requireCursorSdk("@cursor/sdk") as typeof import("@cursor/sdk"));
}

export function loadCursorSdkSqlite(): typeof import("@cursor/sdk/sqlite") {
  return (cachedSqlite ??= requireCursorSdk(
    "@cursor/sdk/sqlite",
  ) as typeof import("@cursor/sdk/sqlite"));
}

export function getLoadedCursorSdk(): typeof import("@cursor/sdk") | undefined {
  return cachedSdk;
}
