// Adapted from T3 Code's AntigravityTurnOutcome. Copyright (c) T3 Tools Inc. MIT, see backend/LICENSE.
// @effect-diagnostics nodeBuiltinImport:off -- read only the native SQLite session log.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

const ERROR_STEP_TYPE = 17;
const MAX_ERROR_PAYLOAD_BYTES = 16_384;
const RESOURCE_EXHAUSTED =
  /\bRESOURCE_EXHAUSTED \(code 429\):|\bError 429, Message:|"status"\s*:\s*"RESOURCE_EXHAUSTED"/;
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const RESET_TIMESTAMP =
  /\bquotaResetTimeStamp"?\s*:\s*"?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))(?=[\s",}]|$)/;
const DURATION = String.raw`((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)`;
const RESET_DELAY = new RegExp(String.raw`\bquotaResetDelay"?\s*:\s*"?${DURATION}(?=[\s",}]|$)`);
const RESETS_IN = new RegExp(String.raw`\bResets in ${DURATION}(?![\w+-]|\.\d)`);
const UNIT_MS: Readonly<Record<string, number>> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

function resetAtFrom(text: string, now: DateTime.Utc): string | null {
  const timestamp = RESET_TIMESTAMP.exec(text)?.[1];
  if (timestamp !== undefined && Number.isFinite(Date.parse(timestamp))) return timestamp;
  const delay = RESET_DELAY.exec(text)?.[1] ?? RESETS_IN.exec(text)?.[1];
  if (delay === undefined) return null;
  let delayMs = 0;
  for (const [, amount, unit] of delay.matchAll(/(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g)) {
    delayMs += Number(amount) * UNIT_MS[unit!]!;
  }
  if (delayMs < 1) return null;
  const reset = DateTime.toEpochMillis(now) + delayMs;
  return Math.abs(reset) <= 8_640_000_000_000_000 ? DateTime.formatIso(DateTime.makeUnsafe(Math.trunc(reset))) : null;
}

async function conversationDirectory(profileDirectory: string) {
  const root = await NodeFSP.realpath(profileDirectory);
  const acp = NodePath.join(root, "antigravity-acp");
  if (!(await NodeFSP.lstat(acp)).isDirectory()) return undefined;
  const path = NodePath.join(acp, "conversations");
  const info = await NodeFSP.lstat(path);
  return info.isDirectory() && (await NodeFSP.realpath(path)) === path ? { path, info } : undefined;
}

function fileInfo(path: string) {
  return NodeFSP.lstat(path).catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw cause;
  });
}

function readSteps<A>(path: string, read: (db: DatabaseSync) => A): A | undefined {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 100");
    return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get()
      ? read(db)
      : undefined;
  } finally {
    db.close();
  }
}

async function promptBaseline(profileDirectory: string, sessionId: string) {
  const directory = await conversationDirectory(profileDirectory);
  if (directory === undefined) return undefined;
  const path = NodePath.join(directory.path, sessionId + ".db");
  const file = await fileInfo(path);
  if (file !== undefined && (!file.isFile() || file.nlink !== 1)) return undefined;
  const index =
    file === undefined
      ? -1
      : (readSteps(path, (db) => db.prepare("SELECT max(idx) AS idx FROM steps").get()?.idx) ?? -1);
  return typeof index === "number" ? { directory, path, file, index } : undefined;
}

function sameFile(left: { dev: number; ino: number }, right: { dev: number; ino: number }) {
  return left.dev === right.dev && left.ino === right.ino;
}

async function newTerminalError(
  profileDirectory: string,
  before: NonNullable<Awaited<ReturnType<typeof promptBaseline>>>,
) {
  const directory = await conversationDirectory(profileDirectory);
  if (directory?.path !== before.directory.path || !sameFile(before.directory.info, directory.info))
    return "";
  const file = await fileInfo(before.path);
  if (
    !file?.isFile() ||
    file.nlink !== 1 ||
    (before.file !== undefined && !sameFile(before.file, file))
  )
    return "";
  const step = readSteps(before.path, (db) =>
    db
      .prepare(
        "SELECT step_type, substr(step_payload, 1, ?) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1",
      )
      .get(MAX_ERROR_PAYLOAD_BYTES, before.index),
  );
  return step?.step_type === ERROR_STEP_TYPE && step.payload instanceof Uint8Array
    ? new TextDecoder().decode(step.payload)
    : "";
}

// Antigravity can return end_turn after a 429. Only the prompt's own terminal error
// step is evidence of failure. A model reply quoting a quota notice is not.
export const watchAntigravityPromptOutcome = Effect.fnUntraced(function* (
  profileDirectory: string | undefined,
  sessionId: string,
) {
  const baseline =
    profileDirectory !== undefined && /^[\w-]+$/.test(sessionId)
      ? yield* Effect.tryPromise(() => promptBaseline(profileDirectory, sessionId)).pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  return Effect.fnUntraced(function* (result: EffectAcpSchema.PromptResponse) {
    const now = yield* DateTime.now;
    const text =
      baseline !== undefined && profileDirectory !== undefined
        ? yield* Effect.tryPromise(() => newTerminalError(profileDirectory, baseline)).pipe(
            Effect.orElseSucceed(() => ""),
          )
        : "";
    const quotaExhausted = result.stopReason === "refusal" || QUOTA_EXHAUSTED.test(text);
    if (!quotaExhausted && !RESOURCE_EXHAUSTED.test(text)) return undefined;
    return makeProviderFailure({
      class: "usage_limit",
      message: "You have reached your Antigravity quota for this period.",
      code: quotaExhausted ? "QUOTA_EXHAUSTED" : "RESOURCE_EXHAUSTED",
      retryable: true,
      resetAt: resetAtFrom(text, now),
    });
  });
});
