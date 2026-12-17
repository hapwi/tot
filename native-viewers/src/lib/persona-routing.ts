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

export { legacyProjectBotMessageText as projectBotMessageText } from "../../../backend/packages/shared/src/totProjectMessage.ts";
