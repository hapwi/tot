import { ComposerDropTarget, useComposerDropTarget } from "@/components/composer-drop-target";
import { machineStorageKey } from "@/lib/machines";
import { chatSubmissionAcknowledged } from "@/lib/chat-activity";
import { probe } from "@/lib/profile-probe";
import {
  forwardRef,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  type ReactNode,
} from "react";
import { LayersIcon, PaperclipIcon, ReplyIcon, SendIcon, SquareIcon, XIcon } from "@/components/icons";

import { post, type ReplyScope, type Photo } from "@/lib/api";
import { useComposerGate, useChatModelMeta, useStoreSelector } from "@/state/selectors";
import { useTotStore } from "@/state/tot-store";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { useMediaQuery } from "@/hooks/use-media-query";
import { composerEnterSubmits } from "@/lib/composer-key";
import { cn } from "@/lib/utils";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ComposerSettings } from "@/components/composer-settings";
import { ModelPicker } from "@/components/model-picker";
import { ComposerFile, ComposerImage, type DraftPhoto } from "@/components/composer-attachments";
import { clipboardImages, distinctImages } from "@/lib/clipboard-images";
import { normalizeImage, prepareImage } from "@/lib/image-preparation";
import { draftFile } from "@/lib/chat/draft-files";
import { uploadAttachment } from "@/lib/attachment-upload";
import {
  awaitAttachments,
  attachmentRecovery,
  completeAttachment,
} from "@/lib/chat/attachment-draft";
import { MAX_PHOTO_COUNT, MAX_TOTAL_PHOTO_BYTES } from "../../../src/photo-limits.ts";
import {
  matchesOutgoingMessage,
  outgoingFingerprint,
  type OutgoingDraft,
  type OutgoingMessage,
} from "@/hooks/use-outgoing-messages";
import { confirmedStop, preserveEditorFocus } from "@/lib/confirmed-stop";
import {
  isPastedTextName,
  isPasteAsTextShortcut,
  nextPastedTextFileName,
  pastedTextDisposition,
  wouldTextPasteExceedLimit,
} from "@/lib/text-paste";
import { PastedTextViewer } from "@/components/pasted-text-viewer";

const controlButton = "size-7 rounded-lg text-muted-foreground hover:text-foreground";
const MAX_DRAFT = 30000;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const macPlatform = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform);
const isDraftImage = (item: DraftPhoto) =>
  item.photo ? item.photo.type !== "file" : (item.file?.type ?? "").startsWith("image/");

type ComposerProps = {
  compact?: boolean;
  name: string;
  onError: (message: string) => void;
  onSent: () => void;
  sendMessage: (draft: OutgoingDraft, onStaged: (entry: OutgoingMessage) => void) => Promise<void>;
  /** Called as soon as the user's own message is staged locally. */
  onSubmitted?: () => void;
  /** The assistant update or whole response this draft replies to; persisted separately from text and files. */
  replyTo?: ReplyTarget | null;
  onClearReply?: () => void;
  /** Receives this composer's attach action, so other surfaces (a preview capture) add files to the same draft. */
  attachRef?: RefObject<((files: File[]) => void) | null>;
};

export type ReplyTarget = {
  id: string;
  text: string;
  kind?: "message" | "group";
  workId?: string;
  goalWorkId?: string;
};

function readRequestSnapshot(key: string): OutgoingMessage | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function replyScopeFor(replyTo?: ReplyTarget | null): ReplyScope | null {
  if (!replyTo || replyTo.goalWorkId) return null;
  if (replyTo.kind === "group" && replyTo.workId)
    return { kind: "group", messageId: replyTo.id, workId: replyTo.workId };
  return { kind: "message", messageId: replyTo.id };
}

function composerGates(
  draft: string,
  photos: DraftPhoto[],
  readingFiles: number,
  blocked: string | null,
  sending: boolean,
  hasRun: boolean,
) {
  const uploading = readingFiles > 0 || photos.some((item) => item.uploading);
  const totalPhotoBytes = photos.reduce(
    (total, item) => total + (item.photo?.type === "file" ? 0 : (item.photo?.sizeBytes ?? 0)),
    0,
  );
  const overBudget = totalPhotoBytes > MAX_TOTAL_PHOTO_BYTES;
  const canSend =
    !overBudget &&
    !blocked &&
    !sending &&
    !readingFiles &&
    photos.every((item) => item.photo) &&
    (draft.trim().length > 0 || photos.length > 0);
  const stopAction = !sending && !draft.length && !photos.length && !readingFiles && hasRun;
  return { uploading, overBudget, canSend, stopAction };
}

function composerPlaceholder(blocked: string | null, name: string) {
  return blocked ?? `Message ${name}…`;
}

function composerLock(hasActiveWork: boolean) {
  return hasActiveWork ? "Finish or reconcile the current work before changing the model." : null;
}

function composerNotice(overBudget: boolean) {
  return overBudget
    ? "Tot accepts up to 80 MiB of images per message. Remove some images or send them separately."
    : null;
}

function ComposerReply({
  replyTo,
  name,
  sending,
  onClear,
}: {
  replyTo?: ReplyTarget | null;
  name: string;
  sending: boolean;
  onClear: () => void;
}) {
  if (!replyTo) return null;
  const whole = replyTo.kind === "group";
  return (
    <InputGroupAddon align="block-start" className="min-w-0 cursor-default px-3 pt-2.5 pb-0">
      <div className="flex w-full min-w-0 items-center gap-2 rounded-lg bg-muted/60 py-1 pr-1 pl-2.5 text-xs font-normal">
        <ReplyIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 text-muted-foreground">
          {replyTo.goalWorkId
            ? "Refining goal"
            : `Replying to ${whole ? `${name}’s whole response` : `${name}’s update`}`}
        </span>
        <span className="min-w-0 flex-1 truncate text-foreground/80" title={replyTo.text}>
          {replyTo.text}
        </span>
        <InputGroupButton
          size="icon-xs"
          className="shrink-0 rounded-md text-muted-foreground"
          aria-label="Cancel reply"
          disabled={sending}
          onClick={onClear}
        >
          <XIcon />
        </InputGroupButton>
      </div>
    </InputGroupAddon>
  );
}

export function ComposerAttachments({
  photos,
  sending,
  onRemove,
  onRetry,
  onOpen,
}: {
  photos: DraftPhoto[];
  sending: boolean;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  onOpen: (item: DraftPhoto) => void;
}) {
  if (!photos.length) return null;
  return (
    <InputGroupAddon align="block-start" className="min-w-0 cursor-default px-3 pt-3 pb-0">
      <ul
        aria-label="Attachments"
        className="m-0 flex w-full min-w-0 list-none flex-nowrap items-start gap-2 overflow-x-auto overflow-y-hidden overscroll-contain p-0"
      >
        {photos.map((item) => (
          <li key={item.id} className="max-w-full shrink-0">
            {isDraftImage(item) ? (
              <ComposerImage
                item={item}
                removeDisabled={sending}
                onRemove={() => onRemove(item.id)}
                onRetry={() => onRetry(item.id)}
              />
            ) : (
              <ComposerFile
                item={item}
                removeDisabled={sending}
                onRemove={() => onRemove(item.id)}
                onRetry={() => onRetry(item.id)}
                onOpen={isPastedTextName(item.name) ? () => onOpen(item) : undefined}
              />
            )}
          </li>
        ))}
      </ul>
    </InputGroupAddon>
  );
}

export function CompactDraftDetails({ children }: { children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <InputGroupButton
          size="icon-sm"
          className={controlButton}
          aria-label="View attachments and references"
          title="View attachments and references"
        >
          <LayersIcon />
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        aria-label="Draft attachments and references"
        className="w-72 p-0 pb-3"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

function ComposerNotice({ notice, overBudget }: { notice: string | null; overBudget: boolean }) {
  if (!notice) return null;
  const alert = overBudget ? "alert" : "status";
  return (
    <p
      id="composer-notice"
      role={alert}
      className={cn(
        "w-full px-4 pt-1 text-xs",
        overBudget ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {notice}
    </p>
  );
}

function ComposerSendButton({
  stopAction,
  stopping,
  sending,
  starting,
  canSend,
  onStop,
  label,
}: {
  stopAction: boolean;
  stopping: boolean;
  sending: boolean;
  starting: boolean;
  canSend: boolean;
  onStop: () => void;
  label: string;
}) {
  const startingEmpty = starting && !stopAction && !canSend;
  const pending = stopping || (sending && !stopAction);
  const actionLabel = stopping
    ? "Stopping current work"
    : startingEmpty
      ? "Starting response"
      : label;
  const tone = stopAction
    ? "bg-foreground text-background hover:bg-foreground/85"
    : canSend
      ? null
      : "bg-muted text-muted-foreground/70";
  return (
    <InputGroupButton
      type={stopAction ? "button" : "submit"}
      variant="default"
      size="icon-sm"
      data-action={stopAction ? "stop" : "send"}
      className={cn(
        "size-8 rounded-lg transition-colors duration-150 ease-out active:not-aria-[haspopup]:translate-y-0 disabled:opacity-100 motion-reduce:transition-none [&_svg:not([class*=size-])]:size-4",
        tone,
      )}
      disabled={stopAction ? stopping : !canSend}
      onClick={stopAction ? onStop : undefined}
      onPointerDown={preserveEditorFocus}
      aria-label={actionLabel}
      aria-busy={pending}
      title={actionLabel}
    >
      {stopAction && stopping ? (
        <Spinner />
      ) : stopAction ? (
        <SquareIcon className="size-3! fill-current" />
      ) : (
        <SendIcon strokeWidth={1.9} />
      )}
    </InputGroupButton>
  );
}

export function ComposerToolbar({
  locked,
  modelLocked = locked,
  canReconcile,
  onError,
  onSent,
  uploading,
  blocked,
  sending,
  starting,
  onAttach,
  stopAction,
  stopping,
  canSend,
  onStop,
  label,
  editorRef,
  draftDetails,
  extra,
  leading,
}: {
  locked: string | null;
  modelLocked?: string | null;
  canReconcile: boolean;
  onError: (message: string) => void;
  onSent: () => void;
  uploading: boolean;
  blocked: string | null;
  sending: boolean;
  starting: boolean;
  onAttach: () => void;
  stopAction: boolean;
  stopping: boolean;
  canSend: boolean;
  onStop: () => void;
  label: string;
  editorRef: RefObject<HTMLTextAreaElement | null>;
  draftDetails?: ReactNode;
  extra?: ReactNode;
  /** Shown after the model and settings controls, such as an attached Act As persona. */
  leading?: ReactNode;
}) {
  const meta = useChatModelMeta();
  const selection = meta.selection;
  const coordinator = meta.coordinator?.backend === "tot-provider" ? meta.coordinator : null;
  const coordinatorModel = coordinator?.catalog?.models.find(
    (model) => model.id === coordinator.selection?.modelId,
  );
  return (
    <InputGroupAddon
      align="block-end"
      data-tot-composer-toolbar=""
      className="cursor-text gap-2 px-3 pt-1 pb-3 sm:px-4"
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("button, [role=dialog]"))
          editorRef.current?.focus();
      }}
    >
      <div data-tot-composer-leading-actions="" className="flex shrink-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <InputGroupButton
              size="icon-sm"
              className={controlButton}
              aria-label={uploading ? "Uploading attachments" : "Attach photos or files"}
              disabled={Boolean(blocked) || sending}
              onClick={onAttach}
            >
              {uploading ? <Spinner /> : <PaperclipIcon />}
            </InputGroupButton>
          </TooltipTrigger>
          <TooltipContent>Attach photos or files</TooltipContent>
        </Tooltip>
        {draftDetails}
        {extra}
      </div>
      <div
        data-slot="composer-model-strip"
        className="tot-composer-models flex min-w-0 flex-1 items-center gap-1"
      >
        {leading}
        {coordinator ? (
          <span
            className="truncate px-1.5 text-xs text-muted-foreground"
            title="Tot's current conversation model. Coordinator settings preserve its session and access policy."
          >
            {coordinatorModel?.label ?? coordinator.selection?.modelId ?? "Tot chat"}
          </span>
        ) : (
          selection && (
            <ModelPicker
              composer
              onError={onError}
              onChanged={onSent}
              locked={modelLocked}
              settingsLocked={locked}
              canReconcile={canReconcile}
              className="h-7 max-w-[11rem] rounded-md border-transparent bg-transparent px-1.5 text-xs font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-foreground sm:max-w-56 [&>svg:last-child]:size-3"
            />
          )
        )}
        {coordinator && (
          <ComposerSettings
            dockedEffort
            locked={locked}
            canReconcile={canReconcile}
            onError={onError}
            onChanged={onSent}
          />
        )}
      </div>
      <div data-tot-composer-actions="" className="ml-auto flex shrink-0 items-center gap-1">
        <ComposerSendButton
          stopAction={stopAction}
          stopping={stopping}
          sending={sending}
          starting={starting}
          canSend={canSend}
          onStop={onStop}
          label={label}
        />
      </div>
    </InputGroupAddon>
  );
}

export function useAttachmentDraft(
  modelId: string | undefined,
  sending: boolean,
  onError: (message: string) => void,
  storageKey = "tot:draftPhotos",
  retainQueued = false,
  upload = uploadAttachment,
) {
  const modelIdRef = useRef(modelId);
  useEffect(() => {
    modelIdRef.current = modelId;
  }, [modelId]);
  const PHOTOS_KEY = machineStorageKey(storageKey);
  const [photos, setPhotos] = useState<DraftPhoto[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(PHOTOS_KEY) ?? "[]").map((photo: Photo) => ({
        ...photo,
        photo,
      }));
    } catch {
      return [];
    }
  });
  const photoRef = useRef(photos);
  const staged = useRef(new Set<string>());
  const attachmentListeners = useRef(new Set<() => void>());
  const processing = useRef(false);
  const transfers = useRef(new Map<string, () => void>());
  const [readingFiles, setReadingFiles] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  function setAttachments(next: DraftPhoto[]) {
    next = [
      ...next,
      ...photoRef.current.filter(
        (item) => staged.current.has(item.id) && !next.some((value) => value.id === item.id),
      ),
    ];
    for (const item of photoRef.current)
      if (item.url.startsWith("blob:") && !next.some((nextItem) => nextItem.url === item.url))
        URL.revokeObjectURL(item.url);
    if (retainQueued)
      for (const item of photoRef.current)
        if (!next.some((value) => value.id === item.id))
          void draftFile(PHOTOS_KEY, item.id, "delete").catch(() => {});
    photoRef.current = next;
    // eslint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- the photo draft clears only after the sent message is confirmed in the transcript
    setPhotos(next);
    localStorage.setItem(
      PHOTOS_KEY,
      JSON.stringify(
        retainQueued
          ? next.map(attachmentRecovery)
          : next.flatMap((item) => (item.photo ? [item.photo] : [])),
      ),
    );
    for (const listener of attachmentListeners.current) listener();
  }
  const restoreAttachments = useEffectEvent((next: DraftPhoto[]) => setAttachments(next));
  const uploadRestored = useEffectEvent(() => uploadPending());
  const reportRestoreError = useEffectEvent(() =>
    onError("Saved attachment bytes could not be read. Your draft records are retained."),
  );
  useEffect(() => {
    if (!retainQueued) return;
    let active = true;
    void Promise.all(
      photoRef.current
        .filter((item) => (item.photo as { needsReattach?: boolean })?.needsReattach)
        .map(async (item) => {
          const file = await draftFile(PHOTOS_KEY, item.id, "read");
          if (!active || !file) return;
          restoreAttachments(
            photoRef.current.map((current) =>
              current.id === item.id && current.photo === item.photo
                ? // restoreAttachments delegates to setAttachments, which revokes replaced and removed blob URLs.
                  // react-doctor-disable-next-line react-doctor/no-create-object-url-without-revoke
                  { id: item.id, name: item.name, file, url: URL.createObjectURL(file) }
                : current,
            ),
          );
        }),
    )
      .then(() => {
        if (active) void uploadRestored();
      })
      .catch(() => {
        if (active) reportRestoreError();
      });
    return () => {
      active = false;
    };
  }, [PHOTOS_KEY, retainQueued]);
  function removePhoto(id: string) {
    const item = photoRef.current.find((item) => item.id === id);
    transfers.current.get(id)?.();
    if (item?.photo?.url.startsWith("/api/photo?"))
      void post("/api/photo/discard", { id: item.photo.id }).catch((error) =>
        onError(
          error instanceof Error ? error.message : "The unused upload could not be released.",
        ),
      );
    setAttachments(photoRef.current.filter((item) => item.id !== id));
  }
  useEffect(
    () => () => {
      for (const abort of transfers.current.values()) abort();
      for (const item of photoRef.current)
        if (item.url.startsWith("blob:")) URL.revokeObjectURL(item.url);
    },
    [],
  );

  // Staging is independent of the current run: pasted images never disappear while work runs.
  // Upload one at a time through the supplied transport, retaining failures for retry.
  async function uploadPending() {
    if (processing.current) return;
    processing.current = true;
    try {
      let item: DraftPhoto | undefined;
      while (
        (item = photoRef.current.find(
          (item) => item.file && !item.photo && !item.error && !item.uploading,
        ))
      ) {
        const current = item;
        setAttachments(
          photoRef.current.map((item) =>
            item.id === current.id
              ? { ...item, uploading: true, phase: "Preparing image…", progress: undefined }
              : item,
          ),
        );
        try {
          let prepared = current.prepared ?? current.file!;
          if (!current.prepared && current.file!.type.startsWith("image/")) {
            // eslint-disable-next-line react-doctor/async-await-in-loop -- photos share one attachment list and each image is prepared before the next upload starts
            prepared = await prepareImage(current.file!, modelIdRef.current);
          }
          if (!photoRef.current.some((item) => item.id === current.id)) continue;
          setAttachments(
            photoRef.current.map((item) =>
              item.id === current.id
                ? { ...item, prepared, phase: "Uploading…", progress: 0 }
                : item,
            ),
          );
          const transfer = upload(prepared, (progress) =>
            setAttachments(
              photoRef.current.map((item) =>
                item.id === current.id
                  ? {
                      ...item,
                      progress,
                      phase:
                        progress >= 1
                          ? "Finishing upload…"
                          : `Uploading ${Math.floor(progress * 100)}%`,
                    }
                  : item,
              ),
            ),
          );
          transfers.current.set(current.id, transfer.abort);
          // eslint-disable-next-line react-doctor/async-await-in-loop -- the shared attachment list records this upload before the next file starts
          const photo = await transfer.done;
          if (photoRef.current.some((item) => item.id === current.id)) {
            setAttachments(
              photoRef.current.map((item) =>
                item.id === current.id ? completeAttachment({ ...current, prepared }, photo) : item,
              ),
            );
          } else {
            void post("/api/photo/discard", { id: photo.id }).catch(() => {});
          }
        } catch (error) {
          if (!photoRef.current.some((item) => item.id === current.id)) continue;
          const message = error instanceof Error ? error.message : "Photo upload failed.";
          setAttachments(
            photoRef.current.map((item) =>
              item.id === current.id ? { ...item, uploading: false, error: message } : item,
            ),
          );
          onError(message);
        } finally {
          transfers.current.delete(current.id);
        }
      }
    } finally {
      processing.current = false;
    }
  }
  async function attach(files: FileList | File[] | null) {
    if (!files?.length) return;
    if (sending) {
      onError("Wait for this message to send, then attach your photo.");
      return;
    }
    const batch = Array.from(files);
    setReadingFiles((count) => count + 1);
    try {
      const valid = batch.map(normalizeImage).filter((file) => {
        if (file.size && file.size <= 50 * 1024 * 1024) return true;
        onError("Tot accepts files up to 50 MiB. Choose a nonempty file within that limit.");
        return false;
      });
      for (const file of await distinctImages(valid)) {
        if (
          photoRef.current.filter((item) => !staged.current.has(item.id)).length >= MAX_PHOTO_COUNT
        ) {
          onError(`Tot accepts up to ${MAX_PHOTO_COUNT} attachments per message.`);
          break;
        }
        const id = crypto.randomUUID();
        if (retainQueued) {
          try {
            // Persist each draft attachment before exposing it in the ordered recovery list.
            // react-doctor-disable-next-line react-doctor/async-await-in-loop
            await draftFile(PHOTOS_KEY, id, "write", file);
          } catch {
            onError(
              "The attachment is kept in this window, but browser storage could not save its bytes. Keep Tot open until it uploads.",
            );
          }
        }
        setAttachments([
          ...photoRef.current,
          {
            id,
            name: file.name || "Screenshot.png",
            url: URL.createObjectURL(file),
            file,
          },
        ]);
      }
      void uploadPending();
    } catch (error) {
      onError(error instanceof Error ? error.message : "The pasted photo could not be read.");
    } finally {
      setReadingFiles((count) => count - 1);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  // Large clipboard text becomes a pasted-text.txt file through the existing upload path, so the
  // exact text reaches T3 as an attachment instead of a wall in the transcript. The rule and the
  // 32 KiB threshold are T3's (see lib/text-paste.ts). A paste longer than the message limit is
  // always attached: kept inline, the editor would silently cut it.
  function foldPastedText(
    text: string,
    selection: { start: number; end: number },
    bypass: boolean,
    draft: string,
  ) {
    const wouldExceedInputLimit = wouldTextPasteExceedLimit({
      valueLength: draft.length,
      selection,
      textLength: text.length,
      maxLength: MAX_DRAFT,
    });
    if (
      pastedTextDisposition({
        text,
        canAttach: true,
        bypassAutoAttachment: bypass && !wouldExceedInputLimit,
        wouldExceedInputLimit,
      }) === "inline"
    )
      return false;
    if (sending) {
      onError("Wait for this message to send, then paste again. Your clipboard is unchanged.");
      return true;
    }
    const file = new File(
      [text],
      nextPastedTextFileName(photoRef.current.map((item) => item.name)),
      { type: "text/plain;charset=utf-8" },
    );
    if (photoRef.current.length >= MAX_PHOTO_COUNT || file.size > MAX_FILE_BYTES) {
      if (!wouldExceedInputLimit) return false;
      onError(
        photoRef.current.length >= MAX_PHOTO_COUNT
          ? `Tot accepts up to ${MAX_PHOTO_COUNT} attachments per message. Remove one, then paste again.`
          : "Pasted text is too large to attach. Your clipboard is unchanged; save a smaller excerpt as a file.",
      );
      return true;
    }
    setAttachments([
      ...photoRef.current,
      { id: crypto.randomUUID(), name: file.name, url: "", file },
    ]);
    void uploadPending();
    return true;
  }

  const retry = (id: string) => {
    setAttachments(
      photoRef.current.map((item) => (item.id === id ? { ...item, error: undefined } : item)),
    );
    void uploadPending();
  };
  return {
    photos: photos.filter((item) => !staged.current.has(item.id)),
    stage: (ids: readonly string[]) => {
      ids.forEach((id) => staged.current.add(id));
      setAttachments([...photoRef.current]);
    },
    restore: (ids: readonly string[]) => {
      ids.forEach((id) => staged.current.delete(id));
      setAttachments([...photoRef.current]);
    },
    release: (ids: readonly string[]) => {
      ids.forEach((id) => staged.current.delete(id));
      const released = new Set(ids);
      setAttachments(photoRef.current.filter((item) => !released.has(item.id)));
    },
    getPhoto: (id: string) => photoRef.current.find((item) => item.id === id),
    readingFiles,
    fileInput,
    setAttachments,
    removePhoto,
    attach,
    foldPastedText,
    readyPhotos: (ids: readonly string[]) =>
      awaitAttachments(ids, {
        current: () => photoRef.current,
        subscribe: (listener) => {
          attachmentListeners.current.add(listener);
          return () => {
            attachmentListeners.current.delete(listener);
          };
        },
      }),
    retry,
  };
}

export function useDurableDraft(storageKey = "tot:draft") {
  const DRAFT_KEY = machineStorageKey(storageKey);
  const [draft, setDraft] = useState(() => localStorage.getItem(DRAFT_KEY) ?? "");
  // The draft is durable on the same key as before, but written when typing pauses, on blur, on
  // hide and on unmount rather than on every keystroke. Clearing writes at once.
  const pendingDraft = useRef<string | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushDraft = useStableCallback(() => {
    clearTimeout(draftTimer.current);
    const value = pendingDraft.current;
    if (value === null) return;
    pendingDraft.current = null;
    if (value) localStorage.setItem(DRAFT_KEY, value);
    else localStorage.removeItem(DRAFT_KEY);
  });
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushDraft();
    };
    window.addEventListener("pagehide", flushDraft);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flushDraft);
      document.removeEventListener("visibilitychange", onHide);
      flushDraft();
    };
  }, [flushDraft]);

  function update(value: string) {
    // eslint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- the text draft clears only after the sent message is confirmed in the transcript
    setDraft(value);
    pendingDraft.current = value;
    if (!value) {
      flushDraft();
      return;
    }
    clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(flushDraft, 250);
  }

  return { draft, update, flushDraft };
}

export function useComposerSize(ref: RefObject<HTMLTextAreaElement | null>, draft: string) {
  // Without field-sizing support a textarea stays one row; size it to its content within the CSS bounds.
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input || getComputedStyle(input).getPropertyValue("field-sizing") === "content") return;
    const measure = () => {
      input.style.flexBasis = "auto";
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
    };
    let width = input.getBoundingClientRect().width;
    measure();
    const observer = new ResizeObserver(() => {
      const nextWidth = input.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      measure();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [draft, ref]);
}

function useComposerStop(
  gate: ReturnType<typeof useComposerGate>,
  onError: ComposerProps["onError"],
  onSent: ComposerProps["onSent"],
) {
  const stopPending = useRef(false);
  const [stopping, setStopping] = useState(false);
  async function stop() {
    if ((!gate.activeRunId && !gate.agentRunId) || stopPending.current) return;
    stopPending.current = true;
    setStopping(true);
    try {
      if (gate.activeRunId)
        await confirmedStop("/api/interrupt", {
          workId: gate.activeWorkId!,
          runId: gate.activeRunId,
        });
      else
        await confirmedStop("/api/agent/stop", {
          threadId: gate.agentThreadId!,
          runId: gate.agentRunId!,
          ...(gate.agentEnvironmentId ? { environmentId: gate.agentEnvironmentId } : {}),
        });
      onSent();
    } catch (e) {
      onError(e instanceof Error ? e.message : "The work was not stopped.");
    } finally {
      setStopping(false);
      stopPending.current = false;
    }
  }

  return { stopping, stop };
}

export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(
  { name, onError, onSent, sendMessage, onSubmitted, replyTo, onClearReply, attachRef, compact },
  forwardedRef,
) {
  probe("Composer", "composer");
  const store = useTotStore();
  const gate = useComposerGate();
  const mobile = useMediaQuery("(pointer: coarse)");
  const { blocked } = gate;
  const ref = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(forwardedRef, () => ref.current!, []);
  const REQUEST_KEY = machineStorageKey("tot:requestId");
  const REQUEST_REPLY_KEY = machineStorageKey("tot:requestReplyTo");
  const REQUEST_SNAPSHOT_KEY = machineStorageKey("tot:requestSnapshot");
  const { draft, update, flushDraft } = useDurableDraft();
  const [dispatchId, setDispatchId] = useState<string | null>(null);
  const sending = useStoreSelector(
    (state) =>
      dispatchId !== null &&
      !chatSubmissionAcknowledged(dispatchId, state.work, state.echoes, state.thread),
  );
  const submitting = useRef<string | boolean>(false);
  const [submission] = useState(() => ({ current: readRequestSnapshot(REQUEST_SNAPSHOT_KEY) }));
  const { stopping, stop } = useComposerStop(gate, onError, onSent);
  const {
    photos,
    readingFiles,
    fileInput,
    setAttachments,
    removePhoto,
    attach,
    foldPastedText,
    retry,
  } = useAttachmentDraft(gate.modelId, sending, onError);
  const { dragging, handlers: dropHandlers } = useComposerDropTarget(attach);
  // T3 arms the paste-as-text shortcut for one second; the paste that follows stays inline.
  const pasteAsTextUntil = useRef(0);
  const [viewing, setViewing] = useState<DraftPhoto | null>(null);
  const { uploading, overBudget, canSend, stopAction } = composerGates(
    draft,
    photos,
    readingFiles,
    blocked,
    sending,
    Boolean(gate.activeRunId || gate.agentRunId),
  );
  if (attachRef) attachRef.current = (files) => void attach(files);

  useComposerSize(ref, draft);

  const clearReplyRef = useRef(onClearReply);
  useEffect(() => {
    clearReplyRef.current = onClearReply;
  }, [onClearReply]);
  // Ordinary threads use T3's composer without Tot's old per-update reply mode.
  useEffect(() => {
    if (replyTo && !replyTo.goalWorkId) clearReplyRef.current?.();
  }, [replyTo]);
  const confirmSubmission = useStableCallback(() => {
    const { messages, echoes, work, thread } = store.getState();
    if (
      typeof submitting.current === "string" &&
      chatSubmissionAcknowledged(submitting.current, work, echoes, thread)
    ) {
      const acknowledgedId = submitting.current;
      setDispatchId((current) => (current === acknowledgedId ? null : current));
      submitting.current = false;
    }
    const entry = submission.current;
    if (!entry) return;
    const confirmed = (message: (typeof messages)[number]) =>
      message.localDelivery !== "sending" &&
      message.localDelivery !== "unconfirmed" &&
      matchesOutgoingMessage(entry, message);
    if (!messages.some(confirmed) && !echoes.some(confirmed)) return;
    setDispatchId((current) => (current === entry.id ? null : current));
    if (submitting.current === entry.id) submitting.current = false;
    submission.current = null;
    if (localStorage.getItem(REQUEST_KEY) === entry.id) {
      localStorage.removeItem(REQUEST_KEY);
      localStorage.removeItem(REQUEST_REPLY_KEY);
      localStorage.removeItem(REQUEST_SNAPSHOT_KEY);
    }
    const scope = replyScopeFor(replyTo);
    if (
      photos.every((item) => item.photo) &&
      outgoingFingerprint({
        text: draft,
        photos: photos.map((item) => item.photo!),
        replyTo: scope,
        goalWorkId: replyTo?.goalWorkId,
      }) === outgoingFingerprint(entry)
    ) {
      clearReplyRef.current?.();
      update("");
      setAttachments([]);
    }
  });
  // Checked when the transcript changes and when the draft, files or reply target do.
  useEffect(() => store.subscribe(confirmSubmission), [store, confirmSubmission]);
  useEffect(() => {
    confirmSubmission();
  }, [draft, photos, replyTo, confirmSubmission]);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend || submitting.current) return;
    submitting.current = true;
    let sentId: string | null = null;
    try {
      await sendMessage(
        {
          text: draft,
          photos: photos.map((item) => item.photo!),
          replyTo: replyScopeFor(replyTo),
          goalWorkId: replyTo?.goalWorkId,
        },
        (entry) => {
          submission.current = entry;
          sentId = entry.id;
          submitting.current = entry.id;
          setDispatchId(entry.id);
          localStorage.setItem(REQUEST_KEY, entry.id);
          localStorage.setItem(REQUEST_REPLY_KEY, JSON.stringify(entry.replyTo));
          localStorage.setItem(REQUEST_SNAPSHOT_KEY, JSON.stringify(entry));
          update("");
          setAttachments([]);
          onClearReply?.();
          onSubmitted?.();
        },
      );
      onSent();
    } catch (e) {
      setDispatchId((current) => (current === sentId ? null : current));
      onError(e instanceof Error ? e.message : "The message was not sent.");
    } finally {
      if (submitting.current === true || submitting.current === sentId) submitting.current = false;
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isPasteAsTextShortcut(event.nativeEvent, macPlatform))
      pasteAsTextUntil.current = Date.now() + 1000;
    if (composerEnterSubmits(event.nativeEvent, mobile)) {
      event.preventDefault();
      void submit();
    }
  }

  const locked = composerLock(gate.modelLocked || sending);
  const placeholder = composerPlaceholder(blocked, name);
  const notice = composerNotice(overBudget);
  const primaryLabel = stopAction ? "Stop the current work" : "Send message";
  const clearReply = () => {
    onClearReply?.();
    ref.current?.focus();
  };
  const previews = (
    <div className="tot-composer-previews">
      {replyTo?.goalWorkId && (
        <ComposerReply replyTo={replyTo} name={name} sending={sending} onClear={clearReply} />
      )}
      <ComposerAttachments
        photos={photos}
        sending={sending}
        onRemove={removePhoto}
        onRetry={retry}
        onOpen={setViewing}
      />
    </div>
  );
  // Preserve T3's editor/toolbar hierarchy with a stable footprint, per Pete's preference.

  return (
    // eslint-disable-next-line react-doctor/no-noninteractive-element-interactions -- pointer-only focus retention and file drop; keyboard users submit and attach through the form's controls
    <form
      data-chat-composer-form
      className="tot-composer-form pointer-events-auto"
      onBlurCapture={flushDraft}
      // Pressing toolbar gaps keeps the editor focused.
      onMouseDown={(event) => {
        if (
          event.button === 0 &&
          !(event.target as Element).closest(
            "textarea, input, button, a, [tabindex], [role=button], [role=combobox], [role=menuitem], [role=option]",
          )
        )
          event.preventDefault();
      }}
      onSubmit={submit}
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
      {!compact && previews}
      <InputGroup
        data-chat-composer-main-surface
        data-dragging={dragging || undefined}
        style={{ backgroundColor: "var(--tot-composer-surface)" }}
        className={cn(
          "tot-composer-main rounded-2xl border-border bg-card transition-colors",
          "has-[[data-slot=input-group-control]:focus-visible]:border-border has-[[data-slot=input-group-control]:focus-visible]:ring-0",
          // InputGroup tints itself whenever any inner control is disabled (an empty draft's Send, the
          // locked model picker). The composer keeps one quiet surface in every state instead.
          "has-disabled:bg-card has-disabled:opacity-100 dark:has-disabled:bg-card",
        )}
      >
        <ComposerDropTarget dragging={dragging} />
        {compact && (
          <ComposerAttachments
            photos={photos.slice(0, 1)}
            sending={sending}
            onRemove={(id) => {
              removePhoto(id);
              ref.current?.focus({ preventScroll: true });
            }}
            onRetry={retry}
            onOpen={setViewing}
          />
        )}
        <label htmlFor="composer" className="sr-only">
          {`Message ${name}`}
        </label>
        <InputGroupTextarea
          id="composer"
          ref={ref}
          value={draft}
          enterKeyHint={mobile ? "enter" : "send"}
          aria-describedby={notice ? "composer-notice" : undefined}
          onChange={(e) => update(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const bypass = Date.now() <= pasteAsTextUntil.current;
            pasteAsTextUntil.current = 0;
            const files = clipboardImages(event.clipboardData);
            const input = event.currentTarget;
            const text = event.clipboardData.getData("text/plain");
            const selection = { start: input.selectionStart, end: input.selectionEnd };
            if (!files.length) {
              // Ordinary text paste keeps native caret/undo behavior.
              if (text && foldPastedText(text, selection, bypass, draft)) event.preventDefault();
              return;
            }
            event.preventDefault();
            if (text && !sending && !foldPastedText(text, selection, bypass, draft)) {
              const start = input.selectionStart,
                end = input.selectionEnd;
              update((draft.slice(0, start) + text + draft.slice(end)).slice(0, MAX_DRAFT));
              requestAnimationFrame(() =>
                input.setSelectionRange(start + text.length, start + text.length),
              );
            }
            void attach(files);
          }}
          placeholder={placeholder}
          maxLength={MAX_DRAFT}
          rows={1}
          data-tot-composer-editor=""
          className="max-h-[min(12rem,calc(var(--tot-viewport-height,100dvh)*0.32))] min-h-12 px-4 pt-3.5 pb-2 text-sm leading-relaxed placeholder:text-muted-foreground/80"
        />
        <ComposerNotice notice={notice} overBudget={overBudget} />
        <ComposerToolbar
          draftDetails={
            compact && (photos.length > 1 || replyTo?.goalWorkId) ? (
              <CompactDraftDetails>{previews}</CompactDraftDetails>
            ) : undefined
          }
          locked={locked}
          canReconcile={gate.reconcile}
          onError={onError}
          onSent={onSent}
          uploading={uploading}
          blocked={blocked}
          sending={sending}
          starting={gate.starting}
          onAttach={() => fileInput.current?.click()}
          stopAction={stopAction}
          stopping={stopping}
          canSend={canSend}
          onStop={() => void stop()}
          label={primaryLabel}
          editorRef={ref}
        />
      </InputGroup>
      <PastedTextViewer
        item={viewing}
        onOpenChange={(open) => {
          if (!open) setViewing(null);
        }}
      />
    </form>
  );
});
