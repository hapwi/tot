import { useEffect, useRef, useState, type RefObject } from "react";
import { useDirectChat, useDirectChatState } from "./chat-context";
import { activeChatRun, chatMessageCommand, type MessageCommand } from "@/lib/chat/session";
import { usePreferences } from "@/components/preferences";
import { useTotStore } from "@/state/tot-store";
import { apiFetch } from "@/lib/machines";
import { post, type Photo } from "@/lib/api";
import { linkNativeInput } from "@/lib/native-input-link";
import { totClientToken } from "@/lib/work-area-client";
import { importFramedDraft, type NativeDraftPhoto } from "@/lib/chat/draft";
import {
  ComposerAttachments,
  ComposerToolbar,
  useAttachmentDraft,
  useComposerSize,
  useDurableDraft,
} from "@/components/composer";
import { InputGroup, InputGroupTextarea } from "@/components/ui/input-group";
import { Button } from "@/components/ui/button";
import { PastedTextViewer } from "@/components/pasted-text-viewer";
import type { DraftPhoto } from "@/components/composer-attachments";

export function DirectComposer({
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
  const state = useDirectChatState();
  const shell = useTotStore();
  const { prefs } = usePreferences();
  useState(() => { importFramedDraft(localStorage,session.environmentId,session.thread.threadId); return null; });
  const { draft, update, flushDraft } = useDurableDraft();
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const [queue, setQueue] = useState(false);
  const [viewing, setViewing] = useState<DraftPhoto | null>(null);
  const uploads = useRef(new Map<string, MessageCommand["attachments"][number]>());
  const lastCleared = useRef<string | null>(null);
  const active = activeChatRun(state.projection);
  const attachments = useAttachmentDraft(
    typeof state.projection?.thread.modelSelection.model === "string" ? state.projection.thread.modelSelection.model : undefined,
    busy,
    onError,
  );
  const { photos, setAttachments, readingFiles, fileInput, attach, removePhoto, retry } =
    attachments;
  useComposerSize(editorRef, draft);
  useEffect(() => {
    attachRef.current = (files) => void attach(files);
    return () => {
      attachRef.current = null;
    };
  }, [attachRef, attach]);
  useEffect(() => {
    const accepted = state.accepted;
    if (!accepted || lastCleared.current === accepted.messageId) return;
    lastCleared.current = accepted.messageId;
    if (draft === accepted.text) {
      update("");
      setAttachments([]);
    }
  }, [state.accepted, draft, update, setAttachments]);
  useEffect(() => {
    if (stopping && active?.id !== stopping) setStopping(null);
  }, [active?.id, stopping]);
  const blocked =
    state.status !== "live"
      ? "Reconnecting to Tot…"
      : state.pending && state.pending.phase !== "accepted"
        ? "Checking message acceptance…"
        : null;
  const ready = Boolean(
    !blocked &&
    !busy &&
    draft.trim().length + photos.length > 0 &&
    !readingFiles &&
    photos.every((photo) => photo.photo && !photo.error),
  );
  const report = (error: unknown) =>
    onError(error instanceof Error ? error.message : "Tot could not complete the request.");

  async function nativeAttachment(photo: Photo) {
    const saved=photo as NativeDraftPhoto;
    if(saved.needsReattach)throw new Error(`Reattach ${photo.name} before sending. Its original draft record is retained.`);
    if(saved.nativeAttachmentId&&saved.environmentId===session.environmentId)return {type:photo.type??"file",id:saved.nativeAttachmentId,name:photo.name,mimeType:photo.mimeType,sizeBytes:photo.sizeBytes};
    const cached = uploads.current.get(photo.id);
    if (cached) return cached;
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
    const source = photo.url.startsWith("data:image/") ? await fetch(photo.url) : await apiFetch(photo.url);
    if (!source.ok) throw new Error("The saved attachment is unavailable. Your draft is retained.");
    const response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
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

  async function send() {
    if (!ready || !state.projection || busy) return;
    setBusy(true);
    flushDraft();
    try {
      const uploaded = await Promise.all(photos.map((photo) => nativeAttachment(photo.photo!)));
      const command = chatMessageCommand({
        thread: state.projection.thread,
        text: draft,
        attachments: uploaded,
        activeRunId: active?.id,
        queue,
      });
      await session.send(command);
      onSubmitted();
      const environmentId = shell.getState().meta?.coordinator?.session?.environmentId;
      if (environmentId) {
        const failure = await linkNativeInput(
          { id: command.messageId, threadId: session.thread.threadId, environmentId },
          { clientToken: totClientToken, post },
        );
        if (failure)
          onError(
            failure.retry
              ? `Message sent. Its work-area link could not be saved: ${failure.detail}`
              : "Message sent; its task is open in another window.",
          );
      }
      void shell.refresh();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    if (!active || stopping) return;
    const id = active.id;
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
      report(error); /* Retain the run identity until its stream confirms the stop. */
    }
  }
  return (
    <div className="pointer-events-auto">
      {state.pending?.phase === "unconfirmed" && (
        <div
          role="status"
          className="mb-2 flex items-center justify-between gap-3 rounded-xl border bg-background p-3 text-xs"
        >
          <span>Message acceptance is unconfirmed. Your draft is saved.</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void session.reconcile().catch(report)}
          >
            Check status
          </Button>
        </div>
      )}
      {active && (
        <div className="mb-1 flex justify-end gap-1 text-xs">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={!queue}
            onClick={() => setQueue(false)}
          >
            Steer
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={queue}
            onClick={() => setQueue(true)}
          >
            Queue
          </Button>
        </div>
      )}
      <form
        data-chat-composer-form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (event.dataTransfer.files.length) {
            event.preventDefault();
            void attach(event.dataTransfer.files);
          }
        }}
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
        <InputGroup
          data-chat-composer-main-surface
          className="tot-composer-main rounded-3xl border-border bg-card has-disabled:opacity-100 has-disabled:bg-card dark:has-disabled:bg-card"
        >
          <ComposerAttachments
            photos={photos}
            sending={busy}
            onRemove={removePhoto}
            onRetry={retry}
            onOpen={setViewing}
          />
          <label htmlFor="composer" className="sr-only">
            Message {prefs.nickname || "Tot"}
          </label>
          <InputGroupTextarea
            id="composer"
            data-testid="composer-editor"
            ref={editorRef}
            value={draft}
            onChange={(event) => update(event.target.value)}
            onBlur={flushDraft}
            rows={1}
            maxLength={30000}
            placeholder={`Ask ${prefs.nickname || "Tot"} anything`}
            className="max-h-[min(13rem,32dvh)] min-h-10 px-4 pt-3 pb-1 text-base leading-relaxed md:text-sm"
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                void send();
              }
            }}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (files.length) {
                event.preventDefault();
                void attach(files);
              }
            }}
          />
          <ComposerToolbar
            locked={active ? "Applies after the active turn finishes." : null}
            canReconcile={false}
            onError={onError}
            onSent={() => void shell.refresh()}
            uploading={Boolean(readingFiles)}
            blocked={blocked}
            sending={busy}
            starting={state.status !== "live"}
            onAttach={() => fileInput.current?.click()}
            stopAction={Boolean(active && !draft.trim() && !photos.length)}
            stopping={Boolean(stopping)}
            canSend={ready}
            onStop={() => void stop()}
            label={active ? (queue ? "Queue message" : "Steer Tot") : "Send message"}
            editorRef={editorRef}
          />
        </InputGroup>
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
