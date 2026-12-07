const hostDate = /^(?:what(?:'s| is) (?:today's date|the (?:current )?date(?: today)?)|what (?:day|date) is (?:it(?: today)?|today)|(?:tell me|give me) (?:today's date|the current date))$/iu;
const hostDateTime = /^(?:what(?:'s| is) (?:the )?(?:current )?(?:date and time|time and date)(?: right now| now| today)?|(?:tell me|give me) (?:the )?(?:current )?date and time)$/iu;
const hostTime = /^(?:what(?:'s| is) (?:the (?:current )?time|the time right now)|what time is it(?: now| right now)?|(?:tell me|give me) the current time)$/iu;

export const hostTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function clockQuestion(text: string, hostZone: string) {
  let question = text.trim().replace(/’/gu, "'").replace(/[.!?]+$/u, "").replace(
    /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )+/iu, "",
  ).replace(/(?:,? please)$/iu, "");
  const zone = / in (UTC|[a-z_+-]+(?:\/[a-z0-9_+-]+)+)$/iu.exec(question);
  if (zone) question = question.slice(0, zone.index);
  const options: Intl.DateTimeFormatOptions | null = hostDateTime.test(question) ? { dateStyle: "full", timeStyle: "short" }
    : hostDate.test(question) ? { dateStyle: "full" }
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
  return `The Tot host clock read ${local} in ${timeZone} when sampled. The caller’s location and device time zone are unknown. Use a fresh host reading for the current date or time.`;
}
