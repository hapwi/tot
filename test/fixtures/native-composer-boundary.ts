import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Use the pinned, patched native handlers. The editor and dispatch are isolated stand-ins.
export function nativeComposerBoundary(
  root: string,
  patch = readFileSync(join(root, "vendor/tot-chat/web-client.patch"), "utf8"),
) {
  const archive = join(root, "vendor/tot-chat/upstream-web-source.tar.gz");
  const read = (name: string) =>
    execFileSync("tar", ["-xOzf", archive, `apps/web/src/components/chat/${name}`], {
      encoding: "utf8",
    });
  const directory = mkdtempSync(join(tmpdir(), "tot-composer-boundary-"));
  let source;
  try {
    const file = join(directory, "ChatComposer.tsx");
    writeFileSync(file, read("ChatComposer.tsx"));
    const section = patch
      .split(/(?=^--- a\/)/m)
      .find((part) => part.startsWith("--- a/apps/web/src/components/chat/ChatComposer.tsx\n"));
    if (!section) throw Error("Native composer patch not found.");
    execFileSync("patch", ["--batch", "--silent", file], { input: section });
    source = readFileSync(file, "utf8");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const form = source.slice(
    source.indexOf("    <form\n"),
    source.indexOf("      {...threadContextDropTargetProps()}") +
      "      {...threadContextDropTargetProps()}\n    >".length,
  );
  const collapse = source.slice(
    source.indexOf("  const scheduleComposerCollapseCheck ="),
    source.indexOf("\n\n  useEffect", source.indexOf("  const scheduleComposerCollapseCheck =")),
  );
  const scope = read("composerEventScope.ts")
    .replace(/^import .*;\n/m, "")
    .replace(
      /export function useComposerMenuProps\(\)[\s\S]*?(?=export function isInsideComposerFloatingLayer)/,
      "",
    );
  if (!form.startsWith("    <form") || !collapse.endsWith("  };"))
    throw Error("Native boundary extraction changed.");
  const siblingDock = source.indexOf("<TotAgentDock />") < source.indexOf("    <form\n");
  return `import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
${scope}
export function NativeComposerBoundary() {
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [, setIsComposerScrollCollapsed] = useState(false);
  const [sends, setSends] = useState(0);
  const [draft, setDraft] = useState(() => localStorage.getItem('fixture:native-draft') ?? 'Main draft');
  const [files, setFiles] = useState<string[]>([]);
  const composerFormRef = useRef<HTMLFormElement>(null), composerSurfaceRef = useRef<HTMLDivElement>(null);
  const composerBlurFrameRef = useRef<number | null>(null), mobileComposerExpandInFlightRef = useRef(false), windowRefocusInFlightRef = useRef(false);
  const isMobileViewport = matchMedia('(max-width: 767px)').matches;
  const isComposerResting = !isComposerFocused, composerControlsCollapsed = !isComposerFocused;
  const hideTotCompactControls = true;
  const composerEditorRef = useRef({ focusAtEnd: () => document.querySelector<HTMLElement>('[data-testid="composer-editor"]')?.focus() });
  const scheduleComposerFocus = () => requestAnimationFrame(() => composerEditorRef.current.focusAtEnd());
  const onTypingGuardFocus = () => {}, onTypingGuardBlur = () => {};
  const composerMentionDragHandlers = { onDragEnter() {}, onDragOver() {}, onDrop() {} };
  const onComposerMentionDragLeaveCapture = () => {}, threadContextDropTargetProps = () => ({});
  const submitComposerStable = event => { event.preventDefault(); setSends(value => value + 1); };
  ${collapse}
  const dock = <div data-tot-agent-slot />;
  return <>${siblingDock ? "{dock}" : ""}${form}
    ${siblingDock ? "" : "{dock}"}
    <div ref={composerSurfaceRef} data-fixture-composer data-focused={isComposerFocused} className="shrink-0 rounded-xl border bg-background p-3">
      <div data-testid="composer-editor" role="textbox" aria-label="Conversation composer" contentEditable suppressContentEditableWarning className="min-h-11 text-base" onInput={event => { const value = event.currentTarget.textContent ?? ''; setDraft(value); localStorage.setItem('fixture:native-draft', value); }} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.closest('form')?.requestSubmit(); } }}>{draft}</div>
      <label>Attach fixture file<input aria-label="Attach fixture file" type="file" onChange={event => setFiles([...event.target.files ?? []].map(file => file.name))} /></label>
      <output aria-label="Attachments">{files.join(', ')}</output>
      <button type="submit">Send main draft</button>
      <output aria-label="Main submissions">{sends}</output>
    </div>
  </form></>;
}`;
}
