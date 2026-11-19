/** A question's answer as a client sent it: the legacy provider shape or Orchestrator's own. */
export type ClientAnswer = { answers: string[] } | string | string[];

/** The values a client chose for one question, in order, whichever shape it used. */
export const answerValues = (answer: ClientAnswer) =>
  typeof answer === "string" ? [answer] : Array.isArray(answer) ? answer : answer.answers;
