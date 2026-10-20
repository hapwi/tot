import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nativeComposerBoundary } from "./native-composer-boundary.ts";

// Production components and the patched form/mobile-row handlers, with synthetic dispatch only.
export function nativeComposerComponents(root: string, source: string, patch: string | undefined) {
  const composer = readFileSync(
    join(source, "apps/web/src/components/chat/ChatComposer.tsx"),
    "utf8",
  );
  const mobileRow = composer.slice(
    composer.indexOf(
      '              <div className="flex items-center justify-between gap-2 px-3 py-2">',
      composer.indexOf("{showCollapsedMobilePromptRow ? ("),
    ),
    composer.indexOf(
      "\n            ) : null}",
      composer.indexOf("{showCollapsedMobilePromptRow ? ("),
    ),
  );
  const actions = mobileRow.slice(
    mobileRow.indexOf("                  <ComposerPrimaryActions"),
    mobileRow.indexOf("\n                </div>"),
  );
  const expand = composer.slice(
    composer.indexOf("  const expandMobileComposer ="),
    composer.indexOf("  const expandMobileComposerStable ="),
  );
  let boundary = nativeComposerBoundary(root, patch);
  boundary = boundary.replace(
    "import { useRef, useState }",
    "import { useEffect, useRef, useState }",
  );
  boundary = boundary.replace(
    "import { flushSync } from 'react-dom';",
    `import { flushSync } from 'react-dom';
import { ComposerPromptEditor } from '~/components/ComposerPromptEditor';
import { ComposerPrimaryActions } from '~/components/chat/ComposerPrimaryActions';
import { CompactComposerControlsMenu } from '~/components/chat/CompactComposerControlsMenu';
import { cn } from '~/lib/utils';
import { ComposerSurface } from '~/components/chat/ComposerSurface';
import { TooltipProvider } from '~/components/ui/tooltip';`,
  );
  boundary = boundary.replace(
    "  const composerEditorRef = useRef({ focusAtEnd: () => document.querySelector<HTMLElement>('[data-testid=\"composer-editor\"]')?.focus() });",
    "  const composerEditorRef = useRef(null);",
  );
  const start = boundary.indexOf("    <div ref={composerSurfaceRef} data-fixture-composer");
  const end = boundary.indexOf("\n  </form>", start);
  boundary =
    boundary.slice(0, start) +
    `
    <ComposerSurface.Shell><ComposerSurface.Main>
    <div ref={composerSurfaceRef} data-fixture-composer data-focused={isComposerFocused} data-chat-composer-surface="true" data-chat-composer-mobile-collapsed={isComposerCollapsedMobile ? 'true' : 'false'} className="rounded-3xl bg-card">
      {isComposerCollapsedMobile ? (${mobileRow}) : null}
      <div data-chat-composer-body="true" className={isComposerCollapsedMobile ? 'hidden' : 'relative px-3 pb-2 sm:px-4 pt-3.5 sm:pt-4'}>
        <ComposerPromptEditor editorRef={composerEditorRef} value={draft} cursor={draft.length} contextRecords={[]} skills={[]} disabled={false} placeholder="Ask Tot anything" ariaLabel="Conversation composer" onPaste={() => {}} onChange={value => { setDraft(value); localStorage.setItem('fixture:native-draft', value); }} onCommandKeyDown={(key, event) => { if (key !== 'Enter' || event.shiftKey || event.isComposing) return false; event.preventDefault(); composerFormRef.current?.requestSubmit(); return true; }} />
      </div>
      {!isComposerCollapsedMobile ? <div data-chat-composer-footer="true" className="flex min-w-0 items-center justify-between gap-2 px-3 pb-3 sm:px-4 sm:pb-4">
        <div data-chat-composer-footer-controls="true" className="flex min-w-0 items-center gap-1"><span className="text-xs">Synthetic model</span><CompactComposerControlsMenu interactionMode={interactionMode} runtimeMode={runtimeMode} runtimeModeOptions={[{mode:'approval-required', label:'Supervised'}, {mode:'full-access', label:'Full access'}]} showInteractionModeToggle onToggleInteractionMode={() => setInteractionMode(value => value === 'plan' ? 'default' : 'plan')} onRuntimeModeChange={setRuntimeMode} /></div>
        <div data-chat-composer-transition-actions="true">${actions}</div>
      </div> : null}
    </div></ComposerSurface.Main></ComposerSurface.Shell>
    <div className="sr-only"><output aria-label="Main submissions">{sends}</output><output aria-label="Synthetic stops">{stops}</output><output aria-label="Synthetic resumes">{resumes}</output></div>` +
    boundary.slice(end);
  boundary = boundary.replace(
    "  const dock =",
    `  const mobileComposerExpandFrameRef = useRef(null), mobileComposerExpandReleaseFrameRef = useRef(null);
  const [phase, setPhase] = useState('idle'), [canResume, setCanResume] = useState(false), [stops, setStops] = useState(0), [resumes, setResumes] = useState(0);
  const [interactionMode, setInteractionMode] = useState('default'), [runtimeMode, setRuntimeMode] = useState('approval-required');
  useEffect(() => { const change = event => { if (event.detail.phase) setPhase(event.detail.phase); setCanResume(event.detail.canResume === true); if (typeof event.detail.draft === 'string') setDraft(event.detail.draft); }; window.addEventListener('fixture:composer', change); return () => window.removeEventListener('fixture:composer', change); }, []);
  const [mobile, setMobile] = useState(isMobileViewport);
  useEffect(() => { const query = matchMedia('(max-width: 767px)'); const change = () => setMobile(query.matches); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }, []);
  const isComposerCollapsedMobile = mobile && !isComposerFocused;
  const activeThreadId = "tot-chat:synthetic";
  const activePendingProgress = null, isChoiceOnlyPendingQuestion = false, showProviderUnavailable = false, prompt = draft;
  const collapsedComposerImagePreviews = files.map(file => <span key={file}>{file}</span>);
  const canOperateThread = true, canInterrupt = phase === 'running', totActiveTurnDefault = 'steer', isCompacting = false, showPlanFollowUpPrompt = false, isSendBusy = false, sendDisabledReason = null, isConnecting = false, environmentUnavailable = null, noProviderAvailable = false, projectSelectionRequired = false, isPreparingWorktree = false;
  const composerSendState = { hasSendableContent: Boolean(draft.trim() || files.length) }, showResumeAction = canResume && !composerSendState.hasSendableContent, isEditingQueuedMessage = false;
  const props = { resumeCompactionTokens: null, keepFullHistory: false, onToggleKeepFullHistory() {} };
  const handleSubmitMessageStable = undefined, onResume = () => setResumes(value => value + 1), onPreviousActivePendingUserInputQuestion = () => {}, handleInterruptPrimaryActionStable = () => { setStops(value => value + 1); setPhase('idle'); }, handleImplementPlanInNewThreadPrimaryActionStable = () => {};
  ${expand}
  const expandMobileComposerStable = expandMobileComposer;
  const dock =`,
  );
  boundary = boundary
    .replace(
      "return <>{dock}",
      'return <TooltipProvider><div data-tot-composer-stack="true" className="flex min-h-0 flex-col">{dock}',
    )
    .replace("</form></>;", "</form></div></TooltipProvider>;");
  return boundary;
}
