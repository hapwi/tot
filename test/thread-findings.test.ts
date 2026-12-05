import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { totChatApplicationInstructions } from "../backend/packages/provider-core/src/server/runtimeInstructions.ts";
import { threadFindings } from "../src/chat/thread-findings.ts";
import { T3ChatClient } from "../src/chat/t3-client.ts";
import { providerInstructions } from "../src/provider/instructions.ts";
import { Store } from "../src/store.ts";
import type { ChatProjection } from "../src/chat/contracts.ts";

const when = "2026-12-04T17:00:00Z";
const fix =
  "#1515 fixed outgoing bubble shifts. It was merged, but the checked desktop did not have it installed.";
const ordering =
  "The order of the earlier reply and later message is a separate, unverified issue.";

for (const threadId of ["tot-chat:main", "tot-project-bot:tot"]) {
  const row = (id: string, text: string) => ({
    id,
    text,
    threadId,
    runId: "run:" + id,
    role: "assistant" as const,
    streaming: false,
    createdAt: when,
  });
  const projection = (messages: ReturnType<typeof row>[]) =>
    ({ thread: { id: threadId }, messages, runs: [] }) as unknown as ChatProjection;

  test(`${threadId} recovers the exact recorded finding outside recent context`, async () => {
    const checked: string[] = [];
    const result = await threadFindings(
      projection([row("ordering", ordering), row("different-pr", "#15150 is an ordering fix.")]),
      threadId,
      { query: "#1515 ordering" },
      async function* (id) {
        checked.push(id);
        yield [
          { ...row("other-thread", fix), threadId: "tot-project-bot:other" },
          { ...row("streaming", fix), streaming: true },
          row("act-as-progress:worker", "I will check #1515."),
          row("confirmed", fix),
        ];
      },
    );
    assert.deepEqual(checked, [threadId]);
    assert.deepEqual(result.structuredContent?.matches, [
      {
        messageId: "confirmed",
        runId: "run:confirmed",
        observedAt: when,
        excerpt: fix,
      },
    ]);
  });

  test(`${threadId} does not read older pages when the current view answers a follow-up`, async () => {
    const result = await threadFindings(
      projection([
        { ...row("repeat", fix), createdAt: "2026-12-04T18:30:00Z" },
        row("old", "#1515 is still open."),
        { ...row("checked", fix), createdAt: "2026-12-04T18:00:00Z" },
      ]),
      threadId,
      { query: "#1515" },
      async function* () {
        assert.fail("The recent findings already answer the history lookup.");
      },
    );
    assert.deepEqual(result.structuredContent?.matches, [
      {
        messageId: "repeat",
        runId: "run:repeat",
        observedAt: "2026-12-04T18:30:00Z",
        excerpt: fix,
      },
      { messageId: "old", runId: "run:old", observedAt: when, excerpt: "#1515 is still open." },
    ]);
    assert.match(String(result.structuredContent?.note), /not live verification/);
  });
}

test("a compacted project conversation looks through older pages, without crossing thread boundaries", async (t) => {
  const threadId = "tot-project-bot:tot";
  const requests: string[] = [];
  const item = (text: string, owner = threadId, status = "completed") => ({
    sourceThreadId: owner,
    item: {
      threadId: owner,
      type: "assistant_message",
      messageId: "outcome",
      runId: "release-check",
      text,
      streaming: false,
      status,
      completedAt: when,
    },
  });
  const path = `/api/orchestration/threads/${encodeURIComponent(threadId)}`;
  const server = createServer((req, res) => {
    requests.push(req.url ?? "");
    if (
      req.headers.authorization !== "Bearer fixture" ||
      req.headers["x-t3-orchestration-protocol"] !== "2"
    )
      return res.writeHead(403).end();
    const result =
      req.url === path + "/bounded?compactTurnItems=1"
        ? { projection: { thread: { id: threadId }, messages: [] }, historyCursor: "older" }
        : req.url === path + "/history?cursor=older&view=conversation"
          ? {
              items: [item(fix, "tot-project-bot:other"), item(fix, threadId, "running")],
              nextCursor: "oldest",
            }
          : req.url === path + "/history?cursor=oldest&view=conversation"
            ? { items: [item(fix)], nextCursor: "past-the-match" }
            : null;
    res
      .writeHead(result ? 200 : 404, { "Content-Type": "application/json" })
      .end(JSON.stringify(result));
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const endpoint = `http://127.0.0.1:${address.port}`;
  const state = {
    "chat-t3-runtime": { endpoint, environmentId: "fixture" },
    "chat-t3-auth": {
      endpoint,
      environmentId: "fixture",
      accessToken: "fixture",
      expiresAt: Date.now() + 60_000,
      scopes: [
        "orchestration:read",
        "orchestration:operate",
        "settings:write",
        "providers:manage",
        "filesystem:read",
        "filesystem:write",
        "preview:operate",
        "terminal:read",
        "terminal:operate",
      ],
    },
  };
  const client = new T3ChatClient({
    get: (key: keyof typeof state) => state[key],
  } as unknown as Store);
  const result = await threadFindings(
    { thread: { id: threadId }, messages: [], runs: [] } as unknown as ChatProjection,
    threadId,
    { query: "https://example.test/repo/pull/1515" },
    (id) => client.olderFindingMessages(id, () => {}),
  );
  assert.deepEqual(result.structuredContent?.matches, [
    { messageId: "outcome", runId: "release-check", observedAt: when, excerpt: fix },
  ]);
  assert.deepEqual(
    requests.map((request) => request.slice(path.length)),
    [
      "/bounded?compactTurnItems=1",
      "/history?cursor=older&view=conversation",
      "/history?cursor=oldest&view=conversation",
    ],
  );
});

test("Main Tot and project bot provider context guide direct status answers without conflating delivery states", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tot-status-followups-"));
  const store = new Store(directory);
  const saved = { ...process.env };
  t.after(() => {
    for (const key of ["TOT_CHAT_GATEWAY_URL", "TOT_CHAT_INSTRUCTIONS_FILE"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.set("coordinator-backend", "tot-t3");
  const instructions = join(directory, "instructions.txt");
  writeFileSync(instructions, providerInstructions(store).text);
  process.env.TOT_CHAT_GATEWAY_URL = "http://127.0.0.1";
  process.env.TOT_CHAT_INSTRUCTIONS_FILE = instructions;
  for (const policy of [
    totChatApplicationInstructions(join(directory, "workspace"), "tot-chat:main"),
    totChatApplicationInstructions("/checkout", "tot-project-bot:tot"),
  ]) {
    assert.match(policy, /already answers.*without tools/);
    assert.match(policy, /compaction.*tot_thread_findings/);
    assert.match(policy, /merged.*published release.*installed or running/);
    assert.match(policy, /Check only facts that are missing, stale, conflicting/);
    assert.match(policy, /Do not promise.*release/);
    assert.match(policy, /no progress preamble or repeated update/);
    assert.match(policy, /separate issues separate/);
  }
});
