import { createHash, randomUUID } from "node:crypto";
import type { Store } from "../store.ts";
import type { McpTool } from "../shared/worker-mcp.ts";

/**
 * Group chats: a room where the user, Tot, personas and project bots talk together. A post wakes
 * the members it @mentions (@everyone wakes all). A user post with no mention wakes nobody,
 * except in a chat with a single member, where that member answers.
 * Each persona or project bot answers in its own continuous thread, and the room collects its
 * reply. A bot reply that @mentions another member hands the conversation on, up to MAX_HOPS bot
 * turns per user post. A hand-off skips members already asked in that chain. Tot answers in the room with tot_groups.
 */

export const TOT_MEMBER = "tot";
export const MAX_HOPS = 2;
const MAX_MESSAGES = 400;
const CONTEXT_MESSAGES = 14;
const POLL_MS = 3_000;
const TOT_TIMEOUT_MS = 20 * 60_000;
const PASS = /^\(?pass\)?\.?$/i;
/** A member's identical reply within this window is the same answer read twice, not a new one. */
const ECHO_MS = 3 * 60_000;

export type GroupAuthor = { kind: "user" } | { kind: "bot"; id: string; name: string } | { kind: "system" };
export type GroupMessage = {
  id: string;
  author: GroupAuthor;
  text: string;
  createdAt: string;
  /** Members this post woke. */
  addressed?: string[];
  hop?: number;
};
export type GroupRoom = {
  id: string;
  name: string;
  memberIds: string[];
  /** The project bot whose project this chat is about. It is always a member. */
  projectBotId?: string;
  createdAt: string;
  updatedAt: string;
};
type Pending = {
  roomId: string;
  memberId: string;
  sourceId: string;
  hop: number;
  /** Members already asked in this hand-off chain, including parallel recipients. */
  asked?: string[];
  at: string;
  threadId?: string;
  messageId?: string;
  /** Tot: waiting for an idle conversation before the post is submitted. */
  queued?: boolean;
};
type Member = { id: string; name: string; description?: string; projectBot?: boolean };

export type GroupRoomsHost = {
  store: Store;
  totName: () => string;
  members: () => Member[];
  /** Deliver one room post to a persona's or project bot's own thread. */
  send: (id: string, text: string, sourceId: string) => Promise<{ delivered: boolean; threadId?: string; messageId?: string; note?: string }>;
  replyTo: (threadId: string, messageId: string) => Promise<{ state: "working" } | { state: "done"; status: string; text: string } | null>;
  /** Start a Tot turn for a room post, or false while Tot is busy. It arrives as a notification
   * named after the room, never as a message the user typed in Tot chat. */
  submitToTot: (text: string, id: string, room: string) => Promise<boolean>;
  changed: () => void;
};

const ROOMS = "group-rooms";
const messagesKey = (id: string) => `group-room-messages:${id}`;
const PENDING = "group-room-pending";
const now = () => new Date().toISOString();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 40);

/** The members a text @mentions: the longest member name after each `@`, or @everyone/@all. */
export function mentionedMembers(text: string, members: readonly Pick<Member, "id" | "name">[]) {
  const prose = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, (span) => " ".repeat(span.length));
  const found = new Set<string>();
  let everyone = false;
  for (const match of prose.matchAll(/(^|[^\p{L}\p{N}_.@])@/gu)) {
    const rest = prose.slice(match.index + match[1].length + 1);
    const lower = rest.toLocaleLowerCase();
    if (/^(everyone|all)(?![\p{L}\p{N}_])/u.test(lower)) {
      everyone = true;
      continue;
    }
    const named = members
      .filter((member) => lower.startsWith(member.name.toLocaleLowerCase()) &&
        !/^[\p{L}\p{N}_]/u.test(rest.slice(member.name.length)))
      .sort((a, b) => b.name.length - a.name.length);
    if (named[0]) found.add(named[0].id);
  }
  return { ids: [...found], everyone };
}

export class GroupRooms {
  private readonly host: GroupRoomsHost;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  private closed = false;

  constructor(host: GroupRoomsHost) {
    this.host = host;
    if (this.pending().length) this.watch();
  }

  close() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private get store() {
    return this.host.store;
  }
  private rooms() {
    return this.store.get<GroupRoom[]>(ROOMS, []) ?? [];
  }
  private pending() {
    return this.store.get<Pending[]>(PENDING, []) ?? [];
  }
  private setPending(items: Pending[]) {
    this.store.set(PENDING, items);
  }
  private member(id: string): Member | undefined {
    const tot = this.host.totName();
    if (id === TOT_MEMBER) return { id, name: tot };
    const found = this.host.members().find((member) => member.id === id);
    // A project bot that shares Tot's name (the Tot project itself) needs its own handle, or
    // "@Tot" would wake whichever matched first.
    return found && found.name.toLowerCase() === tot.toLowerCase() ? { ...found, name: `${found.name} project` } : found;
  }
  private room(id: unknown) {
    const room = this.rooms().find((item) => item.id === id);
    if (!room) throw new Error("That group chat no longer exists.");
    return room;
  }
  messages(id: string) {
    return this.store.get<GroupMessage[]>(messagesKey(id), []) ?? [];
  }

  /** Every room with its members, latest message and who is replying now. */
  list() {
    const pending = this.pending();
    return this.rooms().map((room) => {
      const last = this.messages(room.id).at(-1);
      return {
        ...room,
        members: room.memberIds.map((id) => ({ id, name: this.member(id)?.name ?? "Removed member" })),
        project: room.projectBotId ? { id: room.projectBotId, name: this.member(room.projectBotId)?.name ?? "Removed project" } : null,
        working: [...new Set(pending.filter((item) => item.roomId === room.id).map((item) => item.memberId))],
        latest: last ? { text: last.text.slice(0, 240), at: last.createdAt, author: this.authorName(last.author) } : null,
      };
    });
  }

  read(id: string, limit = 100) {
    const room = this.list().find((item) => item.id === id);
    if (!room) throw new Error("That group chat no longer exists.");
    return { room, messages: this.messages(id).slice(-Math.min(Math.max(limit, 1), MAX_MESSAGES)) };
  }

  create(name: unknown, memberIds: unknown, projectBotId?: unknown) {
    const project = this.projectBot(projectBotId);
    const members = this.validMembers(project && Array.isArray(memberIds) ? [...memberIds, project.id] : memberIds);
    const title = typeof name === "string" && name.trim() ? name.trim().slice(0, 60)
      : project ? `${project.name} chat`.slice(0, 60)
      : members.map((id) => this.member(id)?.name).join(", ").slice(0, 60);
    const room: GroupRoom = {
      id: `group-${randomUUID()}`, name: title, memberIds: members,
      ...(project ? { projectBotId: project.id } : {}), createdAt: now(), updatedAt: now(),
    };
    this.store.set(ROOMS, [...this.rooms(), room]);
    this.host.changed();
    return room;
  }

  update(id: string, changes: { name?: unknown; memberIds?: unknown; projectBotId?: unknown }) {
    const room = this.room(id);
    const next: GroupRoom = {
      ...room,
      ...(typeof changes.name === "string" && changes.name.trim() ? { name: changes.name.trim().slice(0, 60) } : {}),
      ...(changes.memberIds !== undefined ? { memberIds: this.validMembers(changes.memberIds) } : {}),
      updatedAt: now(),
    };
    if (changes.projectBotId !== undefined) {
      const project = this.projectBot(changes.projectBotId);
      delete next.projectBotId;
      if (project) {
        next.projectBotId = project.id;
        if (!next.memberIds.includes(project.id)) next.memberIds = this.validMembers([...next.memberIds, project.id]);
      }
    } else if (next.projectBotId && !next.memberIds.includes(next.projectBotId)) {
      // Removing the project's bot ends the chat's project focus with it.
      delete next.projectBotId;
    }
    this.store.set(ROOMS, this.rooms().map((item) => (item.id === id ? next : item)));
    if (changes.memberIds !== undefined)
      this.setPending(this.pending().filter((item) => item.roomId !== id || next.memberIds.includes(item.memberId)));
    this.host.changed();
    return next;
  }

  delete(id: string) {
    this.room(id);
    this.store.transaction(() => {
      this.store.set(ROOMS, this.rooms().filter((item) => item.id !== id));
      this.store.delete(messagesKey(id));
      this.setPending(this.pending().filter((item) => item.roomId !== id));
    });
    this.host.changed();
    return { deleted: true };
  }

  /** Stop waiting for replies in a room. Replies already running finish in their own threads. */
  stop(id: string) {
    this.room(id);
    const stopped = this.pending().filter((item) => item.roomId === id);
    this.setPending(this.pending().filter((item) => item.roomId !== id));
    if (stopped.length) this.append(id, { kind: "system" }, "Stopped waiting for replies.");
    this.host.changed();
    return { stopped: stopped.length };
  }

  /** The project bot a chat is about, or null for none. */
  private projectBot(value: unknown) {
    if (value === undefined || value === null || value === "") return null;
    const bot = typeof value === "string" ? this.member(value) : undefined;
    if (!bot?.projectBot) throw new Error("That project is unavailable for a group chat.");
    return bot;
  }

  private validMembers(value: unknown) {
    if (!Array.isArray(value) || value.some((id) => typeof id !== "string"))
      throw new Error("Choose the members for this group chat.");
    const ids = [...new Set(value as string[])];
    const missing = ids.filter((id) => !this.member(id));
    if (missing.length) throw new Error(`These members are unavailable: ${missing.join(", ")}.`);
    if (!ids.some((id) => id !== TOT_MEMBER)) throw new Error("Add at least one persona or project bot.");
    if (ids.length > 12) throw new Error("A group chat holds up to 12 members.");
    return ids;
  }

  private authorName(author: GroupAuthor) {
    return author.kind === "user" ? "You" : author.kind === "bot" ? author.name : "Tot";
  }

  private append(roomId: string, author: GroupAuthor, text: string, extra: Partial<GroupMessage> = {}, id: string = randomUUID()) {
    const message: GroupMessage = { id, author, text, createdAt: now(), ...extra };
    this.store.transaction(() => {
      this.store.set(messagesKey(roomId), [...this.messages(roomId), message].slice(-MAX_MESSAGES));
      this.store.set(ROOMS, this.rooms().map((room) => (room.id === roomId ? { ...room, updatedAt: message.createdAt } : room)));
    });
    return message;
  }

  /** The user's post. Idempotent by its client message ID. */
  post(roomId: string, text: unknown, messageId: unknown) {
    const room = this.room(roomId);
    const body = typeof text === "string" ? text.trim() : "";
    if (!body || body.length > 20_000) throw new Error("Write a message for the group.");
    if (typeof messageId !== "string" || !/^[a-zA-Z0-9-]{16,80}$/.test(messageId))
      throw new Error("A stable message ID is required.");
    const existing = this.messages(roomId).find((message) => message.id === messageId);
    if (existing) return existing;
    const members = room.memberIds.flatMap((id) => this.member(id) ?? []);
    const { ids, everyone } = mentionedMembers(body, members);
    // Only who you @mention answers, so the room stays quiet unless you ask someone.
    const targets = everyone ? room.memberIds : ids.length ? ids : room.memberIds.length === 1 ? room.memberIds : [];
    const message = this.append(roomId, { kind: "user" }, body, { addressed: targets, hop: 0 }, messageId);
    if (targets.length) this.wake(room, message, targets, 0);
    this.host.changed();
    return message;
  }

  /** Tot's own post (tot_groups post). Its @mentions wake those members. */
  postAsTot(roomId: string, text: unknown) {
    const room = this.room(roomId);
    const body = typeof text === "string" ? text.trim() : "";
    if (!body || body.length > 20_000) throw new Error("Write a message for the group.");
    const waiting = this.pending().find((item) => item.roomId === roomId && item.memberId === TOT_MEMBER);
    const hop = waiting ? waiting.hop : 0;
    this.setPending(this.pending().filter((item) => !(item.roomId === roomId && item.memberId === TOT_MEMBER)));
    const message = this.relayReply(room, TOT_MEMBER, body, hop, waiting?.asked);
    this.host.changed();
    return { posted: true, messageId: message?.id };
  }

  private relayReply(room: GroupRoom, memberId: string, text: string, hop: number, asked: string[] = []) {
    const author = this.member(memberId);
    if (!author) return undefined;
    const echo = this.messages(room.id).findLast((message) => message.author.kind === "bot" && message.author.id === memberId);
    if (echo && echo.text.trim() === text.trim() && Date.now() - Date.parse(echo.createdAt) < ECHO_MS) return echo;
    const members = room.memberIds.filter((id) => id !== memberId).flatMap((id) => this.member(id) ?? []);
    const { ids, everyone } = mentionedMembers(text, members);
    const targets = (everyone ? members.map((member) => member.id) : ids)
      .filter((id) => !asked.includes(id));
    const allowed = hop + 1 <= MAX_HOPS;
    const message = this.append(room.id, { kind: "bot", id: memberId, name: author.name }, text,
      { hop, ...(targets.length && allowed ? { addressed: targets } : {}) });
    if (targets.length && allowed) this.wake(room, message, targets, hop + 1, [...asked, memberId]);
    else if (targets.length)
      this.append(room.id, { kind: "system" }, `Paused after ${hop + 1} bot replies in a row. Reply to keep it going.`);
    return message;
  }

  private wake(room: GroupRoom, message: GroupMessage, targets: string[], hop: number, asked: string[] = []) {
    // A member already answering in this room isn't prompted again: another prompt in the same
    // thread would come back as the same reply posted twice.
    const busy = new Set(this.pending().filter((item) => item.roomId === room.id).map((item) => item.memberId));
    const fresh = targets.filter((memberId) =>
      !(message.author.kind === "bot" && message.author.id === memberId) && !busy.has(memberId));
    if (!fresh.length) return;
    this.setPending([
      ...this.pending(),
      ...fresh.map((memberId) => ({
        roomId: room.id, memberId, sourceId: message.id, hop, asked: [...asked, ...targets], at: now(),
        ...(memberId === TOT_MEMBER ? { queued: true } : {}),
      })),
    ]);
    for (const memberId of fresh) if (memberId !== TOT_MEMBER) void this.deliver(room.id, memberId, message.id);
    this.watch();
  }

  /** What one member reads: who is here, the recent conversation and the post it answers. */
  prompt(room: GroupRoom, memberId: string, sourceId: string) {
    const me = this.member(memberId)!;
    const others = room.memberIds.filter((id) => id !== memberId).flatMap((id) => this.member(id) ?? []);
    const history = this.messages(room.id);
    const index = history.findIndex((message) => message.id === sourceId);
    const source = history[index];
    const recent = history.slice(Math.max(0, index - CONTEXT_MESSAGES), index)
      .filter((message) => message.author.kind !== "system")
      .map((message) => `${this.authorName(message.author)}: ${message.text}`).join("\n\n");
    const roster = others.map((member) => `@${member.name}${member.description ? ` (${member.description})` : ""}`).join(", ");
    const directed = source?.addressed && source.addressed.length < room.memberIds.length;
    const project = room.projectBotId ? this.member(room.projectBotId) : undefined;
    const about = !project ? ""
      : project.id === memberId
        ? `This chat is about your project, ${project.name}. Answer from its code, tasks, pull requests and knowledge, and look things up in the project before answering when facts matter.`
        : `This chat is about the project ${project.name}. @${project.name} is its project bot and knows its code, tasks and pull requests: ask it for project facts rather than guessing.`;
    return [
      `Group chat "${room.name}". You are ${me.name}. Also here: the user and ${roster}.`,
      about,
      recent ? `Recent messages:\n${recent}` : "",
      `${source ? this.authorName(source.author) : "The user"} wrote${directed ? " to you" : " to the group"}:\n${source?.text ?? ""}`,
      memberId === TOT_MEMBER
        ? `Answer in the room with one tot_groups action=post id=${JSON.stringify(room.id)} once you have the answer. Post once: never post progress such as "I'll check" to the room. Keep it conversational and short. @mention a member only when you need them to act. Your reply in Tot chat can be one line or nothing.`
        : "Reply with your one message to the group, conversational and short. Do any work first and reply with the result: never announce what you are about to check. @mention someone here only when you need them to act; don't @mention just to acknowledge or say thanks. If you have nothing useful to add, reply exactly (pass).",
    ].filter(Boolean).join("\n\n");
  }

  private async deliver(roomId: string, memberId: string, sourceId: string) {
    const room = this.rooms().find((item) => item.id === roomId);
    if (!room) return;
    try {
      const sent = await this.host.send(memberId, this.prompt(room, memberId, sourceId), `group:${roomId}:${sourceId}:${memberId}`);
      const update = (fields: Partial<Pending>) => this.setPending(this.pending().map((item) =>
        item.roomId === roomId && item.memberId === memberId && item.sourceId === sourceId ? { ...item, ...fields } : item));
      if (sent.delivered && sent.threadId && sent.messageId) update({ threadId: sent.threadId, messageId: sent.messageId });
      else this.fail(roomId, memberId, sourceId, sent.note ?? "the message was not delivered");
    } catch (error) {
      this.fail(roomId, memberId, sourceId, error instanceof Error ? error.message : String(error));
    }
    this.host.changed();
  }

  private fail(roomId: string, memberId: string, sourceId: string, reason: string) {
    this.setPending(this.pending().filter((item) =>
      !(item.roomId === roomId && item.memberId === memberId && item.sourceId === sourceId)));
    this.append(roomId, { kind: "system" }, `${this.member(memberId)?.name ?? "A member"} couldn't reply: ${reason}`);
  }

  private watch() {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => void this.check(), POLL_MS);
    this.timer.unref?.();
  }

  async check() {
    if (this.checking || this.closed) return;
    this.checking = true;
    let changed = false;
    try {
      for (const item of this.pending()) {
        const room = this.rooms().find((candidate) => candidate.id === item.roomId);
        const still = () => this.pending().some((entry) =>
          entry.roomId === item.roomId && entry.memberId === item.memberId && entry.sourceId === item.sourceId);
        if (!room || !room.memberIds.includes(item.memberId)) {
          this.setPending(this.pending().filter((entry) => entry !== item && !(entry.roomId === item.roomId && entry.memberId === item.memberId && entry.sourceId === item.sourceId)));
          changed = true;
          continue;
        }
        if (item.memberId === TOT_MEMBER) {
          if (Date.now() - Date.parse(item.at) > TOT_TIMEOUT_MS) {
            this.fail(item.roomId, item.memberId, item.sourceId, "Tot didn't answer in time");
            changed = true;
          } else if (item.queued) {
            const id = `group-${hash([item.roomId, item.sourceId])}`;
            if (await this.host.submitToTot(this.prompt(room, TOT_MEMBER, item.sourceId), id, room.name).catch(() => false)) {
              this.setPending(this.pending().map((entry) => entry.roomId === item.roomId && entry.memberId === TOT_MEMBER &&
                entry.sourceId === item.sourceId ? { ...entry, queued: false } : entry));
              changed = true;
            }
          }
          continue;
        }
        if (!item.threadId || !item.messageId) continue;
        const reply = await this.host.replyTo(item.threadId, item.messageId);
        if (!reply || reply.state === "working" || !still()) continue;
        this.setPending(this.pending().filter((entry) =>
          !(entry.roomId === item.roomId && entry.memberId === item.memberId && entry.sourceId === item.sourceId)));
        const text = reply.text.trim();
        if (reply.status !== "completed")
          this.append(item.roomId, { kind: "system" }, `${this.member(item.memberId)?.name ?? "A member"}'s reply ${reply.status === "cancelled" ? "was stopped" : "failed"}.`);
        else if (text && !PASS.test(text)) this.relayReply(room, item.memberId, text, item.hop, item.asked);
        changed = true;
      }
    } finally {
      this.checking = false;
      if (!this.pending().length && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (changed) this.host.changed();
    }
  }
}

export const groupRoomsTool: McpTool = {
  name: "tot_groups",
  description:
    "Group chats where the user, you, personas and project bots talk together. list shows rooms with members and who is replying. read shows a room's recent messages. post sends your message to a room: @mention members by name to bring them in (@everyone for all). When a room message addresses you, answer there with post. create makes a room from member IDs (persona IDs, project bot IDs, and \"tot\" for you) when the user asks for a group or a conversation between several bots; pass project (a project bot ID) when the chat is about one project, which adds its bot. Members answer in their own threads and the room collects their replies; bot-to-bot hand-offs pause after a few turns until the user replies.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { enum: ["list", "read", "post", "create"] },
      id: { type: "string", description: "The room ID from list (read, post)." },
      text: { type: "string", minLength: 1, maxLength: 8000, description: "post: your message." },
      name: { type: "string", maxLength: 60, description: "create: the room's name." },
      members: { type: "array", items: { type: "string" }, maxItems: 12, description: "create: member IDs." },
      project: { type: "string", description: "create: the project bot ID when the chat is about one project." },
    },
  },
};

export function callGroupRoomsTool(rooms: GroupRooms, args: Record<string, unknown>) {
  if (args.action === "list") return { rooms: rooms.list() };
  if (args.action === "read") return rooms.read(String(args.id), 40);
  if (args.action === "post") return rooms.postAsTot(String(args.id), args.text);
  if (args.action === "create") {
    const members = Array.isArray(args.members) ? args.members : [];
    return rooms.create(args.name, [...new Set([TOT_MEMBER, ...members])], args.project);
  }
  throw new Error("Choose list, read, post or create.");
}
