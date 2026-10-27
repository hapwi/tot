/** Mobile Return always edits the message, including with a connected hardware keyboard. */
export function composerEnterSubmits(
  event: {
    key: string;
    shiftKey: boolean;
    isComposing?: boolean;
    keyCode?: number;
    repeat?: boolean;
  },
  mobile: boolean,
) {
  return (
    !mobile &&
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.repeat
  );
}
