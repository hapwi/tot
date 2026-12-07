const hostDate =
  /^(?:(?:do you (?:happen to )?know )?(?:what(?:'s| is) (?:today's date|the (?:current )?date(?: today)?|today)|what (?:day|date) (?:is it|it is|is today|today is)(?: today)?|what today's date is|today's date|the (?:current )?date(?: today)?)|(?:tell me|give me) (?:today's date|the (?:current )?date(?: today)?))$/iu;
const hostDateTime =
  /^(?:(?:do you (?:happen to )?know )?(?:what(?:'s| is) (?:the )?(?:current )?(?:date and time|time and date)(?: right now| now| today)?|what (?:the )?(?:current )?(?:date and time|time and date) is(?: right now| now| today)?|(?:the )?(?:current )?(?:date and time|time and date)(?: right now| now| today)?)|(?:tell me|give me) (?:the )?(?:current )?(?:date and time|time and date))$/iu;
const hostTime =
  /^(?:(?:do you (?:happen to )?know )?(?:what(?:'s| is) (?:the (?:current )?time(?: right now| now)?|the time right now)|what time (?:is it|it is)(?: now| right now)?|the (?:current )?time(?: right now| now)?)|(?:tell me|give me) (?:the )?(?:current )?time)$/iu;

export const hostTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function formatHostClock(
  now: number,
  hostZone: string,
  options: Intl.DateTimeFormatOptions,
  requestedZone?: string,
) {
  const zone = requestedZone?.trim() || undefined;
  const formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone ?? hostZone });
  const resolved = formatter.resolvedOptions().timeZone;
  return `It’s ${formatter.format(now)} in ${zone ? resolved : `the Tot host’s time zone, ${resolved}`}.`;
}

export function clockQuestion(text: string, hostZone: string) {
  let question = text.trim().replace(/[’‘]/gu, "'").replace(/[.!?]+$/u, "").replace(
    /^(?:(?:okay|hey|so|please|tot)[, ]+|(?:can|could|would) you )+/iu, "",
  ).replace(/(?:,? please)$/iu, "");
  const zone = / in (UTC|[a-z_+-]+(?:\/[a-z0-9_+-]+)+)$/iu.exec(question);
  if (zone) question = question.slice(0, zone.index);
  const options: Intl.DateTimeFormatOptions | null = hostDateTime.test(question) ? { dateStyle: "full", timeStyle: "short" }
    : hostDate.test(question) ? { dateStyle: "full" }
    : hostTime.test(question) ? { timeStyle: "short" } : null;
  if (!options) return null;
  try {
    // Validate the zone eagerly so invalid IANA names never match the direct clock route.
    formatHostClock(0, hostZone, options, zone?.[1]);
    return (now: number) => formatHostClock(now, hostZone, options, zone?.[1]);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function clockContext(now: number, timeZone: string) {
  const local = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "long", timeZone }).format(now);
  return `The Tot host clock read ${local} in ${timeZone} when sampled. The caller’s location and device time zone are unknown. Use a fresh host reading for the current date or time.`;
}
