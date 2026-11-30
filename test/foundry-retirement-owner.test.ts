import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { managedWorkspaceRoot } from "../backend/packages/shared/src/totManagedWorkspace.ts";
import { teamSummary } from "../foundry/workspace.ts";
import { bindActingFor } from "../src/acting-for.ts";
import { appConnectionGateway } from "../src/chat/app-connection-gateway.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { Store } from "../src/store.ts";

test("owner closeout rechecks live native checkout bindings before retirement", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "foundry-owner-"));
  const secret = randomBytes(32).toString("hex");
  const secretFile = join(dir, "secret");
  writeFileSync(secretFile, secret);
  const project = { id: "repo", workspaceRoot: join(dir, "source") };
  const checkout = join(managedWorkspaceRoot(secretFile, project.id), "a".repeat(64));
  mkdirSync(project.workspaceRoot);
  mkdirSync(checkout, { recursive: true });
  const store = new Store(join(dir, "store"));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const owner = {
    id: "owner", projectId: project.id, worktreePath: checkout,
    lineage: { parentThreadId: "tot-project-bot:repo", relationshipToParent: "subagent" },
    activeProviderThreadId: "provider-thread", activeRunId: "run",
    runtimeMode: "full-access", interactionMode: "default",
    modelSelection: { instanceId: "codex", model: "fixture" },
    archivedAt: null, settledAt: null, settledOverride: null as string | null,
  };
  const source = {
    id: owner.activeProviderThreadId, providerInstanceId: "codex", providerSessionId: "session",
    driver: "codex",
  };
  const claims = {
    kind: "project-apps", environmentId: "env", threadId: owner.id,
    providerInstanceId: source.providerInstanceId, runtimeProviderSessionId: source.providerSessionId,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  const req = { method: "POST", headers: { authorization: `Bearer ${payload}.${signature}` } } as IncomingMessage;
  bindActingFor(store, { route: "worker", originId: "request", dispatch: "dispatch",
    environmentId: claims.environmentId, threadId: owner.id, projectId: project.id });
  let shellSnapshot = async () => ({ threads: [owner] });
  const chat = {
    store,
    rpc: {
      runtime: () => ({ environmentId: claims.environmentId, secretFile }),
      descriptor: async () => ({ capabilities: { totSharedProjectWork: true } }),
      projectSnapshot: async () => [project],
      shellSnapshot: () => shellSnapshot(),
      request: async () => ({ thread: owner, providerThreads: [source],
        runs: [{ id: owner.activeRunId, providerThreadId: source.id, status: "running" }] }),
    },
    nativeMcp: { client: () => ({ rpc: async () => ({}) }) },
  } as unknown as T3ChatCoordinator;
  async function callResult(args: Record<string, unknown>) {
    let output = "";
    const res = {
      writeHead() {},
      end(value: string) { output = value; },
    } as unknown as ServerResponse;
    await appConnectionGateway(chat, {} as never, req, res, {
      method: "tools/call", id: 1, params: { name: "tot_shared_work", arguments: args },
    }, {} as never);
    const { result } = JSON.parse(output);
    if (result.isError) throw new Error(result.content[0].text);
    return result;
  }
  async function call(args: Record<string, unknown>) {
    return (await callResult(args)).structuredContent;
  }

  const opened = await call({ action: "open", paths: [] });
  await t.test("signed Shared Work opts into compact JSON and preserves legacy status", async () => {
    const status = { action: "status", sinceRevision: opened.revision };
    const legacy = await callResult({ ...status, format: "legacy" });
    assert.equal(legacy.structuredContent.revision, opened.revision);
    assert.deepEqual(legacy.structuredContent.assignments, []);
    assert.deepEqual(legacy.content, [
      { type: "text", text: JSON.stringify(legacy.structuredContent) },
    ]);
    assert.deepEqual(await callResult(status), legacy);

    const compact = await callResult({ ...status, format: "compact" });
    assert.deepEqual(Object.keys(compact), ["content"]);
    assert.equal(compact.content.length, 1);
    assert.equal(compact.content[0].type, "text");
    assert.deepEqual(JSON.parse(compact.content[0].text), {
      revision: opened.revision, snapshot: opened.head, unchanged: true,
    });
  });
  const { closeout } = await call({ action: "close", revision: opened.revision, evidence: "Done." });
  assert.equal(closeout.retire, true);
  const board = () => teamSummary(store, claims.environmentId, checkout);
  const closed = board();
  const assertPreserved = () => {
    assert.deepEqual(board(), closed);
    assert.ok(existsSync(checkout));
  };

  const other = { ...owner, id: "other" };
  shellSnapshot = async () => ({ threads: [owner, other] });
  const shared = await call(closeout);
  assert.equal(shared.retirement, "retained");
  assert.match(shared.reason, /unsettled native thread/);
  assertPreserved();

  shellSnapshot = async () => { throw new Error("disconnected"); };
  const unavailable = await call(closeout);
  assert.equal(unavailable.retirement, "retained");
  assert.match(unavailable.reason, /unavailable/);
  assertPreserved();

  shellSnapshot = async () => ({ threads: [{ ...owner, activeRunId: "replacement" }] });
  const replaced = await call(closeout);
  assert.equal(replaced.retirement, "retained");
  assert.match(replaced.reason, /active run changed/);
  assertPreserved();

  shellSnapshot = async () => {
    store.set("stopped-run:run", true);
    return { threads: [owner] };
  };
  await assert.rejects(call(closeout), /stopped/);
  assertPreserved();
  store.delete("stopped-run:run");

  shellSnapshot = async () => ({ threads: [
    owner, { ...other, worktreePath: checkout + "-other" },
    { ...other, id: "settled", settledOverride: "settled" },
  ] });
  assert.deepEqual(await call(closeout), { retirement: "removed" });
  assert.equal(board(), null);
  assert.equal(existsSync(checkout), false);
});
