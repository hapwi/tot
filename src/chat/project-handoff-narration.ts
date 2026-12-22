// Keep mixed replies visible. Only a reassurance about leaving the current
// version alone can accompany a routine dispatch announcement.
const dispatch = /^i(?:(?:'ll| will) (?:have|ask|message|send|pass|hand off)|(?:'ve| have)? (?:asked|messaged|sent|passed|handed off)) (?:this |it |the request )?(?:to )?(?:the )?/;
const reassurance = /\.\s+the [^.\n;]+ will (?:stay|remain) (?:in place|unchanged)(?: while you review [^.\n;]+)?\.$/;
const substantive = /[?!]|\b(?:but|however|blocked|failed|cannot|can't|couldn't|need you|found|verified|confirmed|unavailable)\b/;

export function projectHandoffNarration(text: string, name: string) {
  const body = text.trim().toLowerCase().replaceAll("’", "'");
  if (!dispatch.test(body) || substantive.test(body)) return false;
  const assigning = /^i(?:'ll| will) have /.test(body);
  const announcement = body.replace(dispatch, "").replace(reassurance, "");
  const recipient = name.toLowerCase();
  // Tot may refer to "taylor-0001" as "the Taylor project".
  return [recipient, recipient.replace(/-\d+$/, "")].some(target => {
    if (!target || !announcement.startsWith(target)) return false;
    const rest = announcement.slice(target.length).replace(/^ (?:project|bot|team)\b/, "");
    return assigning
      ? /^ [^.\n;]+\.?$/.test(rest)
      : /^(?: (?:to|for|about|with) [^.\n;]*)?\.?$/.test(rest);
  });
}
