import { useEffect, useRef, useState } from "react";
import { ChatAccessRequired, ChatAcceptanceUnknown } from "@/lib/chat/rpc";
import { useDirectChat } from "./chat-context";
import { post } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { useStoreSelector } from "@/state/selectors";
import {
  RealtimeVoicePeer,
  VoiceInputTurns,
  voiceResponse,
  type VoiceEvent,
} from "@/lib/chat/live-voice";

type CallStatus = "closed" | "connecting" | "connected" | "closing" | "disconnected";
type VoiceDisplay = {
  status: CallStatus;
  muted: boolean;
  listening: boolean;
  speaking: boolean;
  caption: string;
  speaker?: "You" | "Tot";
  work?: string;
  notice?: string;
};
const closed: VoiceDisplay = {
  status: "closed",
  muted: false,
  listening: false,
  speaking: false,
  caption: "",
};

export function LiveVoiceControls() {
  const session = useDirectChat();
  const paused = useStoreSelector((state) => state.meta?.coordinator?.backend === "paused");
  const [display, setDisplay] = useState<VoiceDisplay>(closed);
  const call = useRef<{ end: () => void; finish: () => void; toggleMute: () => void } | null>(null);

  useEffect(() => {
    if (paused) call.current?.end();
    return () => call.current?.end();
  }, [session, paused]);

  function open() {
    if (!session || paused || call.current) return;
    const chat = session;
    let state: VoiceDisplay = { ...closed, status: "connecting" };
    let generating = false;
    let awaitingCommit = false;
    let waiting = false;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let accessLost = false;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    let submission = Promise.resolve();
    const input = new VoiceInputTurns();
    const pending: string[] = [];

    function show(changes: Partial<VoiceDisplay>) {
      state = { ...state, ...changes };
      setDisplay(state);
    }

    function refreshIdle() {
      clearTimeout(idle);
      if (
        !stopped &&
        state.status === "connected" &&
        !generating &&
        !state.listening &&
        !state.speaking &&
        !awaitingCommit &&
        !input.hasUnfinished &&
        !pending.length
      )
        idle = setTimeout(() => end("Voice ended after 90 seconds of quiet."), 90_000);
    }

    function syncWork() {
      if (stopped) return;
      const id = pending[0];
      const projection = chat.getState().projection;
      const run = projection?.runs.findLast((run) => run.userMessageId === id);
      const needsInput = run?.status === "waiting";
      const work = id ? (needsInput ? "Tot needs your input" : "Tot is working") : undefined;
      if (state.work !== work) show({ work });
      if (!id || generating || state.listening || state.speaking || state.status !== "connected")
        return;
      let text: string;
      if (needsInput) {
        if (waiting) return;
        waiting = true;
        text = "Tot needs your input. Use the controls in this chat to respond.";
      } else if (
        run &&
        ["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(run.status)
      ) {
        const reply = projection?.messages.findLast(
          (message) =>
            message.runId === run.id &&
            message.role === "assistant" &&
            !message.streaming &&
            message.text.trim(),
        );
        text =
          reply?.text ??
          (run.status === "completed"
            ? "The turn finished. You can review it in the thread."
            : "The turn ended early. You can review it in the thread.");
        pending.shift();
        waiting = false;
      } else {
        return;
      }
      generating = true;
      show({ caption: "", speaker: "Tot" });
      peer.send(voiceResponse(text));
      refreshIdle();
    }

    function end(reason?: string) {
      if (stopped) return;
      stopped = true;
      clearTimeout(idle);
      clearTimeout(closeTimer);
      release();
      peer.close();
      call.current = null;
      setDisplay(reason ? { ...closed, status: "disconnected", notice: reason } : closed);
    }

    function finish() {
      if (state.status !== "connected" || (!awaitingCommit && !input.hasUnfinished)) {
        end();
        return;
      }
      peer.setMuted(true);
      if (generating) peer.send({ type: "response.cancel" });
      if (generating || state.speaking) peer.send({ type: "output_audio_buffer.clear" });
      show({ status: "closing" });
      closeTimer = setTimeout(
        () => end("A voice turn could not finish transcribing. You can try again."),
        5000,
      );
    }

    function event(event: VoiceEvent) {
      if (stopped) return;
      const id = typeof event.item_id === "string" ? event.item_id : "";
      const delta = typeof event.delta === "string" ? event.delta : "";
      switch (event.type) {
        case "session.created":
          show({ status: "connected" });
          break;
        case "input_audio_buffer.speech_started":
          if (state.status !== "connected") break;
          awaitingCommit = true;
          show({ listening: !state.muted, speaker: "You", caption: "" });
          if (generating) peer.send({ type: "response.cancel" });
          if (generating || state.speaking) peer.send({ type: "output_audio_buffer.clear" });
          break;
        case "input_audio_buffer.speech_stopped":
          show({ listening: false });
          break;
        case "input_audio_buffer.committed":
          if (id) {
            awaitingCommit = false;
            input.commit(id);
          }
          break;
        case "conversation.item.input_audio_transcription.delta":
          if (delta)
            show({
              speaker: "You",
              caption: ((state.speaker === "You" ? state.caption : "") + delta).slice(-400),
            });
          break;
        case "conversation.item.input_audio_transcription.completed":
        case "conversation.item.input_audio_transcription.failed": {
          const text = typeof event.transcript === "string" ? event.transcript.trim() : "";
          const turns = input.finish(id, text);
          if (!turns) break;
          show(
            text
              ? { speaker: "You", caption: (turns.at(-1) ?? text).slice(-400), notice: undefined }
              : { notice: "Tot couldn’t understand that turn. Try saying it again." },
          );
          for (const text of turns) {
            const messageId = crypto.randomUUID();
            pending.push(messageId);
            submission = submission.then(async () => {
              try {
                await chat.sendVoiceTurn(messageId, text, { defer: accessLost });
              } catch (error) {
                if (error instanceof ChatAccessRequired) {
                  accessLost = true;
                  end(
                    "Tot access changed. Reconnect to continue. Review saved voice turns in chat.",
                  );
                  return;
                }
                if (!(error instanceof ChatAcceptanceUnknown)) {
                  const index = pending.indexOf(messageId);
                  if (index >= 0) pending.splice(index, 1);
                }
                if (!stopped) {
                  const saved = chat
                    .getState()
                    .pendingSends.some((item) => item.command.messageId === messageId);
                  show({
                    notice: saved
                      ? "Voice turn saved. Check its delivery in the thread."
                      : "This voice turn could not be saved. Try saying it again.",
                  });
                  syncWork();
                  refreshIdle();
                }
              }
            });
          }
          if (state.status === "closing" && !awaitingCommit && !input.hasUnfinished) end();
          break;
        }
        case "response.output_audio_transcript.delta":
          if (delta && !state.listening)
            show({
              speaker: "Tot",
              caption: ((state.speaker === "Tot" ? state.caption : "") + delta).slice(-400),
            });
          break;
        case "output_audio_buffer.started":
          show({ speaking: true });
          break;
        case "output_audio_buffer.stopped":
        case "output_audio_buffer.cleared":
          show({ speaking: false });
          break;
        case "response.done":
          generating = false;
          if ((event.response as { status?: unknown } | undefined)?.status === "failed")
            show({ notice: "Tot’s reply is in chat. Voice playback failed." });
          break;
        case "error":
          if (
            (event.error as { code?: unknown } | undefined)?.code !== "response_cancel_not_active"
          )
            end("Voice couldn’t continue. The conversation is still in chat.");
          break;
      }
      syncWork();
      refreshIdle();
    }

    const peer = new RealtimeVoicePeer(
      async (sdp, signal) => {
        const reply = await post<{ sdp: string }>(
          "/api/voice/session",
          { sdp, mode: "realtime" },
          signal,
        );
        return reply.sdp;
      },
      event,
      end,
    );
    const release = chat.subscribe(syncWork);
    call.current = {
      end,
      finish,
      toggleMute() {
        peer.setMuted(!state.muted);
        show({ muted: !state.muted, listening: false });
      },
    };
    setDisplay(state);
    void peer.start();
  }

  if (!session) return null;
  if (display.status === "closed")
    return (
      <Button type="button" size="sm" variant="ghost" disabled={paused} onClick={open}>
        Start voice
      </Button>
    );

  return (
    <section aria-label="Live Voice" className="flex min-w-0 flex-col gap-1 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div role="status" className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">
            {display.status === "connecting"
              ? "Connecting voice"
              : display.status === "connected"
                ? "Voice connected"
                : display.status === "closing"
                  ? "Finishing voice turn"
                  : "Voice disconnected"}
          </span>
          {display.status === "connected" && (
            <span className="text-xs text-muted-foreground">
              {display.muted ? "Mic muted" : display.listening ? "You’re speaking" : "Mic on"}
              {display.speaking && " · Tot speaking"}
            </span>
          )}
        </div>
        <div className="flex shrink-0 gap-1">
          {display.status === "connected" && (
            <Button size="sm" variant="ghost" onClick={() => call.current?.toggleMute()}>
              {display.muted ? "Unmute" : "Mute"}
            </Button>
          )}
          {display.status === "disconnected" && (
            <Button size="sm" variant="outline" onClick={open} disabled={paused}>
              Resume
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={display.status === "closing"}
            onClick={() => (call.current ? call.current.finish() : setDisplay(closed))}
          >
            End voice
          </Button>
        </div>
      </div>
      {display.work && <p className="text-xs font-medium">{display.work}</p>}
      {display.notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {display.notice}
        </p>
      )}
      {display.caption && (
        <p className="line-clamp-3 text-sm">
          <strong>{display.speaker}</strong> {display.caption}
        </p>
      )}
    </section>
  );
}
