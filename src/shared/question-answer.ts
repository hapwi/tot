const answerPrefix = "async-answer:";

export function asyncAnswerRequestId(messageId: string | null | undefined) {
  return messageId?.startsWith(answerPrefix) ? messageId.slice(answerPrefix.length) : undefined;
}

export function questionAnswerPairs(
  text: string,
  questions: readonly { id: string; question: string }[] | undefined,
  answers: Readonly<Record<string, unknown>> | null | undefined,
) {
  const pairs = questions?.flatMap(({ id, question }) => {
    const answer = answers?.[id];
    return typeof answer === "string" && answer.trim() ? [{ question, answer: answer.trim() }] : [];
  });
  return pairs?.length && pairs.map(({ question, answer }) => `${question}\n${answer}`).join("\n\n") === text
    ? pairs
    : undefined;
}
