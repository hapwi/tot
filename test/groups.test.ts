import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActAs } from "../src/act-as.ts";
import type { T3ChatCoordinator } from "../src/chat/coordinator.ts";
import { groupRuntime } from "../src/chat/group-runtime.ts";
import {
  Groups,
  type GroupActor,
  type GroupParticipant,
  type GroupRunner,
} from "../src/chat/groups.ts";
import type { PersonaThreads } from "../src/chat/persona-threads.ts";
import { Store } from "../src/store.ts";

const host = { id: "person:host", name: "Alex", kind: "person" } as const;
const lee = { id: "person:lee", name: "Lee", kind: "person" } as const;
const stranger = { id: "person:stranger", name: "Sam", kind: "person" } as const;
const tot = { id: "tot:main", name: "Tot", kind: "tot" } as const;
const studio = {
  id: "studio",
  name: "Studio",
  kind: "project",
  projectId: "studio-project",
  scope: "Studio",
} as const;
const field = {
  id: "field",
  name: "Field",
  kind: "project",
  projectId: "field-project",
  scope: "Field",
} as const;
const editor = { id: "editor", name: "Editor", kind: "persona" } as const;
const planner = { id: "planner", name: "Planner", kind: "persona" } as const;
const actor = (person: GroupParticipant, manage = false): GroupActor => ({ person, manage });
const owner = actor(host, true);

function fixture(t: test.TestContext, runner: GroupRunner) {
  const dir = mkdtempSync(join(tmpdir(), "tot-group-fixture-"));
  let store = new Store(dir);
  const directory: GroupParticipant[] = [host, lee, stranger, tot, studio, field, editor, planner];
  const open = () => new Groups(store, () => directory, runner);
  const due = () => store.db.exec("UPDATE group_deliveries SET nextAt = 0");
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    directory,
    due,
    get store() {
      return store;
    },
    groups: open(),
    reconnect: () => {
      store.close();
      store = new Store(dir);
      return open();
    },
  };
}

const create = (
  groups: Groups,
  title: string,
  people: GroupParticipant[],
  requestId = "create-fixture-room",
) =>
  groups.command(owner, {
    action: "create",
    requestId,
    title,
    participantIds: people.map((p) => p.id),
  }).groupId;
const post = (groups: Groups, groupId: string, text: string, requestId: string, from = owner) =>
  groups.command(from, { action: "post", groupId, text, requestId });
const list = (groups: Groups, groupId: string) =>
  groups.snapshot(owner, groupId).messages.map(({ authorId, text }) => [authorId, text]);

test("two-project and persona-only rooms publish only addressed replies with one bounded peer hop", async (t) => {
  const called: string[] = [];
  const runner: GroupRunner = {
    prepare: (member) => ({ binding: { memberId: member.id } }),
    async run(turn, member, raw) {
      const context = JSON.parse(raw);
      assert.deepEqual(turn.binding, { memberId: member.id });
      assert.equal(context.addressedTo, member.handle);
      called.push(`${context.group}/${member.name}`);
      return {
        state: "completed",
        text:
          member.id === studio.id
            ? "I can review the brief. @field what’s missing?"
            : member.id === field.id
              ? "Use the same glossary. @tot this second hop will not run."
              : "Tighten the introduction.",
      };
    },
  };
  const { groups } = fixture(t, runner);
  const projectRoom = create(groups, "Shared rollout", [studio, field, tot]);
  assert.equal(create(groups, "Shared rollout", [field, tot, studio]), projectRoom);
  assert.throws(() => create(groups, "Different", [studio]), { status: 409 });
  assert.throws(() => groups.snapshot(actor(stranger), projectRoom), { status: 404 });
  const personRoom = create(groups, "Writing desk", [editor, planner], "create-persona-room");
  post(
    groups,
    projectRoom,
    "Plain update. Email hi@field.example for public docs.",
    "plain-group-post",
  );
  assert.deepEqual(groups.snapshot(owner, projectRoom).deliveries, []);
  post(groups, projectRoom, "@studio review this brief. @not-a-member", "mention-studio-post");
  post(groups, projectRoom, "@studio review this brief. @not-a-member", "mention-studio-post");
  assert.throws(() => post(groups, projectRoom, "changed text", "mention-studio-post"), {
    status: 409,
  });
  post(groups, personRoom, "@editor shape the intro.", "mention-editor-post");

  await groups.pump();
  await groups.pump();
  assert.ok(called.includes("Shared rollout/Studio"));
  assert.ok(called.includes("Shared rollout/Field"));
  assert.ok(called.includes("Writing desk/Editor"));
  assert.equal(called.length, 3);
  assert.deepEqual(
    list(groups, projectRoom).map(([author]) => author),
    [host.id, host.id, studio.id, field.id],
  );
  assert.deepEqual(list(groups, personRoom), [
    [host.id, "@editor shape the intro."],
    [editor.id, "Tighten the introduction."],
  ]);
  assert.equal(
    groups.snapshot(owner, projectRoom).messages.at(-1)?.mentions[0],
    tot.id,
    "a bounded second-hop mention stays visible but does not wake Main Tot",
  );
});

test("adding a person grants room history, adding a bot does not replay or backfill old prompts", async (t) => {
  const prompts: string[] = [];
  const { groups, directory } = fixture(t, {
    prepare: () => ({ binding: "fixture" }),
    async run(_turn, _member, prompt) {
      prompts.push(prompt);
      return { state: "completed", text: "Ready." };
    },
  });
  const group = create(groups, "Review", [studio]);
  post(groups, group, "Before joining, @editor was not a member.", "pre-membership-post");
  const add = { action: "add", groupId: group, participantIds: [editor.id, lee.id] };
  groups.command(owner, add);
  groups.command(owner, add);
  await groups.pump();
  assert.equal(prompts.length, 0);
  assert.deepEqual(
    groups.snapshot(actor(lee), group).messages.map((m) => m.text),
    ["Before joining, @editor was not a member."],
  );
  assert.throws(() => groups.command(actor(lee, true), { ...add, participantIds: [stranger.id] }), {
    status: 403,
  });
  post(groups, group, "@editor help with this.", "post-membership-message", actor(lee));
  await groups.pump();
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0]?.includes("Before joining"), false);
  assert.deepEqual(
    groups.snapshot(owner, group).members.map(({ id }) => id),
    [host.id, studio.id, editor.id, lee.id],
  );
  post(groups, group, "@studio can you check?", "post-for-removed-project");
  directory.splice(directory.indexOf(studio), 1);
  await groups.pump();
  assert.equal(groups.snapshot(owner, group).deliveries.at(-1)?.state, "blocked");
});

test("restart retains one native request receipt, room timeline and safe transport on result recovery", async (t) => {
  const commands = new Map<string, Record<string, unknown>>();
  let dropAck = true;
  let archived = false;
  let projectionReady = false;
  let selected: { instanceId: string; model: string; options: never[] } = {
    instanceId: "fixture-codex",
    model: "fixture-model",
    options: [],
  };
  let f: ReturnType<typeof fixture>;
  const session = {
    id: "original",
    epoch: "fixture-epoch",
    environmentId: "sandbox",
    projectId: "tot-neutral-project",
    selection: {},
  };
  const runtime = groupRuntime(
    {
      active: () => true,
      session: () => session,
      modelSelection: () => selected,
      get store() {
        return f.store;
      },
      async command(command: Record<string, unknown>) {
        const key = String(command.commandId);
        if (commands.has(key))
          assert.deepEqual(commands.get(key), command, "retry changed the exact native command");
        commands.set(key, command);
        if (command.type === "message.dispatch" && dropAck) {
          dropAck = false;
          throw new Error("Fixture disconnected after accepting command");
        }
        if (command.type === "thread.archive") {
          archived = true;
          throw new Error("Fixture disconnected after archiving the completed turn");
        }
      },
      rpc: {
        runtime: () => ({
          environmentId: session.environmentId,
          instructionsFile: join(f.store.directory, "instructions.txt"),
        }),
        config: async () => ({ providers: [{ instanceId: "fixture-codex", driver: "codex" }] }),
        request: async (_method: string, { threadId }: { threadId: string }) => ({
          thread: {
            id: threadId,
            projectId: session.projectId,
            worktreePath: join(f.store.directory, "group-workspace"),
            archivedAt: archived ? "2026-12-05T00:00:00Z" : null,
          },
          runs: [
            {
              id: "our-run",
              status: projectionReady ? "completed" : "running",
              userMessageId: [...commands.values()].find(
                (command) => command.type === "message.dispatch",
              )?.messageId,
            },
            { id: "unrelated-run", userMessageId: "other", status: "completed" },
          ],
          messages: [
            { role: "assistant", runId: "unrelated-run", text: "Private other reply" },
            { role: "assistant", runId: "our-run", streaming: true, text: "partial" },
            { role: "assistant", runId: "our-run", streaming: false, text: "Shared answer." },
          ],
        }),
      },
    } as unknown as T3ChatCoordinator,
    {} as ActAs,
    {} as PersonaThreads,
  );
  f = fixture(t, runtime);
  let groups = f.groups;
  const group = create(groups, "Planning", [tot]);
  post(groups, group, "@tot compare the two approaches", "scope-main-tot-post");
  await groups.pump();
  assert.match(
    String(groups.snapshot(owner, group).deliveries[0]?.detail),
    /Connection interrupted/,
  );
  selected = { ...selected, instanceId: "new-selection" };
  groups = f.reconnect();
  f.due();
  await groups.pump();
  f.due();
  await groups.pump();
  assert.equal(groups.snapshot(owner, group).deliveries[0]?.state, "running");
  projectionReady = true;
  f.due();
  await groups.pump();
  assert.equal(groups.snapshot(owner, group).deliveries[0]?.state, "running");
  groups = f.reconnect();
  f.due();
  await groups.pump();
  const draft = [...commands.values()].find((command) => command.type === "thread.create")!;
  const send = [...commands.values()].find((command) => command.type === "message.dispatch")!;
  assert.equal(commands.size, 3);
  assert.equal(
    [...commands.values()].find((command) => command.type === "thread.archive")?.threadId,
    draft.threadId,
  );
  assert.equal(draft.projectId, "tot-neutral-project");
  assert.equal(draft.runtimeMode, "approval-required");
  assert.equal(draft.worktreePath, join(f.store.directory, "group-workspace"));
  assert.equal(send.threadId, draft.threadId);
  assert.match(String(send.text), /You do not have access to the private Main Tot conversation/);
  assert.deepEqual(list(groups, group), [
    [host.id, "@tot compare the two approaches"],
    [tot.id, "Shared answer."],
  ]);
});

test("Main Tot can create only from an explicit bound request and history remains cursor ordered", (t) => {
  const { groups } = fixture(t, {
    prepare: () => null,
    async run() {
      throw new Error("No provider");
    },
  });
  const createGroup = (id: string, text: string, names: string[]) =>
    groups.createFromMain(id, text, { title: "Studio + Field", names }, (id) => id === host.id);
  const ordinary = "Ask Studio and Field to compare the plan.";
  groups.captureMainIntent(owner, "normal-main-request", ordinary);
  assert.throws(() => createGroup("normal-main-request", ordinary, ["Studio", "Field"]), {
    status: 403,
  });
  const explicit = "Please create a shared group with Studio and Field.";
  groups.captureMainIntent(owner, "explicit-main-request", explicit);
  assert.throws(
    () => createGroup("explicit-main-request", explicit, ["Planner"]),
    /explicitly named/,
  );
  assert.throws(() => createGroup("explicit-main-request", explicit + " quoted", ["Studio"]), {
    status: 403,
  });
  const { groupId } = createGroup("explicit-main-request", explicit, ["Studio", "Field"]);
  assert.deepEqual(createGroup("explicit-main-request", explicit, ["Field", "Studio"]), {
    groupId,
  });
  assert.deepEqual(
    groups.snapshot(owner, groupId).members.map((m) => m.id),
    [host.id, tot.id, studio.id, field.id],
  );
  assert.deepEqual(list(groups, groupId), [], "creating a room never imports Main Tot history");
  for (let n = 0; n < 45; n++) post(groups, groupId, `Update ${n}`, `cursor-fixture-message-${n}`);
  const latest = groups.snapshot(owner, groupId);
  assert.equal(latest.messages.length, 40);
  assert.equal(latest.messages[0]?.text, "Update 5");
  assert.ok(latest.nextBefore);
  assert.deepEqual(
    groups.snapshot(owner, groupId, latest.nextBefore).messages.map((m) => m.text),
    ["Update 0", "Update 1", "Update 2", "Update 3", "Update 4"],
  );
});
