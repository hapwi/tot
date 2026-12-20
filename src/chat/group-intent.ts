import type { GroupMessage, GroupRoom } from "./group-rooms.ts";

export type GroupMember = { id: string; name: string; description?: string; projectBot?: boolean };
export type GroupClassifier = (messageId: string, context: string) => Promise<unknown>;
export type SpeakerChoice = string[] | "clarify" | "stop";

// Keep both the address and the last correction in a long post. This is only
// speaker selection. The recipient always receives the exact, complete post.
function excerpt(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit / 2) + " … " + text.slice(-limit / 2);
}

export async function chooseSpeakers(
  classify: GroupClassifier,
  room: GroupRoom,
  eligible: GroupMember[],
  previous: GroupMessage[],
  source: GroupMessage,
  projectExchange = false,
): Promise<SpeakerChoice | null> {
  const bot = source.author.kind === "bot";
  const names = new Map(eligible.map(m => [m.id, m.name]));
  const speaker = (m: GroupMessage) => m.author.kind === "bot" ? m.author.name : "User";
  const request = projectExchange && previous.find(m => m.id === source.requestId && m.author.kind === "user");
  const parent = projectExchange && previous.find(m => m.id === source.replyToId);
  const prior = projectExchange
    ? previous.filter(m => m.requestId === source.requestId).slice(-12)
    : previous.filter(m => m.author.kind !== "system").slice(-4);
  const context = JSON.stringify({
    ...(request && { projectExchange: {
      ownerRequest: excerpt(request.text, 1200),
      replyingTo: parent && parent.author.kind === "bot" ? excerpt(parent.text, 600) : undefined,
    } }),
    room: room.name, goal: room.goal,
    eligible: eligible.map((member, i) => ({
      key: "m" + i, name: member.name.slice(0, 80),
      role: member.projectBot ? "project" : member.id === "tot" ? "lead" : "persona",
      ownsRoomProject: member.id === room.projectBotId,
      description: member.description?.slice(0, 140),
    })),
    prior: prior.map(m => ({
      by: speaker(m), text: excerpt(m.text, projectExchange ? 360 : 180),
      to: m.addressed?.flatMap(id => names.get(id) ?? []),
    })),
    latest: { by: speaker(source), bot, text: excerpt(source.text, 1800) },
  });
  if (context.length > 12_000) return null;
  const result = await classify(source.id, context);
  if (result == null) return null;
  const invalid = bot ? [] : "clarify";
  if (!result || typeof result !== "object" || !("intent" in result) ||
      !("recipients" in result) || !Array.isArray(result.recipients)) return invalid;
  if (result.intent !== "answer") {
    if (result.recipients.length) return invalid;
    if (result.intent === "quiet") return [];
    if (result.intent === "stop" || result.intent === "clarify") return bot ? [] : result.intent;
    return invalid;
  }
  // Never accept generated names, message text, project IDs or non-members.
  const keys = new Map(eligible.map((m, i) => ["m" + i, m.id]));
  if (!result.recipients.length || result.recipients.length > eligible.length) return invalid;
  const ids = new Set<string>();
  for (const key of result.recipients) {
    const id = keys.get(key);
    if (!id) return invalid;
    ids.add(id);
  }
  return [...ids];
}
