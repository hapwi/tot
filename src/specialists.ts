import type { Store } from "./store.ts";
import type { McpTool } from "./shared/worker-mcp.ts";
import { isRecord } from "./shared/json.ts";
import { registeredActAs } from "./act-as.ts";

export interface Specialist {
  id: string;
  name: string;
  job: string;
  antiJobs: string;
  voice: string;
  wake: "on-demand" | "routine" | "both";
  routineIds: string[];
}
const key = "tot-specialists";
const string = { type: "string" };
export const specialistTools = [
  {
    name: "tot_specialists",
    description:
      "Optional saved roles, only when the user explicitly requests a reusable specialist. Normal background delegation needs no profile; use delegate_task directly. Each has one job, anti-jobs, voice and wake policy. list/get read saved profiles; save replaces the complete profile at a stable id and returns its persisted readback; delete removes only the profile, never running tasks or routines. Changes need exact current user evidence. Use only for real requested jobs. Wake routines must already exist through tot_routine with separate scheduling authority; routineIds binds their future runs to this specialist. Pass specialistId on delegate_task for Tot-native research/browser work or supported worker thread dispatch for project work. Profiles grant no permissions and never select a model or override task ownership.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { enum: ["list", "get", "save", "delete"] },
        id: string,
        evidence: string,
        name: string,
        job: string,
        antiJobs: string,
        voice: string,
        wake: { enum: ["on-demand", "routine", "both"] },
        routineIds: { type: "array", items: string, maxItems: 20 },
      },
    },
  },
];

export const specialists = (store: Pick<Store, "get">) => store.get<Specialist[]>(key, []) ?? [];
export function specialist(store: Pick<Store, "get">, id: unknown) {
  const profile = specialists(store).find((item) => item.id === id);
  if (!profile) throw new Error("Choose an existing Tot specialist id.");
  return profile;
}
function text(input: unknown, name: string, max: number) {
  if (typeof input !== "string" || !input.trim() || input.trim().length > max)
    throw new Error(`${name} must contain 1–${max} characters.`);
  return input.trim();
}
export function specialistCommand(store: Store, args: Record<string, unknown>) {
  const profiles = specialists(store);
  if (args.action === "list") return { specialists: profiles };
  if (args.action === "get") return specialist(store, args.id);
  const id = text(args.id, "id", 64);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("Use a short lowercase specialist id.");
  if (args.action === "delete") {
    specialist(store, id);
    store.set(
      key,
      profiles.filter((item) => item.id !== id),
    );
    return { deleted: id, routinesUnchanged: true };
  }
  if (args.action !== "save") throw new Error("Unknown specialist action.");
  if (!profiles.some((item) => item.id === id) && profiles.length >= 50)
    throw new Error("Tot supports up to 50 saved specialists.");
  if (!["on-demand", "routine", "both"].includes(String(args.wake)))
    throw new Error("Choose on-demand, routine or both.");
  const routineIds = args.routineIds ?? [];
  if (
    !Array.isArray(routineIds) ||
    routineIds.length > 20 ||
    routineIds.some((id) => typeof id !== "string")
  )
    throw new Error("Choose up to 20 existing Tot routines.");
  if (args.wake === "on-demand" ? routineIds.length !== 0 : routineIds.length === 0)
    throw new Error("Routine wake policies need existing routineIds; on-demand needs none.");
  for (const routineId of routineIds) {
    const row = store.statement("SELECT value FROM tot_routines WHERE id=?").get(routineId);
    if (!row || JSON.parse(String(row.value)).deletedAt)
      throw new Error("Create the authorized Tot routine first, then bind its id.");
    if (profiles.some((item) => item.id !== id && item.routineIds.includes(routineId)))
      throw new Error("This routine already belongs to another specialist.");
  }
  const profile: Specialist = {
    id,
    name: text(args.name, "name", 60),
    job: text(args.job, "one job", 500),
    antiJobs: text(args.antiJobs, "anti-jobs", 1000),
    voice: text(args.voice, "voice", 160),
    wake: args.wake as Specialist["wake"],
    routineIds: [...new Set(routineIds)],
  };
  store.set(key, [...profiles.filter((item) => item.id !== id), profile]);
  return specialist(store, id);
}

export function specialistBrief(profile: Specialist) {
  return `Specialist ${JSON.stringify(profile.name)} (${profile.id}). One job: ${profile.job}\nAnti-jobs: ${profile.antiJobs}\nVoice: ${profile.voice}\nWake: ${profile.wake}. Stay quiet when there is nothing to report. Work only on the bounded assignment below; report results, evidence and blockers to Tot. Preserve all user permissions, stops and approval gates. This profile grants no extra authority. Use your own native browser tabs for web work. Repository work requires the assigned project workspace; return adjacent work to Tot.\n\nAssignment:\n`;
}
const dispatchFields: Record<string, string> = {
  delegate_task: "task",
  t3_thread_launch: "message",
  t3_thread_send: "message",
};
export function withSpecialist(tool: McpTool): McpTool {
  if (!dispatchFields[tool.name]) return tool;
  const properties = isRecord(tool.inputSchema?.properties) ? tool.inputSchema.properties : {};
  return {
    ...tool,
    inputSchema: {
      type: "object",
      ...tool.inputSchema,
      properties: {
        ...properties,
        specialistId: {
          type: "string",
          description:
            "Existing legacy role id for a saved routine. Ordinary background tasks omit this. Preserves native target, options and ownership.",
        },
        actAsId: {
          type: "string",
          description:
            "Act As persona /command to run this as, in its own private thread. Only when the user invoked that persona.",
        },
      },
    },
  };
}
export function applySpecialist(store: Store, name: string, args: Record<string, unknown>) {
  if (args.actAsId !== undefined) {
    const field = dispatchFields[name];
    const actAs = registeredActAs();
    if (!field || typeof args[field] !== "string" || !actAs)
      throw new Error("This tool cannot run an Act As persona.");
    args[field] = actAs.brief(actAs.get(args.actAsId)) + args[field];
    delete args.actAsId;
  }
  if (args.specialistId === undefined) return;
  const field = dispatchFields[name];
  if (!field || typeof args[field] !== "string")
    throw new Error("This tool cannot dispatch a specialist.");
  const profile = specialist(store, args.specialistId);
  args[field] = specialistBrief(profile) + args[field];
  delete args.specialistId;
}

export function specialistRoutinePrompt(store: Store, routineId: string, prompt: string) {
  const profile = specialists(store).find((item) => item.routineIds.includes(routineId));
  return profile
    ? `Use saved specialist ${JSON.stringify(profile.id)} for this routine. Delegate its bounded job and report the result here; do not create another routine.\n${specialistBrief(profile)}${prompt}`
    : prompt;
}
