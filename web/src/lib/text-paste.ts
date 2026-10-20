// Adapted from T3 Code packages/client-runtime/src/textPaste.ts (MIT, see vendor/t3/LICENSE),
// revision 9c161462c94f7d9d6d9169da5c841457cbadf213: the large-paste threshold, the
// paste-as-text shortcut and pasted-text file naming.
export const PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES = 32 * 1024;

const textEncoder = new TextEncoder();

export type PastedTextDisposition = "attachment" | "inline";

/** Cmd+Shift+V on macOS, Ctrl+Shift+V elsewhere: keep the next large paste inline. */
export function isPasteAsTextShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  macPlatform: boolean,
) {
  return (
    event.key.toLowerCase() === "v" &&
    event.shiftKey &&
    !event.altKey &&
    (macPlatform ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

/** Byte-based as well as length-based: character counts understate Unicode-heavy pastes. */
export function pastedTextDisposition(input: {
  text: string;
  canAttach: boolean;
  bypassAutoAttachment?: boolean;
  wouldExceedInputLimit?: boolean;
}): PastedTextDisposition {
  if (input.bypassAutoAttachment || !input.canAttach || input.text.length === 0) return "inline";
  return input.wouldExceedInputLimit ||
    input.text.length >= PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES ||
    textEncoder.encode(input.text).byteLength >= PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES
    ? "attachment"
    : "inline";
}

export function nextPastedTextFileName(existingNames: ReadonlyArray<string>) {
  const names = new Set(existingNames.map((name) => name.toLowerCase()));
  if (!names.has("pasted-text.txt")) return "pasted-text.txt";
  for (let sequence = 2; ; sequence += 1) {
    const candidate = `pasted-text-${sequence}.txt`;
    if (!names.has(candidate)) return candidate;
  }
}

export function wouldTextPasteExceedLimit(input: {
  valueLength: number;
  selection: { start: number; end: number };
  textLength: number;
  maxLength: number;
}) {
  const start = Math.max(0, Math.min(input.valueLength, input.selection.start));
  const end = Math.max(start, Math.min(input.valueLength, input.selection.end));
  return input.valueLength - (end - start) + input.textLength > input.maxLength;
}

export const isPastedTextName = (name: string) => /^pasted-text(-\d+)?\.txt$/i.test(name);
