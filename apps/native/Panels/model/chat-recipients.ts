export type ChatProject = { id: string; title: string };
export type ChatParticipant = { id: string; name: string };

/** Use the existing invisible Act As suffix so conversation text and replies stay readable. */
export function withChatRecipients(
  text: string,
  project: ChatProject | null,
  participants: readonly ChatParticipant[],
  answerAsTot = false,
) {
  const note = JSON.stringify({
    ...(project && { project: { id: project.id, title: project.title } }),
    ...(answerAsTot && { answerAs: "tot" }),
    ...(!answerAsTot &&
      participants.length && {
        participants: participants.map(({ id, name }) => ({ id, name })),
      }),
  }).replaceAll("<", "\\u003c");
  return `${text}\n\n<tot-act-as>${note}</tot-act-as>`;
}

/** An exact requested project ID; each consumer still checks its own project authorization. */
export function selectedChatProject(text: string | null | undefined): string | undefined {
  const note = /<tot-act-as>([^\n]{1,16000})<\/tot-act-as>\s*$/.exec(text ?? "");
  if (!note) return;
  try {
    const id: unknown = JSON.parse(note[1]!).project?.id;
    if (typeof id === "string" && id.length <= 512 && id.trim() === id && id) return id;
  } catch {
    // Text outside the structured composer note is ordinary chat.
  }
}
