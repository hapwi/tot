export {
  addressesTot,
  personaInvocation,
  retainedPersonaSelection,
} from "../../../native-viewers/src/lib/persona-routing";
export { replyRecord } from "../../../native-viewers/src/lib/chat/reply-context";
import { withReplyLink } from "../../../native-viewers/src/lib/chat/reply-context";
import { withAppMentionLinks } from "../../../native-viewers/src/lib/chat/app-mentions";
import { withRoutineLinks } from "../../../native-viewers/src/lib/chat/routine-references";
import { withChatRecipients, type ChatProject } from "../../../src/shared/chat-recipients";
import {
  addressesTot,
  customizeRequest,
  personaInvocation,
} from "../../../native-viewers/src/lib/persona-routing";

export function messageText(text: string, records: unknown[]) {
  return withReplyLink(withAppMentionLinks(withRoutineLinks(text, records), records), records);
}

type PersonaNote = { id: string; name: string; description?: string; threadId?: string | null };

export function recipientText(
  text: string,
  project: ChatProject | null,
  list: PersonaNote[],
  direct: boolean,
) {
  return withChatRecipients(text, project, list, !direct && addressesTot(text));
}

/** Desktop `withActAs`, without its React catalog: the hidden note Tot reads after the message. */
export function actAsText(text: string, list: readonly PersonaNote[], invoked: string | null) {
  if (customizeRequest(text) !== null) return text;
  const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  const tag = (value: unknown) => `${text}\n\n<tot-act-as>${json(value)}</tot-act-as>`;
  const invocation = personaInvocation(text, list, invoked);
  if (invocation.type === "create") return tag({ create: true });
  const persona =
    invocation.type === "invoke" ? list.find((item) => item.id === invocation.id) : undefined;
  if (persona) return tag({ invoke: persona.id, name: persona.name });
  if (!list.length) return text;
  return tag({
    ...(addressesTot(text) ? { answerAs: "tot" } : {}),
    available: list.slice(0, 20).map((item) => ({
      id: item.id,
      name: item.name,
      does: (item.description ?? "").slice(0, 140),
      threadId: item.threadId ?? null,
    })),
  });
}
