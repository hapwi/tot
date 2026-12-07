const hostDate = /^(?:what(?:'s| is) (?:today's date|the (?:current )?date(?: today)?)|what (?:day|date) is (?:it(?: today)?|today)|(?:tell me|give me) (?:today's date|the current date))$/iu;
const hostTime = /^(?:what(?:'s| is) (?:the (?:current )?time|the time right now)|what time is it(?: now| right now)?|(?:tell me|give me) the current time)$/iu;

export const hostTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function clockQuestion(text: string, hostZone: string) {
  let question = text.trim().replace(/’/gu, "'").replace(/[.!?]+$/u, "").replace(
    /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )+/iu, "",
  ).replace(/(?:,? please)$/iu, "");
  const zone = / in (UTC|[a-z_+-]+(?:\/[a-z0-9_+-]+)+)$/iu.exec(question);
  if (zone) question = question.slice(0, zone.index);
  const options: Intl.DateTimeFormatOptions | null = hostDate.test(question) ? { dateStyle: "full" }
    : hostTime.test(question) ? { timeStyle: "short" } : null;
  if (!options) return null;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone?.[1] ?? hostZone });
    const timeZone = formatter.resolvedOptions().timeZone;
    return (now: number) => `It’s ${formatter.format(now)} in ${zone ? timeZone : `the Tot host’s time zone, ${timeZone}`}.`;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function clockContext(now: number, timeZone: string) {
  const local = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "long", timeZone }).format(now);
  return `At session start the Tot host clock read ${local} in ${timeZone}. This is not the caller’s device time zone. This snapshot can go stale. Use client delegation for a fresh date or time.`;
}
