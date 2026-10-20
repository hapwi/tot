// Answer resolution and selection follow T3 Code's pendingUserInput.ts (MIT,
// Copyright 2026 T3 Tools Inc.). Provider values, including whitespace, are identities.
import type { InputQuestion } from "./api";

export type QuestionDraft = {
  selectedOptionValues?: string[];
  customAnswer?: string;
  combineWithSelection?: boolean;
};
export type QuestionDrafts = Record<string, QuestionDraft>;
export function resolveAnswer(
  question: InputQuestion,
  draft?: QuestionDraft,
): string | string[] | null {
  const custom =
    question.allowCustomAnswer === false
      ? null
      : question.initialAnswer !== undefined
        ? (draft?.customAnswer ?? null)
        : draft?.customAnswer?.trim() || null;
  const selected = [...new Set(draft?.selectedOptionValues ?? [])].filter((value) =>
    question.options.some((option) => (option.value ?? option.label) === value),
  );
  if (custom !== null && custom.length > 0) {
    const answer =
      draft?.combineWithSelection && selected.length
        ? `${selected.join("\n")}\n\n${custom}`
        : custom;
    return answer.length <= 24000 ? answer : null;
  }
  if (question.multiSelect) return selected.length ? selected : custom;
  return selected[0] ?? custom;
}
export function selectOption(
  question: InputQuestion,
  draft: QuestionDraft | undefined,
  value: string,
): QuestionDraft {
  const selected = draft?.selectedOptionValues ?? [];
  return {
    customAnswer: draft?.combineWithSelection ? draft.customAnswer : "",
    combineWithSelection: draft?.combineWithSelection,
    selectedOptionValues: question.multiSelect
      ? selected.includes(value)
        ? selected.filter((v) => v !== value)
        : [...selected, value]
      : [value],
  };
}
export function buildAnswers(questions: InputQuestion[], drafts: QuestionDrafts) {
  const answers: Record<string, string | string[]> = Object.create(null);
  for (const q of questions) {
    const answer = resolveAnswer(q, drafts[q.id]);
    if (answer === null) {
      if (q.required === false) continue;
      return null;
    }
    answers[q.id] = answer;
  }
  return answers;
}
