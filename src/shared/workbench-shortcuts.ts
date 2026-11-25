export const workbenchActionKeys = {
  "toggle-workbench-size": "b",
  "toggle-browser-toolbar": "l",
  "toggle-browser-annotation": "a",
  "attach-browser-screenshot": "s",
} as const;

export type WorkbenchActionShortcut = keyof typeof workbenchActionKeys;

export function workbenchActionShortcut(input: {
  key: string;
  primary: boolean;
  shift: boolean;
  alt: boolean;
}): WorkbenchActionShortcut | undefined {
  if (!input.primary || !input.shift || input.alt) return;
  const key = input.key.toLowerCase();
  return (Object.keys(workbenchActionKeys) as WorkbenchActionShortcut[]).find(
    (action) => workbenchActionKeys[action] === key,
  );
}
