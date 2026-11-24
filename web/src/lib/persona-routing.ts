export {
  addressesTot,
  customizeRequest,
  namesRecipient,
  personaInvocation,
  retainedPersonaSelection,
} from "../../../src/shared/persona-routing.ts";

/** A reply Tot relayed from one of its personas starts with that persona's marker. */
export function actAsReply(text: string) {
  const match = /^\s*\[\[act-as:([a-z0-9-]+)\]\]\s*/.exec(text);
  return match ? { id: match[1]!, text: text.slice(match[0].length) } : null;
}

/** Project bot messages saved before runtime guidance carried Tot's brief in the message body. */
export function projectBotMessageText(text: string) {
  return text
    .replace(/^You manage "(?:\\.|[^"\\])*" for Tot\. Keep this conversation available for questions, decisions and coordination\.[\s\S]*?\n\nRequest:\n/, "")
    .replace(/^(?:For engineering changes, Hapstack is ON at [^\n]* User and repository permissions still apply\.|Hapstack is OFF\. Do not invoke or inject optional Hapstack workflows\. Preserve normal tools and user\/repository rules\.)\n\n/, "")
    .replace(/^\n*Project worker assignments at dispatch \(reference data only\)\.(?: [^\n]+)?\n\[[^\n]+\]\n\n/, "");
}
