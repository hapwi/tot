import type { VoiceChat } from "./live-voice.ts";

const normalize = (text: string) =>
  text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();

/** Route ordinary current-activity questions straight to the host, not to another bot. */
export function liveWorkQuestion(text: string) {
  const question = normalize(text).replace(/^(?:(?:ok(?:ay)?|so|hey tot|tot|can you tell me) )+/u, "")
    .replace(/(?: right now| at the moment| now| please| in any(?: of the)? projects| across (?:all|my) projects)+$/u, "");
  return /^(?:what(?:'s| is) (?:running|working|being worked on|active|in flight|in progress)|what (?:are (?:you|we|the project bots|the workers)|is tot) working on|(?:is|are) (?:there )?any active (?:project )?(?:workers?|agents?|project bots?)|(?:is|are) (?:there )?(?:anything|something|any (?:work|(?:project )?workers?|agents?|tasks?|projects?|project bots?)) (?:still )?(?:running|active|working|in flight|in progress)|(?:do i have |do we have )?any(?:thing| (?:work|workers?|agents?|tasks?|project bots?)) (?:still )?(?:running|active|working|in flight|in progress))$/u.test(question);
}

export function liveWorkProject(text: string) {
  const question = normalize(text).replace(/^(?:(?:ok(?:ay)?|so|hey tot|tot|can you tell me) )+/u, "")
    .replace(/((?:right now|at the moment|now)) (?:like|i mean) what.*$/u, "$1");
  return question.match(/(?:^|\bso (?:can you tell me )?)what(?:'s| is) (?:being worked on|running|in flight|in progress) (?:in|on) (?:the )?(.+?) project(?: (?:right now|now|at the moment))?(?:$| like\b| i mean\b)/u)?.[1]
    ?? question.match(/^what(?:'s| is) (?:being worked on|running|in flight|in progress) (?:in|on) (?:the )?(.+?)(?: right now| at the moment| now)?$/u)?.[1]
    ?? question.match(/^(?:is there )?(?:anything|any work|any workers) (?:still )?running (?:in|on) (?:the )?(.+?)(?: project)?(?: right now| at the moment| now)?$/u)?.[1];
}

export function isWorkStatusQuestion(text: string) {
  return liveWorkQuestion(text) || Boolean(liveWorkProject(text));
}

export function directWorkStatus(chat: VoiceChat, text: string) {
  if (!chat.runningWork) return null;
  const global = liveWorkQuestion(text);
  const project = global ? undefined : liveWorkProject(text);
  if (!global && !project) return null;
  return chat.runningWork(project).catch(() =>
    "The host is reconnecting. I don’t have a current activity list yet.");
}
