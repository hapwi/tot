const skillName = /^[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*){0,2}$/;

export function totSkillSelector(value: unknown) {
  if (typeof value !== "string") return null;
  const name = value.trim().toLowerCase();
  if (name === "catchup" || name === "catch-up") return "hapstack:catch-up";
  if (name.length > 160) return null;
  return skillName.test(name) ? name : null;
}

/** Match an explicit Tot invocation, not a quoted name or a provider slash command. */
export function totSkillInvocation(text: string) {
  const input = text.trim();
  if (/^(?:\/?catch-?up|run catch-?up)(?:\s+#[1-9]\d*)?[.!]?$/i.test(input) ||
      /^(?:catch up|catch me up)[.!]?$/i.test(input)) return "hapstack:catch-up";
  if (/^\$[A-Z_]/.test(input)) return null;
  const command = /^(?:\/skill:|\$(?=[a-z])|(?:use|run) skill\s+)([^\s]+)(?:\s|$)/i.exec(input);
  return command ? totSkillSelector(command[1]) : null;
}

export function totSkillInvocationGuidance(selection: unknown) {
  const id = totSkillSelector(selection);
  return id ? `User explicitly requested a Tot skill. Before answering, call tot_skills with ${JSON.stringify({
    action: "invoke", id,
  })}. Use Tot’s managed pin for bundled skills. For other skills, search by name and use the matching project, personal or active provider skill. If only a native provider skill is available, use its native loader. A skill does not authorize repo writes, external actions, or permission changes.` : "";
}
