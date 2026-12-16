import { keyedEntries } from "@/lib/keyed-entries";
import {
  addressesTot,
  customizeRequest,
  personaInvocation,
  retainedPersonaSelection,
} from "@/lib/persona-routing";
import { canSendChatMessage } from "@/lib/chat/thread";
import { useDiscoveryProjects, useStoreSelector } from "@/state/selectors";
import { SendRecovery } from "./send-recovery";
import { ComposerDropTarget, useComposerDropTarget } from "@/components/composer-drop-target";
import {
  useContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useDirectChat, useDirectChatSelector } from "./chat-context";
import { shallowEqual } from "@/state/share";
import {
  activeChatRun,
  foregroundChatRun,
  chatMessageCommand,
  chatWorking,
  type MessageCommand,
} from "@/lib/chat/session";
import { nudgePersonas, refreshPersonas, usePersonaCatalog, withActAs } from "@/lib/act-as";
import { totClientToken } from "@/lib/work-area-client";
import { PersonaIcon } from "@/components/act-as";
import { ProjectFavicon } from "@/components/agent-task";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import { isPersonaDeliveryTimeout, isProjectBotRecipient } from "@/lib/chat/persona-outbox";
import { localAttachment } from "@/lib/chat/attachment-draft";
import { clipboardImages } from "@/lib/clipboard-images";
import { uploadChatAttachment } from "@/lib/chat/attachment-upload";
import { usePreferences } from "@/components/preferences";
import { useTotStore } from "@/state/tot-store";
import { apiFetch, machineStorageKey } from "@/lib/machines";
import { post, type Photo, type TaskReference } from "@/lib/api";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { chatDraftKeys, nativeDraftPhotos, type NativeDraftPhoto } from "@/lib/chat/draft";
import {
  ComposerAttachments,
  CompactDraftDetails,
  ComposerToolbar,
  useAttachmentDraft,
  useComposerSize,
  useDurableDraft,
} from "@/components/composer";
import { desktopBridge } from "@/lib/workbench-bridge";
import type { PreviewAnnotationPayload } from "../../../../desktop/browser-annotation-types";
import { contextId, draftContextRecords } from "@/lib/chat/draft-context";
import {
  REPLY_EVENT,
  MESSAGE_RECIPIENT_EVENT,
  REPLY_JUMP_EVENT,
  asReplyRecord,
  replyExcerpt,
  replyContextForProvider,
  withReply,
  withReplyLink,
} from "@/lib/chat/reply-context";
import {
  attachTaskReferences,
  MAX_TASK_REFERENCES,
  parseTaskReference,
  taskMessage,
} from "@/lib/task-context";
import { PromptStash, type StashedPrompt } from "./prompt-stash";
import {
  ListChecksIcon,
  MaskTheaterIcon,
  PaletteIcon,
  ReplyIcon,
  XIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { InputGroup, InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "@/components/ui/button";
import { isPasteAsTextShortcut } from "@/lib/text-paste";
import { PastedTextViewer } from "@/components/pasted-text-viewer";
import type { DraftPhoto } from "@/components/composer-attachments";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { useMediaQuery } from "@/hooks/use-media-query";
import { composerEnterSubmits } from "@/lib/composer-key";
import { legacyThreadReplyKey } from "@/lib/thread-reply";
import {
  appMentionRecord,
  appMentionRecords,
  asAppMentionRecord,
  withAppMentionLinks,
} from "@/lib/chat/app-mentions";
import {
  AppMentionChips,
  AppMentionPicker,
  useMentionApps,
  type MentionApp,
} from "./app-mentions";
import { withChatRecipients } from "../../../../src/shared/chat-recipients.ts";
import { appReferenceKey } from "../../../../src/shared/app-references.ts";
import { isRoutineReference, withRoutineLinks } from "@/lib/chat/routine-references";
import { RoutineCards } from "./routine-cards";
import { BrowserReferences } from "./browser-references";
import {
  browserReferences,
  withAnnotationLinks,
  isBrowserReference,
  screenshotAnnotationId,
  type BrowserReference,
} from "@/lib/chat/browser-references";

function selectComposerChatState(s: import("@/lib/chat/session").ChatSessionState) {
  const activeRun = activeChatRun(s.projection);
  const suggestionRun = s.projection?.runs.findLast(
    (run) => run.status !== "cancelled" || run.startedAt != null,
  );
  const unconfirmedCount = s.pendingSends.reduce(
    (count, item) => count + (item.phase === "unconfirmed" ? 1 : 0),
    0,
  );
  return {
    status: s.status,
    messageReady: canSendChatMessage(s),
    modelInstanceId:
      typeof s.projection?.thread.modelSelection.instanceId === "string"
        ? s.projection.thread.modelSelection.instanceId
        : null,
    modelId:
      typeof s.projection?.thread.modelSelection.model === "string"
        ? s.projection.thread.modelSelection.model
        : undefined,
    activeId: activeRun?.id ?? null,
    working: Boolean(foregroundChatRun(s.projection)) || chatWorking(s),
    suggestionRunId: suggestionRun?.id ?? null,
    suggestionRunStatus: suggestionRun?.status ?? null,
    pendingPhase: s.pending?.phase ?? null,
    unconfirmedCount,
    personaSends: s.personaSends,
  };
}

export function DirectComposer({
  compact,
  editorRef,
  attachRef,
  onSubmitted,
  onError,
}: {
  compact?: boolean;
  editorRef: RefObject<HTMLTextAreaElement | null>;
  attachRef: RefObject<((files: File[]) => void) | null>;
  onSubmitted: () => void;
  onError: (message: string) => void;
}) {
  return (
    <DirectComposerContent
      compact={compact}
      {...useDirectComposerController({ editorRef, attachRef, onSubmitted, onError })}
    />
  );
}

function useDirectComposerController({
  editorRef,
  attachRef,
  onSubmitted,
  onError,
}: {
  editorRef: RefObject<HTMLTextAreaElement | null>;
  attachRef: RefObject<((files: File[]) => void) | null>;
  onSubmitted: () => void;
  onError: (message: string) => void;
}) {
  const session = useDirectChat()!;
  const chatSlice = useDirectChatSelector(selectComposerChatState, shallowEqual);
  const shell = useTotStore();
  const paused = useStoreSelector((store) => store.meta?.coordinator?.backend === "paused");
  const assertIntake = () => {
    if (shell.getState().meta?.coordinator?.backend === "paused")
      throw new Error("Tot is paused. Resume in Settings before sending.");
  };
  const navigation = useContext(LocalNavigationContext);
  const { prefs } = usePreferences();
  const mobile = useMediaQuery("(pointer: coarse)");
  const keys = chatDraftKeys(session.environmentId, session.thread.threadId);
  keys.task = machineStorageKey(keys.task);
  const contextKey = machineStorageKey(keys.context);
  const [records, setRecords] = useState<unknown[]>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(contextKey) ?? "[]");
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  });
  const changeRecords = useCallback(
    (value: unknown[]) => {
      localStorage.setItem(contextKey, JSON.stringify(value));
      setRecords(value);
    },
    [contextKey],
  );
  const recordsRef = useRef(records);
  useLayoutEffect(() => {
    recordsRef.current = records;
  }, [records]);
  const reply = records.map(asReplyRecord).find(Boolean) ?? null;
  const { draft, update, flushDraft } = useDurableDraft(keys.text);
  // Several tasks can be attached; storage written before lists held one reference object.
  const [tasks, setTasks] = useState<TaskReference[]>(() => {
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem(keys.task) ??
          localStorage.getItem(`tot-task-reference:${session.thread.threadId}`) ??
          "null",
      );
      return (Array.isArray(saved) ? saved : [saved])
        .map(parseTaskReference)
        .filter((item): item is TaskReference => item !== null)
        .slice(0, MAX_TASK_REFERENCES);
    } catch {
      return [];
    }
  });
  const changeTasks = useCallback(
    (value: readonly TaskReference[]) => {
      const next = value.slice(0, MAX_TASK_REFERENCES);
      // One task keeps the original single-object form older clients read.
      if (next.length)
        localStorage.setItem(keys.task, JSON.stringify(next.length === 1 ? next[0] : next));
      else {
        localStorage.removeItem(keys.task);
        localStorage.removeItem(`tot-task-reference:${session.thread.threadId}`);
      }
      setTasks(next);
    },
    [keys.task, session.thread.threadId],
  );
  const tasksRef = useRef(tasks);
  useLayoutEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);
  const receiveRoutine = useEffectEvent((event: Event) => {
    const card = (event as CustomEvent).detail;
    if (!isRoutineReference(card) || locked.current) return;
    const current = recordsRef.current;
    if (
      !current.some((record) => isRoutineReference(record) && record.contextId === card.contextId)
    ) {
      changeRecords([...current, card]);
    }
    editorRef.current?.focus();
  });
  useEffect(() => {
    const receive = (event: Event) => receiveRoutine(event);
    window.addEventListener("tot-routine-reference", receive);
    return () => window.removeEventListener("tot-routine-reference", receive);
  }, []);
  const receiveReply = useEffectEvent((event: Event) => {
    const value = asReplyRecord((event as CustomEvent).detail);
    if (!value || locked.current || value.payload.environmentId !== session.environmentId) return;
    changeRecords(withReply(recordsRef.current, value));
    if (value.payload.threadId !== session.thread.threadId) {
      const previousKey = legacyThreadReplyKey(
        { environmentId: session.environmentId, threadId: session.thread.threadId },
        value,
      );
      const previous = machineStorageKey(previousKey);
      const saved = localStorage.getItem(previous);
      if (saved) {
        update(latest.current.draft.trim() ? `${latest.current.draft}\n\n${saved}` : saved);
        flushDraft();
        localStorage.removeItem(previous);
        localStorage.removeItem(machineStorageKey(`${previousKey}:quote`));
      }
    }
    editorRef.current?.focus();
  });
  useEffect(() => {
    const receive = (event: Event) => receiveReply(event);
    window.addEventListener(REPLY_EVENT, receive);
    return () => window.removeEventListener(REPLY_EVENT, receive);
  }, [contextKey, session]);
  const [busy, setBusy] = useState(false);
  const [retryingSend, setRetryingSend] = useState(false);
  const locked = useRef(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const [viewing, setViewing] = useState<DraftPhoto | null>(null);
  const savePrompt = useRef<(() => Promise<void>) | null>(null);
  const stashedDraft = useRef<{
    draft: string;
    tasks: TaskReference[];
    photoIds: string[];
    records: unknown[];
  } | null>(null);
  const pasteAsTextUntil = useRef(0);
  const uploads = useRef(new Map<string, MessageCommand["attachments"][number]>());
  const personaCatalog = usePersonaCatalog();
  const personas = personaCatalog.items;
  const projects = useDiscoveryProjects();
  // Typing "/" anywhere offers /actas and each persona; picking one attaches it as a chip.
  const personaKey = machineStorageKey(`${keys.text}:persona`);
  const readPersonaSelection = (): { ids: string[]; projectId: string | null } => {
    const valid = (value: unknown): value is string =>
      typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value);
    try {
      const value = localStorage.getItem(personaKey);
      if (valid(value)) return { ids: [value], projectId: null };
      if (value) {
        const saved = JSON.parse(value);
        return {
          ids: Array.isArray(saved.ids) ? [...new Set<string>(saved.ids.filter(valid))] : [],
          projectId: typeof saved.projectId === "string" ? saved.projectId : null,
        };
      }
    } catch {
      /* A malformed saved selection leaves the draft usable. */
    }
    return { ids: [], projectId: null };
  };
  const [personaSelection, setPersonaSelection] = useState(() => ({
    key: personaKey,
    ...readPersonaSelection(),
  }));
  const selectedIds = personaSelection.key === personaKey ? personaSelection.ids : [];
  const projectId = personaSelection.key === personaKey ? personaSelection.projectId : null;
  const selectedProject = projects.find((project) => project.id === projectId);
  const selectedPersona = selectedIds.length === 1 ? (selectedIds[0] ?? null) : null;
  const styleRequest = customizeRequest(draft);
  const invoked = styleRequest === null ? selectedPersona : null;
  // The editor's recipient and the dispatched recipient must describe the same route.
  const { invocation, target, scoped, projectRecipient, recipient } = useMemo(() => {
    const invocation = personaInvocation(
      draft,
      personas,
      invoked,
      reply ? (reply.payload.personaId ?? null) : undefined,
    );
    const target =
      invocation.type === "invoke"
        ? personas.find((persona) => persona.id === invocation.id)
        : undefined;
    const scoped =
      !reply &&
      styleRequest === null &&
      invocation.type !== "create" &&
      (selectedProject || selectedIds.length > 1);
    const projectRecipient =
      scoped && selectedProject?.location !== "remote" && selectedProject && !addressesTot(draft)
        ? { id: `project:${selectedProject.id}`, name: selectedProject.title }
        : null;
    return {
      invocation,
      target,
      scoped,
      projectRecipient,
      recipient: projectRecipient ?? (!scoped ? target : null),
    };
  }, [draft, personas, invoked, reply, styleRequest, selectedProject, selectedIds.length]);
  const saveRecipients = (ids: string[], nextProject: string | null = projectId) => {
    try {
      const sticky = ids.filter((id) => id !== "actas");
      if (sticky.length || nextProject)
        localStorage.setItem(personaKey, JSON.stringify({ ids: sticky, projectId: nextProject }));
      else localStorage.removeItem(personaKey);
    } catch {
      /* Selection remains usable when browser storage is unavailable. */
    }
    setPersonaSelection({ key: personaKey, ids, projectId: nextProject });
  };
  const setInvoked = (id: string | null) => saveRecipients(id ? [id] : []);
  const removePersona = (id: string) => saveRecipients(selectedIds.filter((item) => item !== id));
  const receiveRecipient = useEffectEvent((event: Event) => {
    const { detail } = event as CustomEvent<{ environmentId: string; personaId: string }>;
    if (
      locked.current ||
      detail?.environmentId !== session.environmentId ||
      !personas.some((item) => item.id === detail.personaId)
    )
      return;
    saveRecipients([detail.personaId], null);
    const quote = recordsRef.current.map(asReplyRecord).find(Boolean);
    if (quote && quote.payload.personaId !== detail.personaId)
      changeRecords(withReply(recordsRef.current, null));
    editorRef.current?.focus();
  });
  useEffect(() => {
    const receive = (event: Event) => receiveRecipient(event);
    window.addEventListener(MESSAGE_RECIPIENT_EVENT, receive);
    return () => window.removeEventListener(MESSAGE_RECIPIENT_EVENT, receive);
  }, [session]);
  const resetPersonaSelection = useEffectEvent(() => {
    setPersonaSelection({ key: personaKey, ...readPersonaSelection() });
  });
  const receiveCompose = useEffectEvent((event: Event) => {
    const text = (event as CustomEvent<unknown>).detail;
    if (typeof text === "string" && text.trim()) saveRecipients([], null);
  });
  useEffect(() => {
    resetPersonaSelection();
    const receive = (event: Event) => receiveCompose(event);
    window.addEventListener("tot-compose", receive);
    return () => window.removeEventListener("tot-compose", receive);
  }, [personaKey]);
  const [caret, setCaret] = useState<number | null>(null);
  const pickerCaret = useRef<{ text: string; position: number } | null>(null);
  // Restore the caret when the replacement text commits. A later animation frame
  // can overwrite the caret of the next command the user has already started.
  useLayoutEffect(() => {
    const request = pickerCaret.current;
    pickerCaret.current = null;
    const editor = editorRef.current;
    if (!request || !editor || request.text !== draft) return;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(request.position, request.position);
  }, [caret, draft, editorRef]);
  const replacePickerText = (text: string, position: number) => {
    pickerCaret.current = { text, position };
    update(text);
    setCaret(position);
  };
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null);
  const beforeCaret = draft.slice(0, caret ?? draft.length);
  const slashToken = busy ? null : /(^|\s)\/([a-z0-9-]*)$/i.exec(beforeCaret);
  const slashQuery = deriveDirectComposerControllerSlashQuery(slashToken, dismissedSlash);
  const slashOpen = slashQuery !== null;
  useEffect(() => {
    if (slashOpen) void refreshPersonas();
  }, [slashOpen]);
  const projectCommands = slashQuery !== null && !reply && styleRequest === null
    ? projects
        .filter((project) =>
          project.title.toLowerCase().replaceAll(" ", "").includes(slashQuery),
        )
        .map((project) => ({ id: `project:${project.id}`, name: project.title, persona: null, project }))
    : [];
  const personaCommands =
    slashQuery === null
      ? []
      : [
          {
            id: "actas",
            name: "Create a persona",
            persona: null as (typeof personas)[number] | null,
            project: null as (typeof projects)[number] | null,
          },
          ...(slashToken && !draft.slice(0, slashToken.index).trim()
            ? [{ id: "customize", name: "Customize Tot's look", persona: null, project: null }]
            : []),
          ...personas
            .filter((persona) => !persona.projectBot)
            .map((persona) => ({ id: persona.id, name: persona.name, persona, project: null })),
        ].filter(
          (option) =>
            option.id.startsWith(slashQuery) || option.name.toLowerCase().includes(slashQuery),
        );
  const slashOptions = [...projectCommands, ...personaCommands];
  const slashListRef = useRef<HTMLUListElement>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const slashPick = slashOptions[Math.min(slashIndex, slashOptions.length - 1)];
  const appPickerId = useId();
  const [dismissedApp, setDismissedApp] = useState<string | null>(null);
  const appToken = busy ? null : /(^|\s)@([^\s@]*)$/.exec(beforeCaret);
  const appOpen = Boolean(appToken && `${appToken.index}:${appToken[2]}` !== dismissedApp);
  const selectedApps = appMentionRecords(records);
  const sendableReferences =
    selectedApps.length +
    records.filter((record) => isRoutineReference(record) || isBrowserReference(record)).length;
  const configuredProvider = useStoreSelector((store) => store.meta?.selection?.providerId ?? null);
  const providerInstance = chatSlice.modelInstanceId ?? configuredProvider;
  const mentionApps = useMentionApps(providerInstance, appOpen);
  const appQuery = appToken?.[2]?.toLowerCase() ?? "";
  const appOptions = mentionApps.options
    .filter(
      (option) =>
        !selectedApps.some(
          (record) => appReferenceKey(record.payload) === appReferenceKey(option.reference),
        ) &&
        option.app.name.toLowerCase().replaceAll(" ", "").includes(appQuery.replaceAll(" ", "")),
    )
    .slice(0, 30);
  const [appIndex, setAppIndex] = useState(0);
  const appPick = appOptions[Math.min(appIndex, appOptions.length - 1)];
  const dismissApps = () => appToken && setDismissedApp(`${appToken.index}:${appToken[2]}`);
  const chooseApp = (option: MentionApp) => {
    if (!appToken) return;
    if (selectedApps.length >= 12) {
      onError("Choose up to 12 app references.");
      return;
    }
    const start = appToken.index + appToken[1]!.length;
    const after = draft.slice(caret ?? draft.length);
    replacePickerText(draft.slice(0, start) + after, start);
    changeRecords([...recordsRef.current, appMentionRecord(option.reference)]);
    setAppIndex(0);
  };
  const missingPersona = selectedIds.find(
    (id) => id !== "actas" && !personas.some((persona) => persona.id === id),
  );
  const quotedPersona = reply?.payload.personaId
    ? (personas.find((persona) => persona.id === reply.payload.personaId)?.name ??
      reply.payload.personaId)
    : null;
  const chooseSlash = (id: string) => {
    if (!slashToken) return;
    const start = slashToken.index + slashToken[1]!.length;
    const after = draft.slice(caret ?? draft.length);
    // /customize stays in the message: it is Tot's own request, and its words are the evidence
    // Tot needs to restyle the interface.
    if (id === "customize") {
      const head = `${draft.slice(0, start)}/customize `;
      replacePickerText(head + after.replace(/^\s+/, ""), head.length);
      setSlashIndex(0);
      setDismissedSlash(`${slashToken.index}:customize`);
      return;
    }
    const next = (draft.slice(0, start) + after.replace(/^\s+/, "")).replace(
      /\s+$/,
      after.trim() ? "" : " ",
    );
    replacePickerText(next.trim() ? next : "", start);
    if (id.startsWith("project:")) {
      saveRecipients(selectedIds.filter((item) => item !== "actas"), id.slice("project:".length));
    } else {
      saveRecipients(
        id === "actas" ? [id] : [...new Set([...selectedIds.filter((item) => item !== "actas"), id])],
      );
    }
    setSlashIndex(0);
  };
  const sendStarted = useRef(false);
  const stagingOwner = useRef(0);
  const activeId = chatSlice.activeId;
  const working = chatSlice.working;
  const attachments = useAttachmentDraft(
    chatSlice.modelId,
    busy,
    onError,
    keys.photos,
    true,
    (file, progress) => uploadChatAttachment(session, file, progress),
  );
  const { photos, setAttachments, readingFiles, fileInput, attach, removePhoto, retry } =
    attachments;
  const { dragging, handlers: dropHandlers } = useComposerDropTarget(attach);
  const receiveAnnotation = useStableCallback((annotation: PreviewAnnotationPayload) => {
    changeRecords([
      ...recordsRef.current,
      ...draftContextRecords({ previewAnnotations: [annotation] }),
    ]);
    if (annotation.screenshot?.dataUrl.startsWith("data:image/png;base64,")) {
      const raw = atob(annotation.screenshot.dataUrl.split(",")[1]);
      const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
      void attach([new File([bytes], `annotation-${annotation.id}.png`, { type: "image/png" })]);
    }
    editorRef.current?.focus();
  });
  useEffect(
    () => desktopBridge()?.subscribeBrowserAnnotation?.(receiveAnnotation),
    [receiveAnnotation],
  );
  // An annotation is one draft item: its record (page, targets and comment) and its screenshot
  // leave together, from either control. Screenshots pair only by exact annotation ID.
  const { references, linked: linkedScreenshots } = browserReferences(records, photos);
  const removedAnnotations = useRef(new Set<string>());
  function removeReference(reference: BrowserReference) {
    if (reference.annotationId) removedAnnotations.current.add(reference.annotationId);
    changeRecords(recordsRef.current.filter((record) => record !== reference.record));
    for (const screenshot of reference.screenshots) removePhoto(screenshot.id);
  }
  function removeAttachment(id: string) {
    const owner = references.find((reference) =>
      reference.screenshots.some((photo) => photo.id === id),
    );
    if (owner) removeReference(owner);
    else removePhoto(id);
  }
  // A screenshot still being read when its annotation was removed arrives afterwards; drop it too.
  const removeStalePhoto = useEffectEvent((id: string) => removePhoto(id));
  useEffect(() => {
    for (const photo of photos) {
      const id = screenshotAnnotationId(photo.name);
      if (
        id &&
        removedAnnotations.current.has(id) &&
        !records.some((record) => isBrowserReference(record) && record.annotationId === id)
      )
        removeStalePhoto(photo.id);
    }
  }, [photos, records]);

  // The saved preparation receipt owns the sent draft while the editor accepts the next one.
  useLayoutEffect(() => {
    locked.current = busy;
  }, [busy]);
  // The backend's predicted next message, offered only in an empty composer after Tot's latest run.
  const promptSuggestion = useStoreSelector(
    (store) => store.meta?.coordinator?.promptSuggestion ?? null,
  );
  const [dismissedSuggestion, setDismissedSuggestion] = useState<string | null>(null);
  const suggestion =
    prefs.promptSuggestions &&
    promptSuggestion &&
    chatSlice.suggestionRunStatus === "completed" &&
    promptSuggestion.runId === chatSlice.suggestionRunId &&
    dismissedSuggestion !== promptSuggestion.runId &&
    !working &&
    !busy &&
    !projectId &&
    !selectedIds.length &&
    !draft &&
    !photos.length &&
    !tasks.length &&
    !records.length
      ? promptSuggestion.text
      : null;
  const acceptSuggestion = () => {
    if (!suggestion) return;
    update(suggestion);
    setCaret(suggestion.length);
    requestAnimationFrame(() =>
      editorRef.current?.setSelectionRange(suggestion.length, suggestion.length),
    );
  };
  const dismissSuggestion = () =>
    promptSuggestion && setDismissedSuggestion(promptSuggestion.runId);
  const latest = useRef({ draft, tasks, records, photos });
  useLayoutEffect(() => {
    latest.current = { draft, tasks, records, photos };
  }, [draft, tasks, records, photos]);
  const recoverDraft = useEffectEvent(() => {
    const pending = session.recoverPreparing();
    if (!pending?.draft) return;
    const now = latest.current;
    update(
      now.draft && now.draft !== pending.draft.text
        ? `${pending.draft.text}\n\n${now.draft}`
        : pending.draft.text,
    );
    changeTasks([...taskMessage(pending.command.text).references, ...now.tasks]);
    if (pending.draft.context) {
      try {
        changeRecords([...JSON.parse(pending.draft.context), ...now.records]);
      } catch {
        report(
          new Error(
            "The recovered message context could not be read. Your text and images are retained.",
          ),
        );
      }
    }
  });
  useEffect(() => {
    recoverDraft();
  }, [session]);
  useComposerSize(editorRef, draft);
  useEffect(() => {
    attachRef.current = (files) => void attach(files);
    return () => {
      attachRef.current = null;
    };
  }, [attachRef, attach]);
  const stopPendingRun = useEffectEvent((id: string) => stopRun(id));
  useEffect(() => {
    if (stopping === "pending") {
      if (activeId) void stopPendingRun(activeId);
      else if (!working) setStopping(null);
    } else if (stopping && activeId !== stopping) setStopping(null);
  }, [activeId, stopping, working]);
  const messageReady = chatSlice.messageReady;
  const personaBlocked =
    deriveDirectComposerControllerPersonaBlocked(
      !reply && styleRequest === null ? missingPersona : undefined,
      personaCatalog,
    ) ??
    (!reply && styleRequest === null && projectId && !selectedProject
      ? "The selected project is unavailable. Remove it or choose another."
      : null);
  const quietStartup =
    !paused &&
    !personaBlocked &&
    (chatSlice.status === "connecting" || chatSlice.status === "synchronizing") &&
    !draft.trim() &&
    !photos.length &&
    !sendableReferences;
  const blocked = deriveDirectComposerControllerBlocked(
    paused,
    personaBlocked,
    messageReady,
    chatSlice.status,
  );
  const hasReadyDraft = deriveDirectComposerControllerHasReadyDraft(
    busy,
    draft,
    photos,
    sendableReferences,
    readingFiles,
  );
  const canStash = hasReadyDraft;
  const needsStyleRequest = styleRequest === "" && !photos.length;
  const ready = !blocked && hasReadyDraft && !needsStyleRequest;
  const unconfirmedCount = chatSlice.unconfirmedCount;
  const report = (error: unknown) =>
    onError(error instanceof Error ? error.message : "Tot could not complete the request.");

  // One upload per image to the chat backend, shared by the early start below and by sending.
  const inflight = useRef(new Map<string, Promise<MessageCommand["attachments"][number]>>());
  function nativeAttachment(photo: Photo): Promise<MessageCommand["attachments"][number]> {
    const cached = uploads.current.get(photo.id);
    if (cached) return Promise.resolve(cached);
    let pending = inflight.current.get(photo.id);
    if (!pending) {
      pending = uploadNative(photo).finally(() => inflight.current.delete(photo.id));
      inflight.current.set(photo.id, pending);
    }
    return pending;
  }
  // Like T3, an image starts uploading to the chat backend as soon as it reaches the host, so
  // sending only waits for whatever is left instead of the whole upload.
  const prepareAttachment = useEffectEvent((photo: Photo) => nativeAttachment(photo));
  // Uploads are deduplicated by the attachment receipt and remain useful to an accepted send.
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect
  useEffect(() => {
    for (const draft of photos)
      if (
        draft.photo &&
        !draft.error &&
        !uploads.current.has(draft.photo.id) &&
        !inflight.current.has(draft.photo.id)
      )
        void prepareAttachment(draft.photo).catch(() => {});
  }, [photos]);
  async function uploadNative(photo: Photo) {
    const saved = photo as NativeDraftPhoto;
    if (saved.needsReattach)
      throw new Error(
        `Reattach ${photo.name} before sending. Its original draft record is retained.`,
      );
    if (saved.nativeAttachmentId && saved.environmentId === session.environmentId)
      return {
        type: photo.type ?? "file",
        id: saved.nativeAttachmentId,
        name: photo.name,
        mimeType: photo.mimeType,
        sizeBytes: photo.sizeBytes,
      };
    const cached = uploads.current.get(photo.id);
    if (cached) return cached;
    if (photo.url.startsWith("/api/photo?")) {
      const attachment = await post<MessageCommand["attachments"][number]>(
        "/api/photo/adopt",
        {
          id: photo.id,
          environmentId: session.environmentId,
          threadId: session.thread.threadId,
        },
        AbortSignal.timeout(300000),
      );
      uploads.current.set(photo.id, attachment);
      return attachment;
    }
    const upload = await session.thread.rpc.request(
      "attachments.createUploadUrl",
      {
        type: photo.type === "file" ? "file" : "image",
        name: photo.name,
        mimeType: photo.mimeType,
        sizeBytes: photo.sizeBytes,
      } as Parameters<typeof session.thread.rpc.request<"attachments.createUploadUrl">>[1],
      { mutation: true },
    );
    const url = new URL(upload.relativeUrl, location.origin);
    if (!upload.relativeUrl.startsWith("/") || url.origin !== location.origin)
      throw new Error("The upload address changed origin.");
    const source = photo.url.startsWith("data:image/")
      ? await fetch(photo.url)
      : await apiFetch(photo.url, { signal: AbortSignal.timeout(300000) });
    if (!source.ok) throw new Error("The saved attachment is unavailable. Your draft is retained.");
    const response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(300000),
      headers: { "content-type": photo.mimeType, "x-tot-request": "1" },
      body: await source.blob(),
    });
    if (!response.ok)
      throw new Error("The attachment upload was not acknowledged. Your draft is retained.");
    const result = {
      type: photo.type === "file" ? "file" : "image",
      id: upload.attachmentId,
      name: photo.name,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
    };
    uploads.current.set(photo.id, result);
    return result;
  }

  function restoreRejected(sent: typeof latest.current) {
    attachments.restore(sent.photos.map((photo) => photo.id));
    const now = latest.current;
    update(now.draft.trim() ? `${sent.draft}\n\n${now.draft}` : sent.draft);
    changeTasks([
      ...sent.tasks,
      ...now.tasks.filter((item) => !sent.tasks.some((other) => other.taskId === item.taskId)),
    ]);
    const kept = sent.records.filter(
      (record) => !asReplyRecord(record) || !now.records.some(asReplyRecord),
    );
    changeRecords([...kept, ...now.records]);
    setAttachments([
      ...sent.photos.map(
        (photo) =>
          attachments.getPhoto(photo.id) ?? {
            ...photo,
            // setAttachments takes ownership and revokes URLs when the restored draft item leaves.
            // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
            url: photo.photo?.url ?? (photo.file ? URL.createObjectURL(photo.file) : photo.url),
          },
      ),
      ...now.photos,
    ]);
  }
  async function deliverPersona(item: import("@/lib/chat/persona-outbox").PersonaSend) {
    const receipt = await post<{ delivered?: boolean }>(
      "/api/act-as/message",
      {
        id: item.recipient.id,
        text: item.recipient.text,
        messageId: item.command.messageId,
        attachments: item.command.attachments,
        ...(item.recipient.replyTo ? { replyTo: item.recipient.replyTo } : {}),
        ...(item.recipient.participants?.length
          ? { participants: item.recipient.participants }
          : {}),
        ...(item.command.context ? { context: item.command.context } : {}),
        clientToken: await totClientToken(),
      },
      AbortSignal.timeout(30000),
    );
    if (isProjectBotRecipient(item.recipient) && receipt?.delivered !== true)
      throw new Error("The host did not confirm project bot delivery.");
  }
  async function send() {
    if (shell.getState().meta?.coordinator?.backend === "paused") return;
    const currentProjection = session.getState().projection;
    if (
      !ready ||
      !currentProjection ||
      sendStarted.current ||
      (!latest.current.draft.trim() &&
        !latest.current.photos.length &&
        !appMentionRecords(latest.current.records).length &&
        !latest.current.records.some(
          (record) => isRoutineReference(record) || isBrowserReference(record),
        ))
    )
      return;
    sendStarted.current = true;
    const owner = ++stagingOwner.current;
    let sentMessageId: string | undefined;
    const sent = latest.current;
    let submitted = false;
    let draftMoved = false;
    const sentPhotoIds = sent.photos.map((photo) => photo.id);
    const clearComposer = () => {
      latest.current = { draft: "", tasks: [], records: [], photos: [] };
      flushDraft();
      update("");
      changeTasks([]);
      changeRecords([]);
      sendStarted.current = false;
      setBusy(false);
    };
    // A message to a persona (picked, or typed as its /command) goes to that persona's own thread
    // through the host. It still appears here, and Tot sees it, but Tot takes no turn for it.
    if (invocation.type === "invoke" && !target) {
      sendStarted.current = false;
      onError("This persona is no longer available. Your draft is retained.");
      return;
    }
    const referencedText = (body: string) =>
      withReplyLink(
        withAppMentionLinks(withRoutineLinks(withAnnotationLinks(body, records), records), records),
        records,
      );
    if (recipient) {
      const text = referencedText(
        (invocation.type === "invoke" && invocation.command
          ? draft.replace(/(^|\s)\/[a-z0-9-]+\b\s*/i, "$1")
          : draft
        ).trim(),
      );
      const photoIds = photos.map((photo) => photo.id);
      const messageId = crypto.randomUUID();
      let staged = false;
      try {
        setBusy(true);
        const prepared = await attachments.readyPhotos(photoIds);
        const uploaded = await Promise.all(prepared.map(nativeAttachment));
        assertIntake();
        const personaText = text || draft.trim() || "Review these attachments.";
        const note = JSON.stringify({ invoke: recipient.id, name: recipient.name }).replaceAll(
          "<",
          "\\u003c",
        );
        const command = chatMessageCommand({
          thread: currentProjection.thread,
          text: `${personaText}\n\n<tot-act-as>${note}</tot-act-as>`,
          attachments: uploaded,
        });
        command.messageId = messageId;
        if (records.length)
          command.context = { version: 1, records: records.map(replyContextForProvider) };
        session.personas.stage({
          command,
          phase: "sending",
          recipient: {
            id: recipient.id,
            name: recipient.name,
            text: personaText,
            ...(projectRecipient || target?.projectBot ? { projectBot: true } : {}),
            ...(reply?.payload.personaId === recipient.id
              ? { replyTo: reply.payload.messageId }
              : {}),
            ...(projectRecipient
              ? {
                  participants: personas
                    .filter(
                      (persona) =>
                        !persona.projectBot &&
                        (selectedIds.includes(persona.id) || persona.id === target?.id),
                    )
                    .map((persona) => persona.id),
                }
              : {}),
          },
        });
        staged = true;
        attachments.stage(photoIds);
        clearComposer();
        setAttachments([]);
        setInvoked(retainedPersonaSelection(invocation, invoked));
        onSubmitted();
        // The saved optimistic row releases the composer before token lookup or server acknowledgement.
        await session.personas.deliver(messageId, deliverPersona);
        attachments.release(photoIds);
        nudgePersonas();
        void shell.refresh();
      } catch (error) {
        // A staged failure keeps the exact persona receipt for an explicit retry, never a Tot turn.
        if (!staged || !isPersonaDeliveryTimeout(error)) report(error);
      } finally {
        if (!staged && stagingOwner.current === owner) {
          sendStarted.current = false;
          // The same staging owner releases busy here in finally.
          // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
          setBusy(false);
        }
      }
      return;
    }
    try {
      const text = attachTaskReferences(referencedText(draft), tasks);
      const participants = scoped
        ? personas.filter(
            (persona) => selectedIds.includes(persona.id) || persona.id === target?.id,
          )
        : [];
      const command = chatMessageCommand({
        thread: currentProjection.thread,
        text: scoped
          ? withChatRecipients(
              text,
              selectedProject ?? null,
              participants,
              !target && addressesTot(draft),
            )
          : withActAs(text, personas, invoked),
        attachments: [],
        projection: currentProjection,
      });
      const context = (uploaded: MessageCommand["attachments"]) =>
        records.length
          ? {
              version: 1 as const,
              records: [
                ...records.map(replyContextForProvider),
                ...uploaded.map((attachment, index) => ({
                  version: 1,
                  contextId: contextId(attachment.type, photos[index].id),
                  kind: attachment.type,
                  label: attachment.name,
                  attachmentId: attachment.id,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                })),
              ],
            }
          : undefined;
      sentMessageId = command.messageId;
      command.context = context([]);
      flushDraft();
      setBusy(true);
      if (invoked && invoked !== "actas") nudgePersonas();
      if (styleRequest === null && !scoped && selectedIds.length <= 1)
        setInvoked(retainedPersonaSelection(invocation, selectedPersona));
      const delivery = session.send(
        command,
        {
          text: draft,
          photoIds: photos.map((photo) => photo.id),
          taskId: tasks[0]?.taskId,
          context: JSON.stringify(records),
        },
        {
          ...(photos.length
            ? {
                localAttachments: photos.map(localAttachment),
                prepare: async () => {
                  const prepared = await attachments.readyPhotos(photos.map((photo) => photo.id));
                  sent.photos = sentPhotoIds.map((id) => attachments.getPhoto(id)!).filter(Boolean);
                  const uploaded = await Promise.all(prepared.map(nativeAttachment));
                  assertIntake();
                  return { attachments: uploaded, context: context(uploaded) };
                },
                onPreparing: () => {
                  attachments.stage(sentPhotoIds);
                  draftMoved = true;
                  clearComposer();
                },
              }
            : {}),
          onStaged: () => {
            // The complete dispatch receipt now owns the native attachments.
            submitted = true;
            if (!draftMoved) clearComposer();
            attachments.release(sentPhotoIds);
          },
        },
      );
      onSubmitted();
      await delivery;
      void shell.refresh();
    } catch (error) {
      // An unknown outcome keeps the receipt and never restores; a definite rejection returns the
      // exact message to the composer without discarding anything typed since.
      if (
        (submitted || draftMoved) &&
        !(error instanceof ChatAcceptanceUnknown) &&
        !session.getState().pendingSends.some((item) => item.command.messageId === sentMessageId)
      )
        restoreRejected(sent);
      if (!(error instanceof ChatAcceptanceUnknown)) report(error);
    } finally {
      if (!submitted && stagingOwner.current === owner) {
        sendStarted.current = false;
        setBusy(false);
      }
    }
  }
  async function retrySend() {
    if (shell.getState().meta?.coordinator?.backend === "paused") {
      onError("Tot is paused. Resume in Settings before retrying.");
      return;
    }
    const pending = session.getState().pendingSends.find((item) => item.phase === "unconfirmed");
    if (!pending || retryingSend) return;
    setRetryingSend(true);
    try {
      await session.retryPending(pending.command.messageId);
    } catch (error) {
      if (!(error instanceof ChatAcceptanceUnknown)) {
        if (
          !session
            .getState()
            .pendingSends.some((item) => item.command.messageId === pending.command.messageId)
        ) {
          const message = taskMessage(pending.command.text);
          let records = pending.command.context?.records ?? [];
          try {
            const saved = JSON.parse(pending.draft?.context ?? "null");
            if (Array.isArray(saved)) records = saved;
          } catch {
            /* The command still retains its original context. */
          }
          restoreRejected({
            draft: pending.draft?.text ?? message.text,
            tasks: message.references,
            records,
            photos: nativeDraftPhotos(
              {
                files: pending.command.attachments.map((item, index) => ({
                  ...item,
                  id: pending.draft?.photoIds[index] ?? item.id,
                  attachmentId: item.id,
                  environmentId: session.environmentId,
                })),
              },
              session.environmentId,
            ).map((photo) => ({ ...photo, photo })),
          });
        }
        report(error);
      }
    } finally {
      setRetryingSend(false);
    }
  }
  async function stash() {
    const snapshot = { draft, tasks, photoIds: photos.map((photo) => photo.id).sort(), records };
    stashedDraft.current = snapshot;
    const savedPhotos = await attachments.readyPhotos(snapshot.photoIds);
    // Images and files are prepared together; neither waits for the other.
    const [images, files] = await Promise.all([
      Promise.all(
        savedPhotos
          .filter((photo) => photo.type === "image")
          .map(async (photo) => {
            const native = photo as NativeDraftPhoto;
            const nativeAsset =
              native.nativeAttachmentId && native.environmentId === session.environmentId;
            if (nativeAsset && new URL(photo.url, location.origin).origin !== location.origin)
              throw new Error(
                "The attachment preview address changed origin. Your draft is retained.",
              );
            const source =
              photo.url.startsWith("data:image/") || nativeAsset
                ? await fetch(photo.url, { credentials: "same-origin", redirect: "error" })
                : await apiFetch(photo.url);
            if (!source.ok) throw new Error("An image could not be saved; your draft is retained.");
            const blob = await source.blob();
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(new Error("The image could not be read."));
              reader.readAsDataURL(blob);
            });
            return {
              id: photo.id,
              name: photo.name,
              mimeType: photo.mimeType,
              sizeBytes: photo.sizeBytes,
              dataUrl,
            };
          }),
      ),
      Promise.all(
        savedPhotos
          .filter((photo) => photo.type !== "image")
          .map(async (photo) => {
            const attachment = await nativeAttachment(photo);
            return {
              id: photo.id,
              name: photo.name,
              mimeType: photo.mimeType,
              sizeBytes: photo.sizeBytes,
              attachmentId: attachment.id,
              environmentId: session.environmentId,
            };
          }),
      ),
    ]);
    return {
      prompt: attachTaskReferences(draft, tasks),
      attachments: images,
      files,
      droppedImageNames: [],
      records,
    };
  }
  const onStashed = useStableCallback(() => {
    const saved = stashedDraft.current;
    stashedDraft.current = null;
    // Saving files can take time. Leave any newer draft intact.
    if (
      !saved ||
      draft !== saved.draft ||
      JSON.stringify(tasks) !== JSON.stringify(saved.tasks) ||
      JSON.stringify(photos.map((photo) => photo.id).sort()) !== JSON.stringify(saved.photoIds) ||
      JSON.stringify(records) !== JSON.stringify(saved.records)
    )
      return;
    update("");
    setAttachments([]);
    changeTasks([]);
    changeRecords([]);
    editorRef.current?.focus({ preventScroll: true });
  });
  function restoreStash(entry: StashedPrompt) {
    if (draft.trim() || tasks.length || photos.length || readingFiles || records.length)
      throw new Error("Save or clear your current draft before restoring another prompt.");
    const value = taskMessage(entry.prompt);
    update(value.text);
    changeTasks(value.references);
    changeRecords(Array.isArray(entry.records) ? entry.records : []);
    setAttachments(
      nativeDraftPhotos(entry, session.environmentId).map((photo) => ({ ...photo, photo })),
    );
    flushDraft();
    editorRef.current?.focus();
  }
  async function stop() {
    if (stopping) return;
    if (activeId) await stopRun(activeId);
    else if (working) setStopping("pending");
  }
  async function stopRun(id: string) {
    setStopping(id);
    try {
      await session.thread.dispatch({
        type: "run.interrupt",
        commandId: crypto.randomUUID(),
        threadId: session.thread.threadId,
        runId: id,
        holdQueue: true,
      });
    } catch (error) {
      report(error);
      // A failed transport must not leave Stop disabled forever; retry targets the live run.
      setStopping(null);
    }
  }

  return {
    acceptSuggestion,
    dismissSuggestion,
    suggestion,
    activeId,
    appOpen,
    appOptions,
    appPick,
    appPickerId,
    attach,
    attachments,
    blocked,
    blockedNotice: quietStartup ? null : blocked,
    needsStyleRequest,
    busy,
    canStash,
    changeRecords,
    changeTasks,
    chooseApp,
    chooseSlash,
    deliverPersona,
    dismissApps,
    draft,
    dragging,
    dropHandlers,
    editorRef,
    fileInput,
    flushDraft,
    invoked,
    personas,
    projectId,
    selectedProject,
    selectedIds,
    removePersona,
    removeProject: () => saveRecipients(selectedIds, null),
    linkedScreenshots,
    mentionApps,
    messageReady,
    mobile,
    navigation,
    onError,
    onStashed,
    pasteAsTextUntil,
    photos,
    prefs,
    readingFiles,
    ready,
    recipientName: recipient?.name,
    records,
    references,
    removeAttachment,
    removeReference,
    reply,
    quotedPersona,
    report,
    restoreStash,
    retry,
    retrySend,
    retryingSend,
    savePrompt,
    selectedApps,
    sendableReferences,
    send,
    session,
    setAppIndex,
    setCaret,
    setDismissedSlash,
    setSlashIndex,
    setViewing,
    shell,
    slashListRef,
    slashOptions,
    slashPick,
    slashToken,
    stash,
    chatSlice,
    stop,
    stopping,
    tasks,
    unconfirmedCount,
    update,
    viewing,
    working,
  };
}

function DirectComposerContent(
  viewState: ReturnType<typeof useDirectComposerController> & { compact?: boolean },
) {
  const {
    appOpen,
    appOptions,
    appPick,
    appPickerId,
    attach,
    blockedNotice,
    chooseApp,
    chooseSlash,
    deliverPersona,
    dismissApps,
    dropHandlers,
    editorRef,
    fileInput,
    mentionApps,
    messageReady,
    photos,
    report,
    retrySend,
    retryingSend,
    savePrompt,
    send,
    session,
    setAppIndex,
    setDismissedSlash,
    setSlashIndex,
    setViewing,
    slashListRef,
    slashOptions,
    slashPick,
    slashToken,
    chatSlice,
    unconfirmedCount,
    viewing,
  } = viewState;

  return (
    <div className="pointer-events-auto">
      {session.draftImportWarning && (
        <p role="status" className="mb-2 text-xs text-muted-foreground">
          {session.draftImportWarning}
        </p>
      )}
      {chatSlice.personaSends
        .filter((item) => item.phase === "unconfirmed")
        .map((item) => (
          <div
            key={item.command.messageId}
            role="status"
            className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground"
          >
            <span className="flex-1">
              Message to {item.recipient.name} saved. Delivery unconfirmed.
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() =>
                void session.personas.deliver(item.command.messageId, deliverPersona).catch((error) => {
                  if (!isPersonaDeliveryTimeout(error)) report(error);
                })
              }
            >
              Retry send
            </Button>
          </div>
        ))}
      {unconfirmedCount > 0 && (
        <SendRecovery
          count={unconfirmedCount}
          status={chatSlice.status}
          checking={retryingSend}
          canRetry={messageReady}
          onRetry={() => void retrySend()}
        />
      )}
      {photos.some((photo) => (photo.photo as NativeDraftPhoto | undefined)?.needsReattach) && (
        <p role="status" className="mb-2 text-xs text-muted-foreground">
          Reattach files without saved upload data before sending. Their original draft records are
          retained.
        </p>
      )}
      <form
        data-chat-composer-form
        className="relative"
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "s" &&
            !event.shiftKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) void savePrompt.current?.();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
        {...dropHandlers}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-label="Upload photos or files"
          onChange={(event) => void attach(event.target.files)}
        />
        <AppMentionPicker
          open={appOpen}
          id={appPickerId}
          options={appOptions}
          selected={appPick ? appReferenceKey(appPick.reference) : ""}
          loading={mentionApps.loading}
          error={mentionApps.error}
          onSelect={chooseApp}
          onHighlight={(key) =>
            setAppIndex(
              Math.max(
                0,
                appOptions.findIndex((option) => appReferenceKey(option.reference) === key),
              ),
            )
          }
          onDismiss={dismissApps}
          onRetry={mentionApps.reload}
        />
        {/* Portaled: the composer shell scrolls and would clip a list floating above it. */}
        <Popover open={slashOptions.length > 0}>
          <PopoverAnchor className="pointer-events-none absolute top-0 left-0 size-px" />
          <PopoverContent
            side="top"
            align="start"
            sideOffset={8}
            outsideMiniChat={viewState.compact}
            className="max-h-[min(22rem,var(--radix-popover-content-available-height))] w-72 overflow-y-auto p-1 ring-foreground/20"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={() =>
              slashToken && setDismissedSlash(`${slashToken.index}:${slashToken[2]}`)
            }
            onInteractOutside={(event) => {
              if (editorRef.current?.contains(event.target as Node)) event.preventDefault();
              else if (slashToken) setDismissedSlash(`${slashToken.index}:${slashToken[2]}`);
            }}
          >
            <ul
              ref={slashListRef}
              role="listbox"
              aria-label="Commands"
              className="flex flex-col gap-0.5"
            >
              {slashOptions.map((option) => (
                <li key={option.id} role="presentation">
                  <button
                    role="option"
                    aria-selected={option === slashPick}
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setSlashIndex(slashOptions.indexOf(option))}
                    onClick={() => chooseSlash(option.id)}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors",
                      option === slashPick &&
                        "bg-[color-mix(in_oklab,var(--accent),var(--accent-foreground)_10%)] ring-1 ring-foreground/20 ring-inset",
                    )}
                  >
                    {option.persona ? (
                      <PersonaIcon persona={option.persona} className="size-7 rounded-lg" />
                    ) : (
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                        {option.project ? (
                          <ProjectFavicon project={option.project} className="size-4" />
                        ) : option.id === "customize" ? (
                          <PaletteIcon className="size-4" />
                        ) : (
                          <MaskTheaterIcon className="size-4" />
                        )}
                      </span>
                    )}
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{option.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {option.project ? "Project" : `/${option.id}`}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
        {blockedNotice && (
          <p role="status" className="px-3 py-1.5 text-xs text-muted-foreground">
            {blockedNotice}
          </p>
        )}
        {viewState.needsStyleRequest && (
          <p role="status" className="px-3 py-1.5 text-xs text-muted-foreground">
            Describe the change, like “make the chat text larger.”
          </p>
        )}
        {!viewState.compact && <ComposerPreviews viewState={viewState} />}
        <ComposerInput
          viewState={viewState}
          draftDetails={
            viewState.compact &&
            (viewState.photos.length > 1 || viewState.records.length > 0 || viewState.tasks.length > 0)
              ? (
                  <CompactDraftDetails>
                    <ComposerPreviews viewState={viewState} />
                  </CompactDraftDetails>
                )
              : undefined
          }
        />
      </form>
      <PastedTextViewer
        item={viewing}
        onOpenChange={(open) => {
          if (!open) setViewing(null);
        }}
      />
    </div>
  );
}

function ComposerInput({
  viewState,
  draftDetails,
}: {
  viewState: ReturnType<typeof useDirectComposerController> & { compact?: boolean };
  draftDetails?: ReactNode;
}) {
  const {
    activeId,
    blocked,
    busy,
    canStash,
    draft,
    dragging,
    editorRef,
    fileInput,
    messageReady,
    onError,
    onStashed,
    photos,
    readingFiles,
    ready,
    restoreStash,
    savePrompt,
    sendableReferences,
    shell,
    stash,
    chatSlice,
    stop,
    stopping,
    working,
  } = viewState;

  return (
    <InputGroup
      data-chat-composer-main-surface
      data-dragging={dragging || undefined}
      className="tot-composer-main rounded-2xl border-border bg-card has-disabled:opacity-100 has-disabled:bg-card dark:has-disabled:bg-card"
    >
      <ComposerDropTarget dragging={dragging} />
      <ComposerInputDetails viewState={viewState} />
      {viewState.compact && <ComposerPreviews viewState={viewState} compact />}
      <ComposerEditor viewState={viewState} />
      <ComposerToolbar
        draftDetails={draftDetails}
        extra={
          <PromptStash
            canSave={canStash}
            onSave={stash}
            onSaved={onStashed}
            saveRef={savePrompt}
            onRestore={restoreStash}
            onError={onError}
          />
        }
        locked={activeId ? "Applies after the active turn finishes." : null}
        modelLocked={blocked}
        canReconcile={false}
        onError={onError}
        onSent={() => void shell.refresh()}
        uploading={Boolean(readingFiles)}
        blocked={blocked}
        sending={busy}
        starting={!messageReady}
        onAttach={() => fileInput.current?.click()}
        stopAction={Boolean(working && !draft.trim() && !photos.length && !sendableReferences)}
        stopping={Boolean(stopping)}
        canSend={ready}
        onStop={() => void stop()}
        label={
          working && !draft.trim() && !photos.length && !sendableReferences
            ? "Stop response"
            : busy && chatSlice.pendingPhase === "sending"
              ? "Waiting for message acceptance"
              : chatSlice.pendingPhase === "sending"
                ? "Queue follow-up"
                : "Send message"
        }
        editorRef={editorRef}
      />
    </InputGroup>
  );
}

function ComposerPreviews({
  viewState,
  compact = false,
}: {
  viewState: ReturnType<typeof useDirectComposerController>;
  compact?: boolean;
}) {
  const {
    busy,
    changeRecords,
    changeTasks,
    editorRef,
    linkedScreenshots,
    navigation,
    photos,
    prefs,
    records,
    references,
    removeAttachment,
    removeReference,
    reply,
    quotedPersona,
    retry,
    selectedApps,
    session,
    setViewing,
    tasks,
  } = viewState;
  const files = photos.filter((photo) => !linkedScreenshots.has(photo.id));
  const attachments = (
    <ComposerAttachments
      photos={compact ? files.slice(0, 1) : files}
      sending={busy}
      onRemove={(id) => {
        removeAttachment(id);
        if (compact) editorRef.current?.focus({ preventScroll: true });
      }}
      onRetry={retry}
      onOpen={setViewing}
    />
  );
  const browserCards = (
    <BrowserReferences
      references={compact ? references.slice(0, 1) : references}
      sending={busy}
      onRemove={(reference) => {
        removeReference(reference);
        if (compact) editorRef.current?.focus({ preventScroll: true });
      }}
      onRetry={retry}
    />
  );
  if (compact) return files.length ? attachments : browserCards;

  return (
    <div data-slot="composer-previews" className="tot-composer-previews">
      {selectedApps.length > 0 && (
        <div className="px-3 pt-2.5">
          <AppMentionChips
            apps={selectedApps.map((record) => record.payload)}
            onRemove={(app) =>
              changeRecords(
                records.filter(
                  (record) =>
                    appMentionRecords([record])[0]?.contextId !== appMentionRecord(app).contextId,
                ),
              )
            }
          />
        </div>
      )}
      {reply && (
        <div className="w-full px-3 pt-2.5">
          <div
            data-slot="composer-reply"
            className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/40 py-1 pr-1 pl-2.5"
          >
            <button
              type="button"
              aria-label="View replied message"
              title={replyExcerpt(reply)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={() =>
                window.dispatchEvent(new CustomEvent(REPLY_JUMP_EVENT, { detail: reply }))
              }
            >
              <ReplyIcon aria-hidden className="size-3.5 shrink-0 text-foreground/70" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-ui-2xs text-muted-foreground">
                  Replying {reply.payload.threadId === session.thread.threadId ? "to" : "via"}{" "}
                  {quotedPersona ?? (prefs.nickname || "Tot")}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-foreground/80">
                  {replyExcerpt(reply)}
                </span>
              </span>
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Cancel reply"
              title="Cancel reply"
              disabled={busy}
              className="shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => {
                changeRecords(withReply(records, null));
                editorRef.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          </div>
        </div>
      )}
      {records.some(isRoutineReference) && (
        <div className="px-4 pt-3">
          <RoutineCards
            cards={records.filter(isRoutineReference)}
            disabled={busy}
            onRemove={(id) =>
              changeRecords(
                records.filter((record) => !isRoutineReference(record) || record.contextId !== id),
              )
            }
          />
        </div>
      )}
      {records.some(
        (record) =>
          !isRoutineReference(record) &&
          !asReplyRecord(record) &&
          !isBrowserReference(record) &&
          !asAppMentionRecord(record),
      ) && (
        <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto px-4 pt-3 text-xs text-muted-foreground">
          {keyedEntries(records).map(({ value: record, key }, index) =>
            isRoutineReference(record) ||
            asReplyRecord(record) ||
            isBrowserReference(record) ||
            asAppMentionRecord(record) ? null : (
              <span
                key={key}
                className="inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1"
              >
                <span className="truncate">
                  {record &&
                  typeof record === "object" &&
                  "label" in record &&
                  typeof record.label === "string"
                    ? record.label
                    : "Attached excerpt"}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Remove attached excerpt"
                  onClick={() => changeRecords(records.filter((_, position) => position !== index))}
                >
                  <XIcon />
                </Button>
              </span>
            ),
          )}
        </div>
      )}
      {/* A reply already names the card it answers; its lone task stays attached without a second chip. */}
      {tasks.length > 0 && !(reply && tasks.length === 1) && (
        <div className="flex w-full flex-nowrap gap-1.5 overflow-x-auto px-3 pt-2.5">
          {tasks.map((task) => (
            <div
              key={task.taskId}
              data-slot="composer-task"
              className="flex w-fit max-w-full shrink-0 items-center gap-2 rounded-lg border border-border bg-muted/40 py-1 pr-1 pl-2.5"
            >
              <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-foreground/70" />
              <button
                type="button"
                aria-label={`Open task: ${task.title}`}
                title={task.project ? `${task.title} · ${task.project}` : task.title}
                onClick={() => navigation?.work(task.taskId)}
                className="min-w-0 max-w-64 flex-1 truncate rounded-sm text-left text-xs font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {task.title}
              </button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove task reference: ${task.title}`}
                disabled={busy}
                className="shrink-0 text-muted-foreground"
                onClick={() => changeTasks(tasks.filter((item) => item.taskId !== task.taskId))}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
      )}
      {attachments}
      {browserCards}
    </div>
  );
}

function deriveDirectComposerControllerHasReadyDraft(
  busy: boolean,
  draft: string,
  photos: DraftPhoto[],
  sendableReferences: number,
  readingFiles: number,
): boolean {
  return Boolean(
    !busy &&
    draft.trim().length + photos.length + sendableReferences > 0 &&
    !readingFiles &&
    photos.every(
      (photo) =>
        (photo.photo || photo.file) &&
        !photo.error &&
        !(photo.photo as NativeDraftPhoto | undefined)?.needsReattach,
    ),
  );
}

function deriveDirectComposerControllerBlocked(
  paused: boolean,
  personaBlocked: string | null,
  messageReady: boolean,
  status: import("@/lib/chat/session").ChatSessionState["status"],
): string | null {
  return paused
    ? "Tot is paused. Resume in Settings."
    : personaBlocked ||
        (messageReady
          ? null
          : {
              live: null,
              connecting: "Loading conversation…",
              synchronizing: "Syncing conversation…",
              disconnected: "Reconnecting to Tot…",
              closed: "Conversation unavailable",
            }[status]);
}

function deriveDirectComposerControllerPersonaBlocked(
  missingPersona: string | undefined,
  personaCatalog: {
    items: import("@/lib/act-as").PersonaSummary[];
    loaded: boolean;
    error: string | null;
  },
): string | null {
  return missingPersona
    ? personaCatalog.error ||
        (personaCatalog.loaded
          ? "The selected persona is unavailable. Remove it or choose another."
          : "Loading the selected persona…")
    : null;
}

function deriveDirectComposerControllerSlashQuery(
  slashToken: RegExpExecArray | null,
  dismissedSlash: string | null,
): string | null {
  return slashToken && `${slashToken.index}:${slashToken[2]}` !== dismissedSlash
    ? slashToken[2]!.toLowerCase()
    : null;
}

function ComposerInputDetails({
  viewState,
}: {
  viewState: ReturnType<typeof useDirectComposerController>;
}) {
  const {
    draft,
    reply,
    projectId,
    selectedProject,
    selectedIds,
    personas,
    removeProject,
    removePersona,
  } = viewState;
  if (reply || customizeRequest(draft) !== null || (!projectId && !selectedIds.length)) return null;
  return (
    <div
      aria-label="Chat recipients"
      className="flex w-full min-w-0 gap-1.5 overflow-x-auto px-3 pt-2"
    >
      {projectId && (
        <RecipientChip
          name={selectedProject?.title ?? "Unavailable project"}
          icon={<ProjectFavicon project={selectedProject} className="size-3.5" />}
          onRemove={removeProject}
        />
      )}
      {selectedIds.map((id) => {
        const persona = personas.find((item) => item.id === id);
        return (
          <RecipientChip
            key={id}
            name={persona?.name ?? (id === "actas" ? "Create a persona" : `/${id}`)}
            icon={
              persona ? (
                <PersonaIcon persona={persona} className="size-5 rounded-full" />
              ) : (
                <MaskTheaterIcon />
              )
            }
            onRemove={() => removePersona(id)}
            persona
          />
        );
      })}
    </div>
  );
}

function RecipientChip({
  name,
  icon,
  onRemove,
  persona,
}: {
  name: string;
  icon: ReactNode;
  onRemove: () => void;
  persona?: boolean;
}) {
  return (
    <span
      data-slot={persona ? "composer-act-as" : "composer-project"}
      className="flex h-7 max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-foreground/20 bg-foreground/10 pr-0.5 pl-1.5 text-xs text-foreground"
    >
      <span className="shrink-0 [&_svg]:size-3.5">{icon}</span>
      <span className="truncate font-medium">{name}</span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={`Remove ${name}`}
        className="size-5 shrink-0 text-muted-foreground"
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </span>
  );
}

function ComposerEditor({
  viewState,
}: {
  viewState: ReturnType<typeof useDirectComposerController>;
}) {
  const {
    acceptSuggestion,
    dismissSuggestion,
    suggestion,
    appOpen,
    appOptions,
    appPick,
    attach,
    attachments,
    busy,
    chooseApp,
    chooseSlash,
    dismissApps,
    draft,
    editorRef,
    flushDraft,
    reply,
    projectId,
    selectedIds,
    removePersona,
    removeProject,
    mentionApps,
    mobile,
    pasteAsTextUntil,
    prefs,
    recipientName,
    send,
    setAppIndex,
    setCaret,
    setDismissedSlash,
    setSlashIndex,
    slashListRef,
    slashOptions,
    slashPick,
    slashToken,
    update,
  } = viewState;
  const handleKeyDown: import("react").KeyboardEventHandler<HTMLTextAreaElement> = (event) => {
    if (appOpen && event.key === "Escape") {
      event.preventDefault();
      dismissApps();
      return;
    }
    if (appOpen && appPick && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      setAppIndex(
        (appOptions.indexOf(appPick) +
          (event.key === "ArrowDown" ? 1 : -1) +
          appOptions.length) %
          appOptions.length,
      );
      return;
    }
    if (appOpen && appPick && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
      event.preventDefault();
      chooseApp(appPick);
      return;
    }
    if (
      appOpen &&
      (mentionApps.loading || mentionApps.error) &&
      event.key === "Enter" &&
      !event.shiftKey
    ) {
      event.preventDefault();
      return;
    }
    if (isPasteAsTextShortcut(event.nativeEvent, /Mac|iPhone|iPad/.test(navigator.platform)))
      pasteAsTextUntil.current = Date.now() + 1000;
    if (slashPick && event.key === "Escape") {
      event.preventDefault();
      setDismissedSlash(`${slashToken!.index}:${slashToken![2]}`);
      return;
    }
    if (
      (projectId || selectedIds.length > 0) &&
      !reply &&
      customizeRequest(draft) === null &&
      event.key === "Backspace" &&
      !event.nativeEvent.isComposing &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0
    ) {
      event.preventDefault();
      const lastPersona = selectedIds.at(-1);
      if (lastPersona) removePersona(lastPersona);
      else removeProject();
      return;
    }
    if (slashPick && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const at = slashOptions.indexOf(slashPick) + (event.key === "ArrowDown" ? 1 : -1);
      const index = (at + slashOptions.length) % slashOptions.length;
      setSlashIndex(index);
      const rows = slashListRef.current?.querySelectorAll('[role="option"]');
      rows?.[index]?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (slashPick && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
      event.preventDefault();
      chooseSlash(slashPick.id);
      return;
    }
    if (suggestion && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      acceptSuggestion();
      return;
    }
    if (suggestion && event.key === "Escape") {
      event.preventDefault();
      dismissSuggestion();
      return;
    }
    if (composerEnterSubmits(event.nativeEvent, mobile)) {
      event.preventDefault();
      void send();
    }
  };
  const handlePaste: import("react").ClipboardEventHandler<HTMLTextAreaElement> = (event) => {
    if (busy) return;
    const clipboardFiles = [...event.clipboardData.files];
    const files = clipboardFiles.length ? clipboardFiles : clipboardImages(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      void attach(files);
    } else if (
      attachments.foldPastedText(
        event.clipboardData.getData("text/plain"),
        {
          start: event.currentTarget.selectionStart,
          end: event.currentTarget.selectionEnd,
        },
        Date.now() < pasteAsTextUntil.current,
        draft,
      )
    )
      event.preventDefault();
  };
  return (
    <>
      <label htmlFor="composer" className="sr-only">
        Message {recipientName ?? (prefs.nickname || "Tot")}
      </label>
      <div className="grid w-full min-w-0">
        <InputGroupTextarea
          id="composer"
          data-testid="composer-editor"
          ref={editorRef}
          value={draft}
          readOnly={busy}
          onChange={(event) => {
            update(event.target.value);
            setCaret(event.target.selectionStart);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onBlur={flushDraft}
          rows={1}
          enterKeyHint={mobile ? "enter" : "send"}
          maxLength={30000}
          placeholder={
            recipientName
              ? `Message ${recipientName}`
              : (suggestion ?? `Ask ${prefs.nickname || "Tot"} anything`)
          }
          aria-description={
            suggestion
              ? "Suggested next message. Press Tab to use it or Escape to dismiss it."
              : undefined
          }
          className={cn(
            "col-start-1 row-start-1 max-h-[min(12rem,32dvh)] min-h-12 min-w-0 px-4 pt-3.5 pb-2 text-sm leading-relaxed",
            suggestion && !mobile && "placeholder:text-transparent",
          )}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
        {suggestion && !mobile && (
          <div
            aria-hidden
            data-slot="composer-suggestion"
            className="pointer-events-none relative col-start-1 row-start-1 max-h-[min(12rem,32dvh)] min-w-0 overflow-hidden px-4 pt-3.5 pb-2 text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground select-none [overflow-wrap:anywhere]"
          >
            <span>{suggestion}</span>
            {/* Keep the badge on the same line as the last character. */}
            {"\u2060"}
            <Kbd className="ml-2 h-[1.125rem] rounded-[0.3125rem] border border-foreground/15 bg-foreground/[0.04] px-1.5 align-middle text-[0.6875rem] leading-none text-muted-foreground">
              Tab
            </Kbd>
          </div>
        )}
      </div>
      {/* Phones have no Tab key, so the suggestion gets a tap target there. */}
      {suggestion && mobile && (
        <button
          type="button"
          onPointerDown={(event) => event.preventDefault()}
          onClick={acceptSuggestion}
          className="mx-4 mb-1 w-fit max-w-[calc(100%-2rem)] truncate rounded-lg border border-border px-2.5 py-1 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          Use suggestion
        </button>
      )}
    </>
  );
}
