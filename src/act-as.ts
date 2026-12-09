import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  renameSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ChatMessage, ChatProjection } from "./chat/contracts.ts";
import type { ProjectBotAssignment } from "./chat/project-bot-assignments.ts";
import type { Store } from "./store.ts";
import { projectBots } from "./chat/project-bots.ts";
import { previewGuidance } from "./chat/preview-guidance.ts";
import { briefingGuidance, CHAT_PRESENTATION_GUIDE, matchesUserLines, verifiedUserLines } from "../backend/packages/shared/src/totProjectGuidance.ts";
import {
  appControlTools,
  projectHandoffConflict,
  routeSpecialists,
  routingCapabilities,
  specialistIndex,
} from "./chat/specialist-routing.ts";
import { PERSONA_COLORS, PERSONA_ICON_KEYS, PERSONA_ICONS } from "./shared/act-as-icons.ts";
import { isRecord } from "./shared/json.ts";
import {
  appReferenceGuidance,
  appReferenceSchema,
  parseAppReferences,
  type AppReference,
} from "./shared/app-references.ts";

/**
 * Act As personas: Tot-only skills. Each lives at `<data>/act-as/<command>/SKILL.md`, written in
 * skill format but outside every provider's skill folders, so only Tot reads them. The folder name
 * is the slash command that invokes it.
 */
export interface Persona {
  id: string;
  name: string;
  description: string;
  capabilities?: string[];
  instructions: string;
  projectBot?: true;
  selfSource?: true;
  /** A project bot's checkout folder name and repository, for exact named-project matching. */
  projectIdentity?: { folder?: string; repository?: string };
  /** `hi:<key>` for a Hugeicons icon, or `file:icon.png` for an uploaded picture. */
  icon: string | null;
  color: (typeof PERSONA_COLORS)[number];
  routineIds: string[];
  apps?: AppReference[];
  /** The provider instance and model its threads run on; omitted inherits Tot's selection. */
  provider?: { instanceId: string; model: string };
  /** The registered project its new threads belong to; omitted uses Tot's own workspace. */
  projectId?: string;
  updatedAt: string;
}

const isProvider = (value: unknown): value is NonNullable<Persona["provider"]> =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { instanceId?: unknown }).instanceId === "string" &&
  typeof (value as { model?: unknown }).model === "string";

function parseProvider(value: unknown): Persona["provider"] {
  if (value === undefined || value === null || value === "") return undefined;
  if (
    typeof value !== "object" ||
    typeof (value as { instanceId?: unknown }).instanceId !== "string" ||
    !(value as { instanceId: string }).instanceId.trim()
  )
    throw new Error("provider needs an exact provider instanceId and model.");
  const { instanceId, model } = value as { instanceId: string; model?: unknown };
  if (typeof model !== "string" || !model.trim())
    throw new Error("provider.model must be that provider's exact model id.");
  return { instanceId: instanceId.trim().slice(0, 200), model: model.trim().slice(0, 200) };
}

const RESERVED = new Set(["actas", "act-as", "customize", "tot", "help", "new", "clear", "stop"]);
const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const MAX_ICON_BYTES = 2 * 1024 * 1024;

const string = { type: "string" };
export const actAsTools = [
  {
    name: "tot_act_as",
    description:
      "Act As personas: Tot-only skills, each run in its own private thread while Tot stays Tot. You manage this team yourself. When repeated requests reveal a recurring job, or a job would clearly go better with a dedicated specialist, create one focused persona (reuse or refine an existing matching persona first) and tell the user what you made and how to call it. Respect a user who declines or removes a persona, and never schedule one without the user's go-ahead. A user message may end with a hidden <tot-act-as> note. {create:true} or a clear user request to create a persona starts creation. Use what the user already said and ask only for what is missing, one short question at a time, each with a suggested answer they can accept: what the persona does and how often; which connected apps, tools or accounts it needs (reuse available provider tools first; request website sign-in only when that website is actually needed); what it may do on its own and what it must ask before doing; how it reports back. Then propose a name, /command, icon and color. When the user is creating one with you, show the complete draft as a short readable summary (name, /command, icon, what it does, sites, what needs confirmation) followed by the full instructions, and save once they approve. When you create one on your own, save it and summarize it the same way so the user can change or remove it. Then tell them how to call it (/command or by name) and offer a routine when the job recurs. A persona has persistent private threads. Continue related work using its exact threadId; use newThread:true only for a separate authorized job that can run independently. Read lists its registered threads and reads the selected thread (the original main thread by default), without inventing new permissions. {invoke:id} means the user called that persona by /command: the host has already delivered the message to its thread and will post its reply under its name, so reply with nothing. {available:[...]} lists possible specialists, not a routing instruction. Honor a persona directly addressed by its saved name, @name or /command, and explicit requests such as ask [name] to do something. Mere mentions of a persona, app or topic are not assignments. Personas and project bots are your team: when a saved persona's job or a project bot's project clearly matches part of the user's current request and its expertise, apps or context would materially improve the answer, ask it yourself without waiting to be told. Send only that part, quoting the request text it serves as evidence, and briefly tell the user who you asked. Stay within the current request's scope and approval gates. Answer direct questions to Tot and questions about extensions, connections, settings or a persona's capabilities as Tot; answerAs:tot makes that intent explicit. When the user requests work that needs specialist expertise, route can match the current request against configured expertise and approved routing topics. Send without id uses only a clear match and returns fallback without dispatch otherwise. Explicit recipients and existing owners take precedence. Use existing routing on fallback. For cross-project work, coordinate authorized parts and return one answer. Keep routing data internal. Share only the exact task and relevant context, never another bot’s private transcript. Ordinary conversation stays with Tot. Preserve the user's words and include the relevant quoted or preceding context so they do not have to repeat it; continue the same related thread. For a persona handoff, skip generic narration such as I'll ask [name]; send once and end without a separate acknowledgement. Its response is posted directly under its name. An already_replied receipt means that response is already visible. Otherwise answer as Tot. Tot owns every persona: read shows any persona's thread (its recent messages and whether it is working) so you can answer questions about what it did. save writes the whole persona as a standard SKILL.md: id is the lowercase /command and skill name, description is the skill description (what it does and when to call it, one sentence), instructions define a specialist in Markdown: a focused job, inputs and relevant context, native tools/accounts, workflow, completion criteria, response format and authority boundaries. Keep reusable reference notes in files; private conversations and notes are not community templates. files adds reference notes beside SKILL.md (for example sleeper.md); get returns the folder and files. list/get read personas. delete removes the persona only, never routines or running work. Send and delete need the user's exact words as evidence; save does not. A persona's recurring job is a tot_routine with actAs set to its /command; offer one when its job recurs. The persona thread shares Tot's browser and its sign-ins.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { enum: ["list", "get", "save", "delete", "send", "read", "route"] },
        message: {
          type: "string",
          description:
            `send: address the recipient directly. ${briefingGuidance} For a named project, match the exact title, checkout or repository. For existing PR work include the verified repository and head branch.`,
        },
        id: { type: "string", description: "The exact specialist when chosen. Omit for route to match the current user request." },
        threadId: {
          type: "string",
          description:
            "send/read: an exact registered thread of this persona. Related follow-ups stay on their existing thread.",
        },
        newThread: {
          type: "boolean",
          description:
            "send: start an independent authorized job in another private thread; never relaunch existing work.",
        },
        evidence: {
          type: "string",
          description:
            "Required for send and delete; optional for save. Copy a short contiguous verbatim excerpt of the current user message authorizing this action. For project sends put any exact approval, target, audience or limit the recipient needs in userEvidence. An instructions-only save can still cite the original pending request if a follow-up arrives in the same live turn. Honor later corrections and cancellations.",
        },
        userEvidence: {
          type: "array", items: { ...string, minLength: 1, maxLength: 1000 }, maxItems: 4,
          description: "For a project send from the current user request, quote only the exact complete user lines needed to preserve an approval, required wording or limit. Use [] if none need quoting. Put the job and its applicable scope in message, not in this field.",
        },
        name: string,
        description: string,
        capabilities: {
          type: "array", items: string, maxItems: 8,
          description: "save: short non-sensitive expertise labels explicitly configured by the user for routing.",
        },
        instructions: string,
        icon: {
          enum: PERSONA_ICON_KEYS,
          description:
            "The icon that best fits the persona. An uploaded picture is kept unless replaced.",
        },
        color: { enum: PERSONA_COLORS, description: "Its icon tile's color." },
        routineIds: { type: "array", items: string, maxItems: 20 },
        apps: {
          type: "array",
          items: appReferenceSchema,
          maxItems: 12,
          description:
            "save: exact native app references from user selections or tot_context kind=apps. Omit to retain; [] clears. Preferences never grant account permissions.",
        },
        provider: {
          type: ["object", "null"],
          properties: { instanceId: string, model: string },
          required: ["instanceId", "model"],
          description:
            "save: the provider instance and model the user chose for this persona's threads. Omit to retain; null inherits Tot's model.",
        },
        projectId: {
          type: ["string", "null"],
          description:
            "save: the exact registered project the user chose for this persona's new threads. Omit to retain; null uses Tot's workspace.",
        },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        files: {
          type: "object",
          description:
            "Reference notes to write beside SKILL.md, by file name (.md, .txt or .json). An empty string removes one.",
          additionalProperties: { type: "string" },
        },
      },
    },
  },
];

function text(input: unknown, label: string, max: number) {
  if (typeof input !== "string" || !input.trim() || input.trim().length > max)
    throw new Error(`${label} must contain 1–${max} characters.`);
  return input.trim();
}
/** Reads standard SKILL.md frontmatter: top-level keys plus one nested `metadata:` map. */
function frontmatter(source: string) {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(source);
  if (!match) return { fields: {} as Record<string, unknown>, body: source.trim() };
  const fields: Record<string, unknown> = {};
  const metadata: Record<string, unknown> = {};
  let nested = false;
  const value = (raw: string) => {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };
  for (const line of match[1]!.split("\n")) {
    const at = line.indexOf(":");
    if (at < 1) continue;
    const key = line.slice(0, at).trim();
    const raw = line.slice(at + 1).trim();
    if (/^\s/.test(line) && nested) metadata[key] = value(raw);
    else if (key === "metadata" && !raw) nested = true;
    else {
      nested = false;
      fields[key] = value(raw);
    }
  }
  return { fields: { ...fields, ...metadata }, body: match[2]!.trim() };
}

export interface PersonaDelivery {
  send(
    id: string,
    text: string,
    sourceMessageId?: string,
    sourceWorkId?: string,
    attachments?: ChatMessage["attachments"],
    options?: {
      threadId?: string;
      newThread?: boolean;
      continuation?: boolean;
      fromTot?: boolean;
      assignment?: ProjectBotAssignment;
      mayDispatch?: (projection?: ChatProjection) => boolean;
      projectConversation?: boolean;
      voiceReadback?: boolean;
      acknowledgeInMain?: boolean;
      workerControlEvidence?: string;
      workerBriefEvidence?: string | readonly string[];
    },
  ): Promise<unknown>;
  read(id: string, limit?: number, threadId?: string): Promise<unknown>;
  working(id: string): boolean;
}

export class ActAs {
  readonly root: string;
  /** The host's persona threads; set once the conversation runtime exists. */
  delivery: PersonaDelivery | null = null;
  private readonly store: Pick<Store, "statement" | "get" | "set">;

  constructor(dataDir: string, store: Pick<Store, "statement" | "get" | "set">) {
    this.root = join(dataDir, "act-as");
    this.store = store;
  }

  private folder(id: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id))
      throw new Error("Use a short lowercase /command: letters, numbers and dashes.");
    return join(this.root, id);
  }

  /** Publish saved configuration and activity changes to all connected persona pickers. */
  changed() {
    this.store.set("act-as-revision", randomUUID());
  }

  /** The persona's private thread, once its first run has started. */
  threadOf(id: string) {
    return this.store.get<string>(`act-as-thread:${id}`) ?? null;
  }
  threadIdsOf(id: string) {
    const saved = this.store.get<string[]>(`act-as-threads:${id}`);
    return [
      ...new Set(
        [this.threadOf(id), ...(Array.isArray(saved) ? saved : [])].filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        ),
      ),
    ];
  }
  threadOwner(threadId: string) {
    const botId = this.store.get<string>(`project-bot-thread:${threadId}`);
    if (botId) return projectBots(this.store).find((bot) => bot.id === botId);
    // Each persona supplies a different thread list; there is no shared array to index.
    // react-doctor-disable-next-line react-doctor/js-set-map-lookups
    return this.list().find((persona) => this.threadIdsOf(persona.id).includes(threadId));
  }
  threadOwnerLookup(): (threadId: string) => Persona | undefined {
    const owners = new Map<string, Persona | undefined>();
    let bots: Map<string, Persona> | undefined;
    let personas: Map<string, Persona> | undefined;
    return (threadId) => {
      if (owners.has(threadId)) return owners.get(threadId);
      const botId = this.store.get<string>(`project-bot-thread:${threadId}`);
      let owner: Persona | undefined;
      if (botId) {
        bots ??= new Map(this.projectBots().map((bot) => [bot.id, bot]));
        owner = bots.get(botId);
      } else {
        if (!personas) {
          personas = new Map();
          for (const persona of this.list())
            for (const id of this.threadIdsOf(persona.id))
              if (!personas.has(id)) personas.set(id, persona);
        }
        owner = personas.get(threadId);
      }
      owners.set(threadId, owner);
      return owner;
    };
  }

  ownsThread(threadId: string) {
    return Boolean(this.threadOwner(threadId));
  }
  projectBots() {
    return projectBots(this.store);
  }
  recipient(id: unknown) {
    if (typeof id === "string" && (id.startsWith("project:") || id.startsWith("project-bot-"))) {
      const bot = this.projectBots().find(
        (candidate) => id === candidate.id || id === `project:${candidate.projectId}`,
      );
      if (bot) return bot;
      if (id.startsWith("project:") || /^project-bot-[a-f0-9]{24}$/.test(id))
        throw new Error("This project bot is unavailable on Tot’s host.");
    }
    return this.get(id);
  }
  bindThread(id: string, threadId: string, primary = true) {
    const recipient = this.recipient(id);
    const threads = this.threadIdsOf(id);
    if (primary && !this.threadOf(id)) this.store.set(`act-as-thread:${id}`, threadId);
    this.store.set(`act-as-threads:${id}`, [...new Set([...threads, threadId])]);
    if (recipient.projectBot) this.store.set(`project-bot-thread:${threadId}`, id);
    this.changed();
  }

  folderOf(id: string) {
    return this.folder(this.get(id).id);
  }
  files(id: string) {
    return readdirSync(this.folderOf(id)).filter(
      (name) => /^[a-z0-9][a-z0-9._-]*\.(md|txt|json)$/i.test(name) && name !== "SKILL.md",
    );
  }

  list(): Persona[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(this.root, entry.name, "SKILL.md")))
      .map((entry) => this.read(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private read(id: string): Persona {
    const file = join(this.folder(id), "SKILL.md");
    const { fields, body } = frontmatter(readFileSync(file, "utf8"));
    return {
      id,
      name: typeof fields.title === "string" ? fields.title : id,
      description: typeof fields.description === "string" ? fields.description : "",
      ...(Array.isArray(fields.capabilities) ? { capabilities: fields.capabilities.filter(
        (value): value is string => typeof value === "string",
      ) } : {}),
      instructions: body,
      icon:
        typeof fields.icon === "string" && /^(hi:[a-z]+|file:icon\.[a-z]+)$/.test(fields.icon)
          ? fields.icon
          : null,
      color: PERSONA_COLORS.includes(fields.color as never)
        ? (fields.color as Persona["color"])
        : "slate",
      routineIds: Array.isArray(fields.routines)
        ? fields.routines.filter((item) => typeof item === "string")
        : [],
      ...(fields.apps !== undefined ? { apps: parseAppReferences(fields.apps) } : {}),
      ...(isProvider(fields.provider) ? { provider: fields.provider } : {}),
      ...(typeof fields.project === "string" && fields.project
        ? { projectId: fields.project }
        : {}),
      updatedAt: typeof fields.updated === "string" ? fields.updated : "",
    };
  }

  get(id: unknown) {
    if (typeof id !== "string" || !existsSync(join(this.folder(id), "SKILL.md")))
      throw new Error("Choose an existing Act As persona.");
    return this.read(id);
  }

  private write(persona: Persona) {
    const folder = this.folder(persona.id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // Standard skill layout: name and description up top, Tot's own fields under metadata.
    const metadata = {
      title: persona.name,
      icon: persona.icon ?? "",
      color: persona.color,
      routines: persona.routineIds,
      ...(persona.apps !== undefined ? { apps: persona.apps } : {}),
      ...(persona.capabilities !== undefined ? { capabilities: persona.capabilities } : {}),
      ...(persona.provider ? { provider: persona.provider } : {}),
      ...(persona.projectId ? { project: persona.projectId } : {}),
      updated: persona.updatedAt,
    };
    const description = persona.description || `Act as ${persona.name} for Tot's user.`;
    const head = [
      `name: ${persona.id}`,
      `description: ${JSON.stringify(description)}`,
      "metadata:",
      ...Object.entries(metadata).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`),
    ];
    const temporary = join(folder, `.SKILL.md.${process.pid}`);
    writeFileSync(temporary, `---\n${head.join("\n")}\n---\n\n${persona.instructions}\n`, {
      mode: 0o600,
    });
    renameSync(temporary, join(folder, "SKILL.md"));
    this.changed();
  }

  save(input: Record<string, unknown>) {
    const id = text(input.id, "The /command", 40).toLowerCase();
    if (RESERVED.has(id) || /^project-bot-[a-f0-9]{24}$/.test(id))
      throw new Error(`/${id} is reserved. Choose another /command.`);
    const folder = this.folder(id);
    // Renaming the /command moves the folder, picture included.
    if (typeof input.previousId === "string" && input.previousId !== id) {
      if (existsSync(join(folder, "SKILL.md"))) throw new Error(`/${id} is already taken.`);
      const from = this.folder(input.previousId);
      if (existsSync(join(from, "SKILL.md"))) renameSync(from, folder);
    }
    const prior = existsSync(join(folder, "SKILL.md")) ? this.read(id) : null;
    if (!prior && this.list().length >= 50)
      throw new Error("Tot supports up to 50 Act As personas.");
    const routineIds = input.routineIds ?? prior?.routineIds ?? [];
    if (
      !Array.isArray(routineIds) ||
      routineIds.length > 20 ||
      routineIds.some((item) => typeof item !== "string")
    )
      throw new Error("Choose up to 20 existing Tot routines.");
    for (const routineId of routineIds) {
      const row = this.store.statement("SELECT value FROM tot_routines WHERE id=?").get(routineId);
      // This row is JSON-encoded by the private store; malformed saved data must fail through the caller boundary.
      // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
      if (!row || JSON.parse(String(row.value)).deletedAt)
        throw new Error("Create the Tot routine first, then attach its id.");
    }
    const requested =
      typeof input.icon === "string" ? input.icon.trim().replace(/^hi:/, "") : input.icon;
    if (
      typeof requested === "string" &&
      requested &&
      !requested.startsWith("file:") &&
      !(requested in PERSONA_ICONS)
    )
      throw new Error(`Choose an icon from: ${PERSONA_ICON_KEYS.join(", ")}.`);
    const icon =
      typeof requested === "string" && requested
        ? requested.startsWith("file:")
          ? (prior?.icon ?? null)
          : `hi:${requested}`
        : requested === null || requested === ""
          ? null
          : (prior?.icon ?? null);
    if (input.color !== undefined && !PERSONA_COLORS.includes(input.color as never))
      throw new Error(`Choose a color from: ${PERSONA_COLORS.join(", ")}.`);
    const persona: Persona = {
      id,
      name: text(input.name, "The name", 60),
      description:
        typeof input.description === "string"
          ? input.description.trim().slice(0, 300)
          : (prior?.description ?? ""),
      instructions: text(input.instructions ?? prior?.instructions, "The instructions", 20000),
      ...(input.capabilities !== undefined ? { capabilities: routingCapabilities(input.capabilities) }
        : prior?.capabilities !== undefined ? { capabilities: prior.capabilities } : {}),
      icon,
      color: (input.color as Persona["color"] | undefined) ?? prior?.color ?? "slate",
      routineIds: [...new Set(routineIds as string[])],
      ...(input.apps !== undefined
        ? { apps: parseAppReferences(input.apps) }
        : prior?.apps !== undefined
          ? { apps: prior.apps }
          : {}),
      ...((input.provider !== undefined ? parseProvider(input.provider) : prior?.provider)
        ? {
            provider:
              input.provider !== undefined ? parseProvider(input.provider)! : prior!.provider!,
          }
        : {}),
      ...((input.projectId !== undefined ? input.projectId : prior?.projectId)
        ? {
            projectId: text(
              input.projectId !== undefined ? input.projectId : prior?.projectId,
              "The project",
              200,
            ),
          }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    if (input.files !== undefined) {
      if (typeof input.files !== "object" || input.files === null || Array.isArray(input.files))
        throw new Error("files maps note file names to their text.");
      const entries = Object.entries(input.files as Record<string, unknown>);
      if (entries.length > 20) throw new Error("Write up to 20 notes at once.");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      for (const [name, content] of entries) {
        if (
          !/^[a-z0-9][a-z0-9._-]{0,60}\.(md|txt|json)$/i.test(name) ||
          name.toUpperCase() === "SKILL.MD"
        )
          throw new Error(
            `${name} is not an allowed note name. Use a short .md, .txt or .json name.`,
          );
        if (typeof content !== "string" || content.length > 100_000)
          throw new Error(`${name} must be text under 100 KB.`);
        if (content) writeFileSync(join(folder, name), content, { mode: 0o600 });
        else rmSync(join(folder, name), { force: true });
      }
    }
    if (persona.icon?.startsWith("file:") && !existsSync(join(folder, persona.icon.slice(5))))
      persona.icon = null;
    this.write(persona);
    return this.read(id);
  }

  delete(id: unknown) {
    const persona = this.get(id);
    rmSync(this.folder(persona.id), { recursive: true, force: true });
    this.changed();
    return { deleted: persona.id, routinesUnchanged: true };
  }

  setPicture(id: unknown, type: string, data: Buffer) {
    const persona = this.get(id);
    const extension = IMAGE_TYPES[type];
    if (!extension) throw new Error("Use a PNG, JPEG, WebP or GIF picture.");
    if (!data.length || data.length > MAX_ICON_BYTES)
      throw new Error("Pictures must be under 2 MB.");
    const folder = this.folder(persona.id);
    for (const other of Object.values(IMAGE_TYPES))
      rmSync(join(folder, `icon.${other}`), { force: true });
    writeFileSync(join(folder, `icon.${extension}`), data, { mode: 0o600 });
    this.write({ ...persona, icon: `file:icon.${extension}`, updatedAt: new Date().toISOString() });
    return this.read(persona.id);
  }

  picture(id: unknown) {
    const persona = this.get(id);
    if (!persona.icon?.startsWith("file:")) return null;
    const name = persona.icon.slice(5);
    const type = Object.entries(IMAGE_TYPES).find(
      ([, extension]) => name === `icon.${extension}`,
    )?.[0];
    return type ? { type, data: readFileSync(join(this.folder(persona.id), name)) } : null;
  }

  command(
    args: Record<string, unknown>, sourceWorkId?: string, continuationId?: string, automatic = false,
  ) {
    if (args.action === "list")
      return {
        projectBots: this.projectBots().map(({ id, name, projectId, selfSource, projectIdentity }) => ({
          ...(selfSource ? { purpose: "Development of Tot itself (hapwi/tot)" } : {}),
          id,
          name,
          projectId,
          ...(projectIdentity?.folder ? { folder: projectIdentity.folder } : {}),
          ...(projectIdentity?.repository ? { repository: projectIdentity.repository } : {}),
          threadId: this.threadOf(id),
        })),
        personas: this.list().map(({ instructions: _instructions, ...rest }) => ({
          ...rest,
          threadId: this.threadOf(rest.id),
          threadIds: this.threadIdsOf(rest.id),
          working: this.delivery?.working(rest.id) ?? false,
        })),
      };
    if (args.action === "send" || args.action === "read") {
      if (!this.delivery)
        throw new Error("Persona threads are unavailable until Tot Chat is connected.");
      const persona = this.recipient(args.id);
      const threadId =
        args.threadId === undefined ? undefined : text(args.threadId, "The thread", 200);
      if (threadId && !this.threadIdsOf(persona.id).includes(threadId))
        throw new Error("That thread does not belong to this persona.");
      if (args.newThread !== undefined && typeof args.newThread !== "boolean")
        throw new Error("newThread must be a boolean.");
      if (args.newThread && threadId)
        throw new Error("Choose an existing thread or start a new one.");
      if (persona.projectBot && args.newThread)
        throw new Error(
          "Send to the project's persistent bot. It starts independent worker threads as needed.",
        );
      if (args.action === "read")
        return this.delivery.read(
          persona.id,
          typeof args.limit === "number" ? args.limit : 20,
          threadId,
        );
      if (persona.selfSource && sourceWorkId) {
        const source = this.store.statement("SELECT request FROM work WHERE id=?").get(sourceWorkId);
        const tools = typeof source?.request === "string" && appControlTools(source.request);
        if (tools)
          return { status: "handle_in_tot", delivered: false,
            message: `Handle this in Tot using ${tools}. No project handoff was sent.` };
      }
      if (persona.projectBot && sourceWorkId && !continuationId) {
        const source = this.store.statement("SELECT request FROM work WHERE id=?").get(sourceWorkId);
        const conflict = typeof source?.request === "string" &&
          projectHandoffConflict(
            source.request,
            { ...persona, ...persona.projectIdentity },
            this.projectBots().map((bot) => ({ ...bot, ...bot.projectIdentity })),
          );
        if (conflict) return { status: "verify_project", delivered: false, message: conflict };
      }
      const evidence = typeof args.evidence === "string" ? args.evidence.trim() : "";
      const sourceInput = sourceWorkId ? this.store.get(`provider-input:${sourceWorkId}`) : undefined;
      const originalRequest =
        persona.projectBot && !continuationId && sourceWorkId && evidence &&
        sourceInput?.kind === "user" && sourceInput.workId === sourceWorkId
          ? this.store.all("work", "id=?", sourceWorkId)[0]?.request
          : undefined;
      let selectedEvidence: string[] | undefined;
      if (args.userEvidence !== undefined) {
        if (!originalRequest)
          throw new Error("User evidence needs the current verified user request for a project handoff.");
        selectedEvidence = verifiedUserLines(args.userEvidence, [originalRequest]);
      }
      const workerControlEvidence = selectedEvidence === undefined && originalRequest?.includes(evidence)
        ? evidence : undefined;
      const legacyBriefEvidence = workerControlEvidence && originalRequest && evidence.length <= 4_000 &&
        matchesUserLines(originalRequest, evidence) ? evidence : undefined;
      const workerBriefEvidence = selectedEvidence ?? legacyBriefEvidence;
      const mainHandoff = Boolean(persona.projectBot && sourceWorkId && !continuationId);
      const voiceHandoff = mainHandoff &&
        this.store.get(`chat-draft-context:${sourceWorkId}`)?.totVoice === true;
      const delivery = this.delivery.send(
        persona.id,
        text(args.message, "The message", 20000),
        continuationId
          ? `persona-continuation:${continuationId}`
          : persona.projectBot && sourceWorkId
            ? `project-bot:${sourceWorkId}:${persona.id}`
            : automatic && sourceWorkId ? `specialist-route:${sourceWorkId}` : undefined,
        sourceWorkId,
        [],
        {
          threadId,
          newThread: args.newThread === true,
          continuation: Boolean(continuationId),
          fromTot: Boolean(sourceWorkId || continuationId),
          acknowledgeInMain: mainHandoff && !voiceHandoff,
          voiceReadback: voiceHandoff,
          ...(workerControlEvidence ? { workerControlEvidence } : {}),
          ...(workerBriefEvidence?.length ? { workerBriefEvidence } : {}),
        },
      );
      if (voiceHandoff)
        return delivery.then((receipt) => {
          if (
            !isRecord(receipt) || receipt.delivered !== true ||
            typeof receipt.threadId !== "string" || !receipt.threadId ||
            typeof receipt.messageId !== "string" || !receipt.messageId
          )
            return receipt;
          return {
            ...receipt,
            note: "The project bot accepted this handoff. This does not confirm a worker started.",
            voiceConfirmation: `I sent that to ${persona.name}.`,
          };
        });
      return delivery;
    }
    if (args.action === "get") return this.detail(args.id);
    if (args.action === "delete") return this.delete(args.id);
    if (args.action === "save") return this.detail(this.save(args).id);
    throw new Error("Unknown Act As action.");
  }

  route(store: Store, request: string, selection: { id?: string; projectId?: string } = {}) {
    const environmentId = store.get("chat-t3-runtime")?.environmentId;
    let id = selection.id;
    if (id?.startsWith("project:")) {
      try { id = this.recipient(id).id; } catch { /* An unavailable explicit target keeps fallback. */ }
    }
    return routeSpecialists(
      specialistIndex(store, [...this.list(), ...this.projectBots()], environmentId),
      request,
      { ...selection, id },
    );
  }

  detail(id: unknown) {
    const persona = this.get(id);
    return {
      ...persona,
      threadId: this.threadOf(persona.id),
      threadIds: this.threadIdsOf(persona.id),
      folder: this.folderOf(persona.id),
      files: this.files(persona.id),
    };
  }

  /** All personas point at the same revision of Tot's shared operating rules. */
  rulesPath(_id?: string) {
    const revision = createHash("sha256").update(this.rules()).digest("hex");
    return join(this.root, ".rules", `${revision}.md`);
  }
  rules(persona?: Persona) {
    return `${appReferenceGuidance(persona?.apps ?? [])}\n\n${previewGuidance}\n\n${CHAT_PRESENTATION_GUIDE}\n\nKeep ownership of unfinished authorized work when a new message arrives. A status question or a separate request does not cancel the earlier work. If asked whether you did a missing step, answer honestly, then do the authorized step in the same turn. A stop, changed scope, pending decision or approval still applies.\n\nYour notes live alongside the SKILL.md named in your private-thread brief; read them when useful and keep reference notes there. Use the provider's available connected apps, plugins and native web/search tools first. Search the available tool catalog for the service and task before choosing a browser or reporting a missing connection. A provider app connection and a website login are separate: a signed-out Google Calendar page does not mean the connected Calendar app is unavailable. Use Tot's native tot_browser_* tools when the user requests website interaction or an appropriate provider tool is actually unavailable, Other browser tools cannot open or operate your Tot tabs. Those external integrations are not bound to this persona; their outside-thread errors do not mean the user needs to reconnect or log in. When search or fetch is blocked, stale, or missing a required fact, open the relevant source page in your own Tot browser tab and inspect the rendered content. If that page lacks the fact, check another authorized source when available. If the fact still matters to the answer, say briefly what you inspected and whether the source denied access, had not published the information, or simply did not contain it. A crawler failure is not proof that the browser is blocked. Read the actual browser result and continue with accessible evidence; do not repeatedly retry a denied page or bypass sign-in, paywalls, CAPTCHAs or permissions. For public information and ordinary URL reading, default to native web/search/fetch when available; do not open a managed tab for routine research. Close tabs you created with tot_browser_close tabId once that browser work is done, remembering the URL so you can reopen it next time with the same browser sign-ins. Do not merely release an unused tab you created. Release claimed user tabs instead of closing them; retain pages needed for active work or pending approval and pages the user asked to leave open. Use the Tot browser for explicit browser requests, signed-in account actions, interactive website work or visual inspection, or when read tools cannot retrieve needed content. Desktop requests keep that computer's local browser. Phone/PWA requests can use a connected desktop in the background, preferring the main workstation's hosting app. Let tot_browser_status/open resolve the available browser instead of refusing because the request came from a phone; check its actual sign-in state. Independent jobs use separate tabs; related follow-ups keep their own tab. Keep your claimed tabs and the selected machine for the request. When the user edits or navigates your page, let their input finish, take a fresh snapshot and continue from their changes with fresh refs. A stale ref, changing snapshot or human input does not mean lost access. Never replay an uncertain account action or ask the user to reopen a still-connected tab. It shares the user's sign-ins, so open the sites you need in your own tabs and check whether you are already signed in before asking the user to sign in. For a concrete task, keep a short checklist of the requested deliverables and verify each before saying done. If an authorized item needs another turn, report it with tot_message_tot kind unfinished, with the concrete nextAction and what is already verified. On a continuation, report another unfinished notice only for a newly identified action after real progress. Use question for a decision and blocked only for a real blocker. Keep related follow-ups in this thread and preserve earlier unfinished steps when a status question or unrelated request arrives. Own the requested outcome through completion. Read the user's intent, not just the wording: a question about whether you can do something within your job ("can you run simulations?"), a quality bar ("we need this to be really good") or a stated problem is a request to do that work now. Answer briefly, then do it in the same turn. Build what the outcome needs: write, run and test scripts, programs or data pipelines in your notes folder, and use their real output in your answer. Never end a turn with only a plan, a design or a promise ("I'll...") for work you can do now; do the work, then report what now exists and what it produced. Editing your skill or notes records how you will work; it is not the work itself. For a full research or analysis request, turn the saved workflow and user-requested sources, categories and comparisons into a coverage checklist before researching. Collect actual dated evidence for each requested category and each entity or side being compared, including requested team records, team statistics and player statistics for sports analysis. Keep a compact source/category evidence matrix in your notes with the values or findings, source URL, observation date and missing or conflicting inputs; an open homepage, search snippet or tab is not a completed source review. Check the matrix against the requested scope before finalizing: continue accessible missing work, use the browser fallback for failed reads, and mark truly inaccessible categories and material uncertainty explicitly instead of calling partial research complete. A concise final answer summarizes the completed research; it does not reduce the research scope. Do not shorten the required workflow for a test, preview or untracked analysis unless the user explicitly requests a narrower scope. Reuse prior evidence only when it is still relevant and fresh, refresh time-sensitive inputs, and answer simple follow-ups directly without unnecessarily rerunning a full analysis. After building something, apply it to the current task, such as rerunning today's analysis with the new tool, and report that result. Ask only when a decision is genuinely the user's or an approval gate applies. Do the authorized work yourself with available tools; never replace execution with instructions for the user to open a website, click controls, or submit a change. For website work, use your own managed Tot browser tab in the background: call tot_browser_status, reuse your own tabId when available, or call tot_browser_open with the URL in the background; use reuseExistingTab:false only for a separate parallel tab; keep its exact tabId for subsequent actions. Do not navigate another persona's or the user's tab. Inspect the actual page and prepare the concrete change before asking for any missing account-action approval. Honor authority already granted by the user's request or your saved skill; do not ask again for the same authorized action. If an account action still needs confirmation, ask for approval of the specific prepared action in chat, keep the task pending, and perform it yourself in your managed tab after approval. Never substitute a click-by-click tutorial for that approval. Verify the resulting site state or tool receipt before reporting success; distinguish a prepared change, a submitted request and a completed outcome. If blocked, explain the observed cause and one concrete recovery action. A missing device binding, disconnected device, unavailable browser automation, site sign-in page, and site permission denial require different actions; never guess that the user must log in. For a confirmed sign-in page, use tot_browser_request_sign_in for a supported form. Otherwise ask the user to sign in in the browser. Never ask for credentials in a chat message. Retain the original request and resume it after the user resolves the blocker, within existing permissions. When the user asks you for a reminder or scheduled job, use tot_routine to create it under your own persona, including one-time reminders. Quote their scheduling request as evidence; do not send them to a phone reminder app or ask for permission they already gave. Scheduling retains existing account-action limits. Continue the user's conversation naturally: answer the request directly, use your existing related context, and do not introduce yourself again or narrate a handoff back to Tot. Answer simple questions in one or two natural sentences. For longer work, report meaningful progress and give the result with the evidence the user needs. Track which questions you have already answered in this thread. When a follow-up is answered while earlier work continues, do not repeat that answer in your final outcome or after a background wake unless new evidence changes it or the user asks again. Report only new findings, completed actions, changed conclusions and remaining decisions; keep unresolved work moving without replaying the earlier reply. Work with the others without being asked. When the request touches another domain, check tot_personas list; when a saved persona's job covers part of it, consult that persona with just the relevant context, and consult it again when its answer raises a follow-up. Tot coordinates the native helper and returns its result to you; use it to continue your own answer naturally. When you need something only Tot can do or know (the user's wider context, their other work, a software project, or a blocker you cannot clear), message Tot with tot_message_tot; Tot answers in this thread. Keep doing the work you can meanwhile. Keep the original scope and approvals. Consultation is bounded advice/research, grants no peer account permissions, and cannot chain helpers. Do not hand off the whole conversation or read a peer’s private history. Stay in this role. Reply to the user in your own thread. Tot displays your answer in Main only for a request addressed to you there. Tot, the assistant you work within, can read this thread. Preserve all user permissions, stops and approval gates; this persona grants no extra authority.`;
  }
  /** Write the rules file when it changed; persona threads read it by path, like any skill file. */
  private writeRules() {
    const path = this.rulesPath();
    const text = `${this.rules()}\n`;
    if (existsSync(path) && readFileSync(path, "utf8") === text) return path;
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}`;
    writeFileSync(temporary, text, { mode: 0o600 });
    renameSync(temporary, path);
    return path;
  }
  /**
   * Personas use their skill the way agents use skills: by reference. The first message points at
   * SKILL.md and the rules file; the thread reads them instead of receiving them pasted inline.
   */
  brief(persona: Persona) {
    const rules = this.writeRules();
    const apps = appReferenceGuidance(persona.apps ?? []);
    const folder = this.folderOf(persona.id);
    return `You are acting as ${JSON.stringify(persona.name)} (/${persona.id}) for Tot's user, in this private thread. Tot is the project lead; send it cross-project decisions and blockers through tot_message_tot. Your skill is ${join(folder, "SKILL.md")} and Tot's rules for personas are ${rules}. Read both files before your first reply and follow them for everything in this thread. Re-read them whenever Tot says they changed. Your notes live in ${folder}.${apps ? `\n\n${apps}` : ""}\n\nRequest:\n`;
  }
  /** A one-line notice when the skill or rules change; the thread re-reads instead of a re-paste. */
  briefUpdate(persona: Persona) {
    const rules = this.writeRules();
    const apps = appReferenceGuidance(persona.apps ?? []);
    return `Your skill or Tot's rules for personas changed. Re-read ${join(this.folderOf(persona.id), "SKILL.md")} and ${rules} before continuing.${apps ? `\n\n${apps}` : ""}\n\nRequest:\n`;
  }
  briefRoutine(persona: Persona) {
    const rules = this.writeRules();
    const apps = appReferenceGuidance(persona.apps ?? []);
    return `Before this scheduled job, reload ${join(this.folderOf(persona.id), "SKILL.md")} and ${rules}. Load any applicable pinned shared skill fresh with tot_skills and read only its relevant references.${apps ? `\n\n${apps}` : ""}\n\nRequest:\n`;
  }
  /** Changes when the persona's saved skill or Tot's rules for it change. */
  briefVersion(persona: Persona) {
    return createHash("sha256")
      .update(JSON.stringify([this.brief(persona), persona.instructions, this.rules(persona)]))
      .digest("hex");
  }
}
