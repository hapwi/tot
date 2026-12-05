import { createHash } from "node:crypto";
import type { McpTool } from "../shared/worker-mcp.ts";
import type { Store } from "../store.ts";

export type GroupParticipant = {
  id: string;
  name: string;
  kind: "person" | "tot" | "project" | "persona";
  projectId?: string;
  scope?: string;
};
export type GroupActor = { person: GroupParticipant; manage: boolean };
type Member = GroupParticipant & { handle: string; joinedAfter: number };
type Group = { id: string; title: string; owner: string; createdAt: string; updatedAt: string };
type Entry = {
  seq: number;
  id: string;
  groupId: string;
  authorId: string;
  text: string;
  mentions: string[];
  repliesTo: string | null;
  depth: number;
  createdAt: string;
};
export type GroupDelivery = {
  id: string;
  groupId: string;
  messageId: string;
  memberId: string;
  state: "queued" | "running" | "completed" | "blocked" | "failed";
  binding: unknown;
  detail: string | null;
};
type DeliveryResult =
  | { state: "running"; binding: unknown }
  | { state: "blocked" | "failed"; detail: string }
  | { state: "completed"; text: string };
export type GroupRunner = {
  prepare(member: Member): { binding: unknown } | { blocked: string } | null;
  run(
    turn: GroupDelivery,
    member: Member,
    prompt: string,
    current: () => boolean,
  ): Promise<DeliveryResult>;
};

export const groupKey = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40);
const fail = (status: number, message: string): never => {
  throw Object.assign(new Error(message), { status });
};
const id = (value: unknown) => {
  if (typeof value !== "string" || !/^[\w-]{16,80}$/.test(value))
    throw new Error("Use a stable group request ID.");
  return value;
};
const nonempty = (value: unknown, max: number, message: string) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    throw new Error(message);
  return value.trim();
};
const pageSize = 40;
const maxOutstanding = 12;
const maxRunning = 3;
const readMessage = (row: unknown) => {
  const entry = row as Omit<Entry, "mentions"> & { mentions: string };
  return { ...entry, mentions: JSON.parse(entry.mentions) as string[] };
};

export const groupTool: McpTool = {
  name: "tot_group_create",
  description:
    "Create an empty shared group only when the current person explicitly instructs you to create one and names the bots or personas. Supply a short name and the exact participant names from their message. Main Tot is included. Never copy the main chat. For ordinary handoffs or tentative discussion, do not create a group. For human participants, ask the creator to use Add members in Groups.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["title", "names"],
    properties: {
      title: { type: "string", maxLength: 80 },
      names: { type: "array", minItems: 1, maxItems: 10, items: { type: "string" } },
    },
  },
};
const explicitGroup =
  /^\s*(?:please\s+)?(?:(?:create|start|open|make|set up)\s+(?:a\s+|the\s+)?(?:new\s+)?(?:shared\s+)?(?:group|channel|working space|workspace)\b|\/group(?:\s|$))/i;

export class Groups {
  private pumping = false;
  private readonly store: Store;
  private readonly directory: () => GroupParticipant[];
  private readonly runner: GroupRunner;

  constructor(store: Store, directory: () => GroupParticipant[], runner: GroupRunner) {
    this.store = store;
    this.directory = directory;
    this.runner = runner;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS group_rooms (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, creationKey TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_members (
        groupId TEXT NOT NULL REFERENCES group_rooms(id), id TEXT NOT NULL, name TEXT NOT NULL,
        kind TEXT NOT NULL, projectId TEXT, scope TEXT, handle TEXT NOT NULL COLLATE NOCASE,
        joinedAfter INTEGER NOT NULL, PRIMARY KEY(groupId,id), UNIQUE(groupId,handle)
      );
      CREATE INDEX IF NOT EXISTS group_member_rooms ON group_members(id,groupId);
      CREATE TABLE IF NOT EXISTS group_entries (
        seq INTEGER PRIMARY KEY, groupId TEXT NOT NULL REFERENCES group_rooms(id), id TEXT NOT NULL,
        authorId TEXT NOT NULL, text TEXT NOT NULL, mentions TEXT NOT NULL, repliesTo TEXT,
        depth INTEGER NOT NULL, createdAt TEXT NOT NULL, UNIQUE(groupId,id)
      );
      CREATE INDEX IF NOT EXISTS group_entry_history ON group_entries(groupId,seq);
      CREATE TABLE IF NOT EXISTS group_deliveries (
        id TEXT PRIMARY KEY, groupId TEXT NOT NULL REFERENCES group_rooms(id), messageId TEXT NOT NULL,
        memberId TEXT NOT NULL, state TEXT NOT NULL, binding TEXT NOT NULL DEFAULT 'null',
        detail TEXT, nextAt INTEGER NOT NULL DEFAULT 0, UNIQUE(groupId,messageId,memberId)
      );
      CREATE INDEX IF NOT EXISTS group_delivery_pending ON group_deliveries(nextAt,id)
        WHERE state IN ('queued','running');
    `);
  }

  private member(groupId: string, personId: string) {
    return this.store
      .statement("SELECT * FROM group_members WHERE groupId = ? AND id = ?")
      .get(groupId, personId) as Member | undefined;
  }

  private members(groupId: string) {
    return this.store
      .statement("SELECT * FROM group_members WHERE groupId = ? ORDER BY rowid")
      .all(groupId) as Member[];
  }

  private room(groupId: string) {
    return this.store
      .statement("SELECT id,title,owner,createdAt,updatedAt FROM group_rooms WHERE id = ?")
      .get(groupId) as Group | undefined;
  }

  private requireRoom(actor: GroupActor, groupId: string) {
    const room = this.room(groupId);
    if (!room || !this.member(groupId, actor.person.id))
      return fail(404, "That group is not available to this participant.");
    return room;
  }

  private candidates(ids: unknown) {
    if (
      !Array.isArray(ids) ||
      ids.length > 20 ||
      ids.some((value) => typeof value !== "string" || value.length > 512)
    )
      throw new Error("Choose up to 20 participants.");
    const directory = new Map(this.directory().map((person) => [person.id, person]));
    return [...new Set<string>(ids)].map((key) => {
      const person = directory.get(key);
      if (!person) return fail(409, "A selected participant is no longer available.");
      return person;
    });
  }

  private add(groupId: string, people: GroupParticipant[]) {
    const current = this.members(groupId);
    const added = people.filter((person) => !current.some((member) => person.id === member.id));
    if (current.length + added.length > 20)
      throw new Error("Groups support up to 20 participants.");
    const used = new Set(current.map((member) => member.handle));
    const edge = this.store
      .statement("SELECT coalesce(max(seq),0) AS seq FROM group_entries WHERE groupId = ?")
      .get(groupId)!.seq as number;
    for (const person of added) {
      const base =
        person.name
          .normalize("NFKD")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 32) || "member";
      let handle = base;
      for (let n = 2; used.has(handle); n++) handle = `${base}-${n}`;
      used.add(handle);
      this.store
        .statement(`INSERT INTO group_members
        (groupId,id,name,kind,projectId,scope,handle,joinedAfter) VALUES (?,?,?,?,?,?,?,?)`)
        .run(
          groupId,
          person.id,
          person.name,
          person.kind,
          person.projectId ?? null,
          person.scope ?? null,
          handle,
          edge,
        );
    }
  }

  private entry(groupId: string, messageId: string) {
    const row = this.store
      .statement("SELECT * FROM group_entries WHERE groupId = ? AND id = ?")
      .get(groupId, messageId);
    return row ? readMessage(row) : null;
  }

  private append(
    groupId: string,
    messageId: string,
    authorId: string,
    text: string,
    parent: Entry | null,
  ) {
    const prior = this.entry(groupId, messageId);
    if (prior) {
      if (
        prior.authorId !== authorId ||
        prior.text !== text ||
        prior.repliesTo !== (parent?.id ?? null)
      )
        return fail(409, "This message ID already belongs to a different post.");
      return prior;
    }
    const handles = new Map(this.members(groupId).map((member) => [member.handle, member]));
    const addressed = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\\@/g, " ");
    const mentions = [
      ...new Set(
        Array.from(
          addressed.matchAll(/(?:^|[^\w@./-])@([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w@/-])/gi),
          (match) => match[1]!.toLowerCase(),
        ),
      ),
    ].flatMap((handle) => handles.get(handle) ?? []);
    const targets =
      parent && parent.depth > 0
        ? []
        : mentions.filter(
            (member) =>
              member.kind !== "person" &&
              member.id !== authorId &&
              member.id !== parent?.authorId &&
              (!parent ||
                (member.joinedAfter < parent.seq &&
                  !this.store
                    .statement(
                      "SELECT 1 FROM group_deliveries WHERE groupId=? AND messageId=? AND memberId=?",
                    )
                    .get(groupId, parent.id, member.id))),
          );
    if (!parent && targets.length > 2)
      throw new Error(
        "Mention up to two bots in a message. People do not count toward that limit.",
      );
    const recipients = targets.slice(0, parent ? 1 : 2);
    const pending = this.store
      .statement(`SELECT count(*) AS count FROM group_deliveries
      WHERE groupId = ? AND state IN ('queued','running')`)
      .get(groupId)!.count as number;
    if (!parent && recipients.length > 0 && pending + recipients.length > maxOutstanding)
      return fail(429, "This group has several pending replies. Try again after a reply arrives.");
    const createdAt = new Date().toISOString();
    this.store
      .statement(`INSERT INTO group_entries
      (groupId,id,authorId,text,mentions,repliesTo,depth,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
      .run(
        groupId,
        messageId,
        authorId,
        text,
        JSON.stringify(mentions.map((member) => member.id)),
        parent?.id ?? null,
        parent ? parent.depth + 1 : 0,
        createdAt,
      );
    this.store
      .statement("UPDATE group_rooms SET updatedAt = ? WHERE id = ?")
      .run(createdAt, groupId);
    for (const target of recipients) {
      const status = pending >= maxOutstanding ? "blocked" : "queued";
      this.store
        .statement(`INSERT INTO group_deliveries
        (id,groupId,messageId,memberId,state,detail) VALUES (?,?,?,?,?,?)`)
        .run(
          groupKey(groupId, messageId, target.id),
          groupId,
          messageId,
          target.id,
          status,
          status === "blocked" ? "The group’s reply queue is full." : null,
        );
    }
    return this.entry(groupId, messageId)!;
  }

  snapshot(actor: GroupActor, groupId?: string, before?: number) {
    const rooms = this.store
      .statement(`SELECT r.id,r.title,r.owner,r.createdAt,r.updatedAt,
        (SELECT count(*) FROM group_members WHERE groupId = r.id) AS memberCount
      FROM group_members m JOIN group_rooms r ON r.id = m.groupId
      WHERE m.id = ? ORDER BY r.updatedAt DESC,r.id`)
      .all(actor.person.id);
    const room = groupId ? this.requireRoom(actor, groupId) : null;
    const members = room ? this.members(room.id) : [];
    const messages = room
      ? this.store
          .statement(`SELECT * FROM group_entries WHERE groupId = ? AND seq < ?
          ORDER BY seq DESC LIMIT ?`)
          .all(room.id, before ?? Number.MAX_SAFE_INTEGER, pageSize + 1)
          .map(readMessage)
      : [];
    const nextBefore = messages.length > pageSize ? messages[pageSize - 1]!.seq : null;
    const history = messages.slice(0, pageSize).reverse();
    const deliveries =
      room && history.length
        ? this.store
            .statement(`SELECT d.id,d.messageId,d.memberId,d.state,d.detail FROM group_deliveries d
          JOIN group_entries e ON e.groupId = d.groupId AND e.id = d.messageId
          WHERE d.groupId = ? AND e.seq BETWEEN ? AND ? ORDER BY e.seq,d.memberId`)
            .all(room.id, history[0]!.seq, history.at(-1)!.seq)
        : [];
    const canEdit = actor.manage && (!room || room.owner === actor.person.id);
    return {
      rooms,
      room,
      members,
      messages: history,
      deliveries,
      nextBefore,
      canCreate: actor.manage,
      canEdit,
      actorId: actor.person.id,
      candidates: canEdit
        ? this.directory().filter(
            (p) => p.id !== actor.person.id && !members.some((member) => member.id === p.id),
          )
        : [],
    };
  }

  command(actor: GroupActor, input: Record<string, unknown>) {
    return this.store.transaction(() => {
      if (input.action === "create") {
        if (!actor.manage) return fail(403, "Creating groups requires full control.");
        const title = nonempty(
          input.title,
          80,
          "Give the group a name of up to 80 characters.",
        ).replace(/\s+/g, " ");
        const requestId = id(input.requestId);
        const groupId = groupKey(actor.person.id, requestId);
        const sorted = Array.isArray(input.participantIds)
          ? [...new Set(input.participantIds)].sort()
          : null;
        const creationKey = JSON.stringify([title, sorted]);
        const prior = this.store
          .statement("SELECT creationKey FROM group_rooms WHERE id = ?")
          .get(groupId);
        if (prior) {
          if (prior.creationKey !== creationKey)
            return fail(409, "This creation ID belongs to another request.");
          return { groupId };
        }
        const people = this.candidates(input.participantIds);
        const now = new Date().toISOString();
        this.store
          .statement("INSERT INTO group_rooms VALUES (?,?,?,?,?,?)")
          .run(groupId, title, actor.person.id, now, now, creationKey);
        this.add(groupId, [actor.person, ...people.filter((p) => p.id !== actor.person.id)]);
        return { groupId };
      }
      const groupId = id(input.groupId);
      const room = this.requireRoom(actor, groupId);
      if (input.action === "add") {
        if (!actor.manage || room.owner !== actor.person.id)
          return fail(403, "Only the group’s creator can add participants.");
        if (!Array.isArray(input.participantIds)) throw new Error("Choose participants to add.");
        this.add(
          groupId,
          this.candidates(
            input.participantIds.filter(
              (value) => typeof value !== "string" || !this.member(groupId, value),
            ),
          ),
        );
      } else if (input.action === "post") {
        const text = nonempty(input.text, 8000, "Write a message of up to 8,000 characters.");
        this.append(groupId, id(input.requestId), actor.person.id, text, null);
      } else {
        throw new Error("Choose a group action.");
      }
      return { groupId };
    });
  }

  captureMainIntent(actor: GroupActor, requestId: string, text: string) {
    if (
      actor.manage &&
      /^[a-zA-Z0-9-]{16,80}$/.test(requestId) &&
      explicitGroup.test(text) &&
      !this.store.all("work", "id=?", requestId).length &&
      !this.store.get(`group-intent:${requestId}`)
    )
      this.store.set(`group-intent:${requestId}`, {
        personId: actor.person.id,
        hash: groupKey(text),
      });
  }

  createFromMain(
    requestId: string,
    text: string,
    args: Record<string, unknown>,
    canManage: (id: string) => boolean,
  ) {
    const grant = this.store.get<{ personId: string; hash: string }>(`group-intent:${requestId}`);
    if (
      !grant ||
      grant.hash !== groupKey(text) ||
      !explicitGroup.test(text) ||
      !canManage(grant.personId)
    )
      return fail(
        403,
        "No explicit create-group request from an authorized sender. Suggest Groups instead.",
      );
    const directory = this.directory();
    const person = directory.find((item) => item.id === grant.personId && item.kind === "person");
    if (!person) return fail(403, "The original sender is no longer available.");
    if (!Array.isArray(args.names) || !args.names.length || args.names.length > 10)
      throw new Error("Supply the bots or personas named in the user’s message.");
    const words = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
    const original = ` ${words(text)} `;
    const participantIds = [
      ...new Set([
        "tot:main",
        ...args.names.map((value) => {
          if (typeof value !== "string" || !words(value) || !original.includes(` ${words(value)} `))
            throw new Error("Only include a bot or persona explicitly named by the person.");
          const matches = directory.filter(
            (item) => item.kind !== "person" && words(item.name) === words(value),
          );
          if (matches.length !== 1)
            throw new Error("That participant name is unavailable or ambiguous.");
          return matches[0]!.id;
        }),
      ]),
    ];
    return this.command(
      { person, manage: true },
      {
        action: "create",
        title: args.title,
        participantIds,
        requestId,
      },
    );
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      const time = Date.now();
      const existing = this.store
        .statement(`SELECT count(*) AS count FROM group_deliveries
        WHERE state IN ('queued','running') AND binding <> 'null'`)
        .get()!.count as number;
      const inflight = this.store
        .statement(`SELECT * FROM group_deliveries
        WHERE state IN ('queued','running') AND binding <> 'null' AND nextAt <= ?
        ORDER BY nextAt,id LIMIT ?`)
        .all(time, maxRunning);
      const fresh = this.store
        .statement(`SELECT * FROM group_deliveries
        WHERE state = 'queued' AND binding = 'null' AND nextAt <= ?
        ORDER BY nextAt,id LIMIT ?`)
        .all(time, Math.max(0, maxRunning - existing));
      const due = [...inflight, ...fresh] as (Omit<GroupDelivery, "binding"> & {
        binding: string;
      })[];
      await Promise.all(
        due.map((row) => this.deliver({ ...row, binding: JSON.parse(row.binding) })),
      );
    } finally {
      this.pumping = false;
    }
  }

  private async deliver(turn: GroupDelivery) {
    const save = (
      state: GroupDelivery["state"],
      binding: unknown,
      detail: string | null,
      delay = 0,
    ) =>
      this.store
        .statement("UPDATE group_deliveries SET state=?,binding=?,detail=?,nextAt=? WHERE id=?")
        .run(state, JSON.stringify(binding), detail, Date.now() + delay, turn.id);
    const member = this.member(turn.groupId, turn.memberId);
    const source = this.entry(turn.groupId, turn.messageId);
    const room = this.room(turn.groupId);
    const current = () =>
      this.directory().some(
        (person) =>
          person.id === turn.memberId &&
          person.kind === member?.kind &&
          (person.projectId ?? null) === (member.projectId ?? null),
      );
    if (!member || !source || !room || !current()) {
      save("blocked", turn.binding, "This participant or its project is no longer available.");
      return;
    }
    try {
      if (turn.binding === null) {
        const binding = this.runner.prepare(member);
        if (binding === null) {
          save("queued", null, "Waiting for Tot’s provider connection.", 6000);
          return;
        }
        if ("blocked" in binding) {
          save("blocked", null, binding.blocked);
          return;
        }
        turn.binding = binding.binding;
        save("queued", turn.binding, null);
      }
      const history = this.store
        .statement(`SELECT authorId,text FROM group_entries
        WHERE groupId = ? AND seq > ? AND seq < ? ORDER BY seq DESC LIMIT 8`)
        .all(room.id, member.joinedAfter, source.seq)
        .reverse()
        .map((entry) => ({
          authorId: entry.authorId,
          text: String(entry.text).slice(0, 1200),
        }));
      const result = await this.runner.run(
        turn,
        member,
        JSON.stringify({
          group: room.title,
          addressedTo: member.handle,
          roster: this.members(room.id)
            .filter((person) => person.joinedAfter < source.seq)
            .map(({ id, name, kind, handle, scope }) => ({ id, name, kind, handle, scope })),
          history,
          message: { authorId: source.authorId, text: source.text },
          peerReplyAvailable: source.depth === 0,
        }),
        current,
      );
      if (!current()) {
        save("blocked", turn.binding, "This participant or its project is no longer available.");
        return;
      }
      if (result.state === "running") save("running", result.binding, null, 2200);
      else if (result.state === "completed") {
        this.store.transaction(() => {
          const reply = result.text.trim().slice(0, 8000);
          if (reply) this.append(room.id, `reply-${turn.id}`, member.id, reply, source);
          save("completed", turn.binding, null);
        });
      } else save(result.state, turn.binding, result.detail);
    } catch {
      // Keep the exact binding and stable native command ID for reconciliation.
      save(
        turn.state,
        turn.binding,
        "Connection interrupted. Checking the original delivery.",
        8000,
      );
    }
  }
}
