import { appControlTools } from "../chat/specialist-routing.ts";

export type SpokenProjectRequest =
  | { kind: "inventory" }
  | { kind: "handoff"; name: string };

export function isProjectInventoryQuestion(text: string) {
  return /^(?:please |can you |could you )?(?:(?:what|which) projects (?:do (?:i|you|we) have|are (?:registered|in channels|connected|available))|(?:list|show me|name) (?:my|our|the|all(?: (?:my|the))?) projects)(?: please)?[.!?]*$/iu.test(text.trim());
}

export function spokenProjectRequest(text: string): SpokenProjectRequest | null {
  if (isProjectInventoryQuestion(text)) return { kind: "inventory" };
  const plain = text.trim().replace(/[’‘]/g, "'").replace(/[.!?]+$/u, "");
  const match = /^(?:please |can you |could you )?(?:ask|tell) ([^,.!?:;"”]+?) to (.+)$/iu.exec(plain)
    ?? /^(?:please |can you |could you )?(?:send (?:a )?message to|message) ([^,.!?:;"”]+?)(?::\s*| saying )(.+)$/iu.exec(plain);
  if (!match || appControlTools(text)) return null;
  const [, name, request] = match;
  // References and second instructions need Main Tot's conversation, not a bare project message.
  if (/\b(?:this|that|it) (?:one|again|instead|too|as well)\b|\b(?:same (?:thing|request)|what (?:we|i) (?:discussed|said)|(?:follow up|carry on|continue|resume) (?:on|with)|(?:if|unless|before|after)\b|and (?:then |also )?(?:ask|tell|message|send|don't|do not)\b)/iu.test(request!))
    return null;
  return { kind: "handoff", name: name!.trim() };
}

export const spokenProjectName = (name: string) =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const mainTarget = "(?:the )?main(?: tot)?(?: chat| bot)?";
const mainAction = new RegExp(`^(?:(?:ask|tell) ${mainTarget} to .+|(?:send|hand|pass|delegate) .+ to ${mainTarget}|(?:read|check|look in) ${mainTarget})$`, "iu");
const mainReference = new RegExp(`\\b(?:send|hand|pass|delegate) (?:it|that|this) to ${mainTarget}[.!?]*$`, "iu");

export function spokenMainRequest(text: string): "main" | "display" | null {
  const request = text.trim().replace(/[.!?]+$/u, "").replace(
    /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would|will) you )+/iu, "",
  );
  if (mainAction.test(request)) return "main";
  const display = /^(?:show(?: me)?|put|post|drop|display) (.+?) (?:in|into) (?:the )?(?:main )?(?:tot )?chat(?: please)?$/iu.exec(request);
  if (!display) return null;
  return /^(?:it|(?:that|this)(?: (?:answer|result|reply|summary|forecast|weather)(?: card)?)?|the (?:answer|results?|reply|forecast|weather(?: card)?))$/iu.test(display[1]!)
    ? "display" : "main";
}

export const referencesCallTopic = (text: string) => mainReference.test(text.trim());

/** A follow-up that points at the previous exchange, without naming a new subject. */
export function needsVoiceCallContext(text: string) {
  if (referencesCallTopic(text)) return false;
  return /\b(?:that|this|it|again|the same)\b/iu.test(text);
}
