type NamedPersona = { id: string; name: string };
type Invocation =
  | { type: "create" }
  | { type: "invoke"; id: string; command?: string }
  | { type: "ordinary" };
/** Slash selection is a conversation mode; named calls remain one-off requests. */
export function retainedPersonaSelection(invocation: Invocation, selected: string | null) {
  if (invocation.type === "invoke" && invocation.command) return invocation.id;
  return selected === "actas" || selected === "act-as" ? null : selected;
}
const words = (value: string) => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A leading /customize belongs to the main chat even while a persona is selected. */
export function customizeRequest(text: string): string | null {
  const command = /^\s*\/customize(?=\s|$)/i.exec(text);
  return command ? text.slice(command[0].length).trim() : null;
}

export function addressesTot(text: string) {
  return /^(?:(?:hey|hi|hello)\s+)?(?:dev\s+)?tot(?:\s*[:,]\s*|\s+|$)/i.test(text.trimStart());
}

export function namesRecipient(text: string, name: string) {
  const label = name.trim().split(/\s+/).map(escape).join("\\s+");
  if (!label) return false;
  const start = text.trimStart();
  // These are addresses and requests to involve a named specialist, not topic matching.
  const direct = new RegExp(
    `^(?:(?:hey|hi|hello)\\s+)?@?${label}(?=$|[^\\p{L}\\p{N}_-])`,
    "iu",
  ).exec(start);
  if (direct) {
    const rest = start.slice(direct[0].length);
    if (!rest || /^\s*[:,]/.test(rest)) return true;
    if (
      /^\s+/.test(rest) &&
      !/^\s+(?:is|was|has|had|does|did|can|could|would|will|should|seems|looks|needs|extension|plugin|settings|tools|persona)\b/i.test(
        rest,
      )
    )
      return true;
    // "Alex can you check this" addresses Alex; "Alex can use X?" asks Tot about Alex.
    if (/^\s+(?:can|could|would|will)\s+you\b/i.test(rest)) return true;
  }
  const request = start.replace(/^(?:(?:hey|hi|hello)\s+)?(?:dev\s+)?tot(?:\s*[:,]\s*|\s+)/i, "");
  const ask =
    "(?:(?:can|could|would|will)\\s+you\\s+)?(?:please\\s+)?(?:ask|tell|have|get|call|use|bring\\s+in|talk\\s+to|speak\\s+to|switch\\s+to)";
  return new RegExp(
    `^(?:${ask}\\s+@?${label}(?=$|[^\\p{L}\\p{N}_-])|i(?:\\s+want|\\s+would\\s+like|'d\\s+like)\\s+@?${label}\\s+to\\b)`,
    "iu",
  ).test(request);
}

/** Only explicit commands and exact addressed names select another persona. Ambiguous names
 * go to Tot for clarification instead of being forced through a previously selected persona. */
export function personaInvocation(
  text: string,
  list: readonly NamedPersona[],
  selected: string | null = null,
  replyingTo?: string | null,
): Invocation {
  if (customizeRequest(text) !== null) return { type: "ordinary" };
  const slash = /(?:^|\s)\/([a-z0-9-]+)\b/i.exec(text);
  const command = slash?.[1]?.toLowerCase();
  if (command) {
    if (text.slice(0, slash!.index).trim()) return { type: "ordinary" };
    if (["actas", "act-as"].includes(command)) return { type: "create" };
    return list.some((item) => item.id === command)
      ? { type: "invoke", id: command, command }
      : { type: "ordinary" };
  }
  const addressed = list.filter((item) => namesRecipient(text, item.name));
  if (addressed.length) {
    const longest = Math.max(...addressed.map((item) => item.name.trim().length));
    const exact = addressed.filter((item) => item.name.trim().length === longest);
    return exact.length === 1 ? { type: "invoke", id: exact[0].id } : { type: "ordinary" };
  }
  if (addressesTot(text)) return { type: "ordinary" };
  if (replyingTo !== undefined)
    return replyingTo ? { type: "invoke", id: replyingTo } : { type: "ordinary" };
  // A question mentioning a persona belongs to Tot's context-aware routing, not an old chip.
  if (
    list.some(
      (item) =>
        item.name.trim() &&
        new RegExp(
          `(?:^|[^\\p{L}\\p{N}_-])${item.name.trim().split(/\s+/).map(escape).join("\\s+")}(?=$|[^\\p{L}\\p{N}_-])`,
          "iu",
        ).test(text),
    )
  )
    return { type: "ordinary" };
  if (selected === "actas" || selected === "act-as") return { type: "create" };
  if (!selected || !list.some((item) => item.id === selected)) return { type: "ordinary" };
  const lead = words(text);
  const uncertainAddress = list.some((item) => {
    if (item.id === selected) return false;
    const name = words(item.name);
    // This never guesses the intended persona. It only declines a hidden sticky choice when
    // the opening looks like an address to a different two-to-four-word persona name.
    return (
      name.length >= 2 &&
      name.length <= 4 &&
      lead[name.length - 1] === name.at(-1) &&
      name.filter((part, index) => lead[index] === part).length >= name.length - 1
    );
  });
  return uncertainAddress ? { type: "ordinary" } : { type: "invoke", id: selected };
}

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
