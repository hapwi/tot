// Live, opt-in. Run with node from the repository root. Only synthetic messages leave this process.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Schema } from "effect";
import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { ServerConfig } from "../src/config.ts";
import { makeCodexTextGeneration } from "../src/textGeneration/CodexTextGeneration.ts";
import { totChatApplicationInstructions } from "../../../packages/provider-core/src/server/runtimeInstructions.ts";
import { GroupRooms } from "../../../../src/chat/group-rooms.ts";
import { Store } from "../../../../src/store.ts";
import { providerInstructions } from "../../../../src/provider/instructions.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { decideGroupSpeaker } from "./eval-group-decisions.ts";

// An explicitly supplied benchmark key tests Decisions only in this process.
// Never pass it to a CLI or use it for the ordinary routing benchmark.
const benchmarkKey = process.env.TOT_EVAL_DECISIONS_KEY;
delete process.env.TOT_EVAL_DECISIONS_KEY;
const cases = [
  ["@Nova review the headline", "nova"],
  ["Nova what do you think?", "nova"],
  ["Atlas check the build", "atlas"],
  ["Hey Nova how would you improve this?", "nova"],
  ["Everyone, please share your thoughts", "atlas,nova"],
  ["Both of you, review this", "atlas,nova"],
  ["Can the copywriter tighten the headline?", "nova"],
  ["Who can verify the compiler errors?", "atlas"],
  ["No reply needed.", ""],
  ["@Atlas, please don't respond.", ""],
  ["Atlas only, please check the build", "atlas"],
  ["stop", ""],
];
const dir = mkdtempSync(join(tmpdir(), "tot-eval-"));
const store = new Store(dir);
store.set("coordinator-backend", "tot-t3");
const policy = providerInstructions(store);
const file = join(dir, "instructions.txt");
writeFileSync(file, policy.text);
const env = { ...process.env };
process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1:1";
process.env.TOT_CHAT_INSTRUCTIONS_FILE = file;
const prompts = {};
for (const [role, id, cwd] of [
  ["main", "tot-chat:eval", join(dir, "workspace")],
  ["lead", "tot-project-bot:eval", dir],
  ["worker", "thread:delegated-task:eval", dir],
  ["persona", "tot-persona:eval", join(dir, "workspace")],
]) {
  const text = totChatApplicationInstructions(cwd, id);
  prompts[role] = Buffer.byteLength(text);
  if (process.env.EVAL_PROMPTS) writeFileSync(join(process.env.EVAL_PROMPTS, role + ".txt"), text);
}
console.log(JSON.stringify({ prompts, policy: Buffer.byteLength(policy.text) }));
const layer = ServerConfig.layerTest(dir, { prefix: "tot-router-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const slug = "gpt-6-luna";
async function classify(context) {
  if (benchmarkKey) return decideGroupSpeaker(context, benchmarkKey);
  return Effect.runPromise(
    Effect.gen(function* () {
      const codex = yield* makeCodexTextGeneration(
        Schema.decodeSync(CodexSettings)({}),
        env,
        Effect.succeed([{ slug, name: slug, isCustom: false, capabilities: null }]),
      );
      return yield* codex.groupIntent({
        cwd: dir,
        context,
        modelSelection: createModelSelection(ProviderInstanceId.make("codex"), slug),
      });
    }).pipe(Effect.scoped, Effect.provide(layer), Effect.timeout(8000)),
  );
}
try {
  for (let round = 0; round < Number(process.argv[2] ?? 1); round++)
    for (const [message, expected] of cases) {
      let calls = 0,
        error,
        raw;
      const rooms = new GroupRooms({
        store,
        totName: () => "Tot",
        members: () => [
          { id: "nova", name: "Nova", description: "Copywriter" },
          { id: "atlas", name: "Atlas", description: "Build engineer" },
        ],
        async classify(_, context) {
          calls++;
          try {
            return (raw = await classify(context));
          } catch (e) {
            error = String(e).slice(0, 160);
            return null;
          }
        },
        async send(id) {
          return { delivered: true, threadId: id, messageId: randomUUID() };
        },
        async replyTo() {
          return { state: "working" };
        },
        async submitToTot() {
          return true;
        },
        changed() {},
      });
      const room = rooms.create("Launch", ["nova", "atlas"]);
      const start = performance.now();
      const post = rooms.post(room.id, message, randomUUID());
      while (store.get("group-room-routes", []).some((r) => r.roomId === room.id))
        await new Promise((r) => setTimeout(r, 2));
      const ms = performance.now() - start;
      const actual = (rooms.messages(room.id).find((m) => m.id === post.id)?.addressed ?? [])
        .sort()
        .join(",");
      console.log(
        JSON.stringify({
          round,
          message,
          expected,
          actual,
          correct: actual === expected,
          calls,
          ms,
          raw,
          error,
        }),
      );
      rooms.close();
    }
} finally {
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
