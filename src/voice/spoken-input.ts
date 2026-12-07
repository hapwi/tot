const nonSpeech = /\[[^\[\]\r\n]*(?:\]|$)|\((?:sigh(?:s|ing)?|coughs?|coughing|background noise|noise|music|laughs?|laughter|inaudible|silence)\)/giu;
const BACKCHANNEL =
  /^(?:m{2,}|m+-?h+m+|m+ ?h+m+|uh-?huh|okay|ok|sure|right|yeah|yep|yes|got it|i see|go on|go ahead|alright|all right|mhm|i'm listening|take your time|no rush|hmm+)$/;

export const spokenInput = (text: string) => text.replace(nonSpeech, " ");

export const normalized = (text: string) =>
  text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();

export function backchannel(text: string) {
  const words = normalized(text);
  return !words || BACKCHANNEL.test(words);
}

export function bargeWords(words: string) {
  return !backchannel(words) && (words.includes(" ") || words === "stop" || words === "wait");
}

export function matchesPlayback(words: string, playback: string) {
  return Boolean(words) && ` ${normalized(playback)} `.includes(` ${words} `);
}
