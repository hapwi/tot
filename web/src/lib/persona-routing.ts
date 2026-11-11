type NamedPersona = { id: string; name: string };
type Invocation = { type: "create" } | { type: "invoke"; id: string; command?: string } | { type: "ordinary" };
const words = (value: string) => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** Only explicit commands and exact addressed names select another persona. Ambiguous names
 * go to Tot for clarification instead of being forced through a previously selected persona. */
export function personaInvocation(text: string, list: readonly NamedPersona[], selected: string | null = null): Invocation {
  const command = /(?:^|\s)\/([a-z0-9-]+)\b/i.exec(text)?.[1]?.toLowerCase();
  if (command) {
    if (["actas", "act-as"].includes(command)) return { type: "create" };
    return list.some(item => item.id === command) ? { type: "invoke", id: command, command } : { type: "ordinary" };
  }
  const start = text.trimStart().toLowerCase();
  const addressed = list.filter(item => {
    const name = item.name.trim().toLowerCase();
    if (!name || !start.startsWith(name)) return false;
    const rest = start.slice(name.length);
    return !rest || /^[,:]/.test(rest) || (name.includes(" ") && /^\s/.test(rest));
  });
  if (addressed.length) {
    const longest = Math.max(...addressed.map(item => item.name.trim().length));
    const exact = addressed.filter(item => item.name.trim().length === longest);
    return exact.length === 1 ? { type: "invoke", id: exact[0].id } : { type: "ordinary" };
  }
  if (selected === "actas" || selected === "act-as") return { type: "create" };
  if (!selected || !list.some(item => item.id === selected)) return { type: "ordinary" };
  const lead = words(text);
  const uncertainAddress = list.some(item => {
    if (item.id === selected) return false;
    const name = words(item.name);
    // This never guesses the intended persona. It only declines a hidden sticky choice when
    // the opening looks like an address to a different two-to-four-word persona name.
    return name.length >= 2 && name.length <= 4 && lead[name.length - 1] === name.at(-1) &&
      name.filter((part, index) => lead[index] === part).length >= name.length - 1;
  });
  return uncertainAddress ? { type: "ordinary" } : { type: "invoke", id: selected };
}
