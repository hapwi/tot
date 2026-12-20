import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateProjector } from "../src/state-feed.ts";
import { Store } from "../src/store.ts";
import {
  DeploymentCatchup,
  recentDeploymentEvidence,
  type DeploymentNotice,
} from "../src/deployment-catchup.ts";
import { readDeploymentHistory, type GithubGet } from "../src/github-deployment-history.ts";
import { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import type { ChatCommand } from "../src/chat/contracts.ts";
import { deliverDeploymentNotice } from "../src/chat/deployment-notices.ts";
import { coordinatorFixture } from "./fixtures/coordinator.ts";

const remote = { owner: "acme", name: "site", fullName: "acme/site" };
const project = { id: "project-a", title: "Site", workspaceRoot: "/checkout" };
const owner = { id: "main", threadId: "chat", epoch: "epoch", environmentId: "local" };
const at = "2026-11-19T00:00:00Z";
const sha = "a".repeat(40);

test("host baseline, offline deploy, lost acknowledgement and restart produce one chat fact", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tot-deployment-restart-"));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let deployed = false,
    unavailable = false;
  const records = new Set<string>();
  let sends = 0;
  const get: GithubGet = async (path) => {
    if (unavailable) throw new Error("offline");
    if (path.includes("/statuses"))
      return { status: 200, body: [{ id: 10, state: "success", created_at: at }] };
    return {
      status: 200,
      body: deployed ? [{ id: 1, sha, environment: "production", created_at: at }] : [],
    };
  };
  const make = () =>
    new DeploymentCatchup(store, {
      projects: () => [project],
      owner: () => owner,
      repository: async () => remote,
      read: (repository, cursor) => readDeploymentHistory({ repository, cursor, get }),
      deliver: async (notice) => {
        sends++;
        records.add(notice.id);
        if (sends === 1) throw Error("lost response");
        return true;
      },
    });
  const clock = Date.parse(at);
  let host = make();
  await host.tick(clock);
  host.close();
  store.close();
  deployed = true;
  unavailable = true;
  store = new Store(dir);
  host = make();
  await host.tick(clock + 300000);
  assert.equal(records.size, 0);
  unavailable = false;
  host.online();
  await assert.rejects(host.tick(clock + 360000), /lost response/);
  assert.equal(recentDeploymentEvidence(store, remote.fullName)[0]?.commit, sha);
  host.close();
  store.close();
  store = new Store(dir);
  host = make();
  await host.tick(clock + 480000);
  host.online();
  await host.tick(clock + 600000);
  assert.equal(sends, 2);
  assert.equal(records.size, 1);
  assert.equal(store.statement("SELECT count(*) AS n FROM deployment_notices").get()?.n, 0);
});

test("successful deployment updates share one activity row and retry the same message", async (t) => {
  const { coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  t.mock.method(chat.threadWatchHost, "owner", () => owner);
  const records: Parameters<T3ChatCoordinator["recordFact"]>[0][] = [];
  t.mock.method(chat, "recordFact", async (fact: (typeof records)[number]) => {
    records.push(fact);
    if (records.length === 1) throw Error("lost acknowledgement");
    return { messageId: fact.messageId };
  });
  const notice: DeploymentNotice = {
    id: "deploy-2",
    projectId: project.id,
    project: project.title,
    repository: remote.fullName,
    owner,
    facts: [1, 2].map((id) => ({
      id: `acme/site#${id}/${id}`,
      repository: remote.fullName,
      deploymentId: id,
      statusId: id,
      commit: id === 1 ? "b".repeat(40) : sha,
      environment: "production",
      status: "success" as const,
      at,
      live: id === 2,
      logUrl: `https://ci.example/log/${id}`,
    })),
  };
  await assert.rejects(deliverDeploymentNotice(chat, notice), /lost acknowledgement/);
  assert.equal(await deliverDeploymentNotice(chat, notice), true);
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], records[1]);
  assert.equal(records[0]!.messageId, notice.id);
  const fact = records[0]!;
  const row = StateProjector.prototype.message({
    id: `tot-chat-message:local:${fact.messageId}`, role: "assistant", work_id: null,
    project_id: "__workspace__", text: fact.text, created_at: at,
  }, chat.store);
  assert.deepEqual(row.deployment, {
    projectId: project.id, project: "Site", environment: "production", commit: "aaaaaaaa", failed: false, count: 2,
  });
  assert.ok(row.text.includes(`https://github.com/acme/site/commit/${sha}`));
  assert.ok(row.text.includes("https://ci.example/log/2"));
});

test("a failed deploy waits for idle, uses a report-only notification and retries its exact accepted command", async (t) => {
  const { store, coordinator: chat } = coordinatorFixture(t, T3ChatCoordinator);
  store.set("coordinator-backend", "tot-t3");
  store.set("chat-current-session", owner.id);
  store.set("chat-session:main", {
    ...owner,
    projectId: "private",
    backend: "tot-t3",
    state: "running",
    selection: {
      providerId: "codex",
      providerTitle: "Codex",
      modelId: "test",
      modelTitle: "Test",
      runtimeMode: "full-access",
    },
    createdAt: at,
    updatedAt: at,
  });
  chat.synchronized = true;
  t.mock.method(chat, "refreshInstructions", async () => {});
  const commands: ChatCommand[] = [];
  t.mock.method(chat, "command", async (c: ChatCommand) => {
    commands.push(c);
    if (commands.length === 1) throw Error("lost acknowledgement");
    return { sequence: 2 };
  });
  const notice: DeploymentNotice = {
    id: "deploy-1",
    projectId: project.id,
    project: project.title,
    repository: remote.fullName,
    owner,
    facts: [
      {
        id: "a#1/2",
        repository: remote.fullName,
        deploymentId: 1,
        statusId: 2,
        commit: sha,
        environment: "production",
        status: "failure",
        at,
        live: false,
        description: "Build failed",
        logUrl: "https://ci.example/log",
      },
    ],
  };
  assert.equal(await deliverDeploymentNotice(chat, notice), false);
  chat.saveSession({ ...chat.requireSession(), state: "idle" });
  await assert.rejects(deliverDeploymentNotice(chat, notice), /lost acknowledgement/);
  assert.equal(await deliverDeploymentNotice(chat, notice), true);
  assert.deepEqual(commands[0], commands[1]);
  const command = commands[0] as Extract<ChatCommand, { type: "message.dispatch" }>;
  assert.equal(command.notification?.summary, "Production deployment failed");
  assert.equal(command.dispatchMode.type, "queue_after_active");
  assert.match(command.text, /Build failed/);
  assert.match(command.text, /ci.example/);
  assert.equal(store.get("report-only:deploy-1"), "deploy-1");
  const reply = {
    id: "tot-chat-message:local:reply", role: "assistant", work_id: notice.id,
    project_id: "__workspace__", text: "Build failed", created_at: at,
  };
  const progress = { ...reply, id: "tot-chat-message:local:progress", text: "Checking logs" };
  store.put("messages", progress);
  store.put("messages", reply);
  assert.equal(StateProjector.prototype.message(progress, store).deployment, undefined);
  const row = StateProjector.prototype.message(reply, store);
  assert.equal(row.deployment?.failed, true);
  assert.equal(row.text, "Build failed");
});
