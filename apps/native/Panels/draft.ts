export { personaInvocation, retainedPersonaSelection } from "../../../web/src/lib/persona-routing";
export { replyRecord } from "../../../web/src/lib/chat/reply-context";
import { withReplyLink } from "../../../web/src/lib/chat/reply-context";
import { withAppMentionLinks } from "../../../web/src/lib/chat/app-mentions";
import { withRoutineLinks } from "../../../web/src/lib/chat/routine-references";

export function messageText(text: string, records: unknown[]) {
  return withReplyLink(withAppMentionLinks(withRoutineLinks(text, records), records), records);
}
