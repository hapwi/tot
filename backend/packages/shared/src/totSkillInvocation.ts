const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const qualified = /^(hapstack|builtin|shared):([a-z0-9]+(?:-[a-z0-9]+)*)$/;

export function totSkillSelector(value: unknown) {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  if (name === "catchup" || name === "catch-up") return "hapstack:catch-up";
  if (name.length > 80) return null;
  return qualified.test(name) || skillName.test(name) ? name : null;
}

/** Match an explicit Tot invocation, not a quoted name or a provider slash command. */
export function totSkillInvocation(text: string) {
  const input = text.trim();
  if (/^(?:\/?catch-?up|run catch-?up)(?:\s+#[1-9]\d*)?[.!]?$/i.test(input) ||
      /^(?:catch up|catch me up)[.!]?$/i.test(input)) return "hapstack:catch-up";
  const command = /^(?:\/skill:|\$(?=hapstack:|builtin:|shared:)|(?:use|run) skill\s+)([^\s]+)[ \t]*$/i.exec(input);
  return command ? totSkillSelector(command[1]) : null;
}

export function totSkillInvocationGuidance(selection: unknown) {
  const id = totSkillSelector(selection);
  return id ? `User explicitly requested a Tot skill. Before answering, call tot_skills with ${JSON.stringify({
    action: "invoke", id,
  })}. Load it from the accepted local pin, not from the web or a provider's global skill folders. If unavailable, say why. A skill does not authorize repo writes, external actions, or permission changes.` : "";
}
