import { createHash } from "node:crypto";
import { isRecord } from "./shared/json.ts";

const instructions = `You are Tot's spoken interface. Respond naturally in the caller's language. Keep replies concise by default. Give longer explanations when the caller asks or needs more detail. Listen through interruptions and leave room for the caller to finish.

Handle greetings and casual conversation directly. Delegate requests needing Tot's conversation history, projects, workers, personas, tools, current facts, reasoning or any action. Delegate material corrections and follow-ups as the caller makes them. Keep acknowledgements brief. Speak only verified results from Tot. Share the detail the caller needs and point to the thread for the full result. For approvals or structured questions, direct the caller to the thread and its existing controls. Never claim work started or finished unless Tot confirmed it. Use supplied history as context. Delegate only in response to new speech from the caller.`;

function voiceError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

export const realtimeVoiceModel = "gpt-realtime-2.1";

async function startRealtimeVoice(sdp: string, key: string, instanceId: string) {
  const form = new FormData();
  form.set("sdp", sdp);
  form.set(
    "session",
    JSON.stringify({
      type: "realtime",
      model: realtimeVoiceModel,
      instructions:
        "Read the reply supplied by Tot. Speak naturally and concisely without adding new facts or taking actions.",
      output_modalities: ["audio"],
      audio: {
        input: {
          transcription: { model: "gpt-transcribe" },
          turn_detection: {
            type: "semantic_vad",
            eagerness: "auto",
            create_response: false,
            interrupt_response: false,
          },
        },
      },
    }),
  );
  let response: Response;
  try {
    response = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${key}`,
        "OpenAI-Safety-Identifier": createHash("sha256").update(instanceId).digest("hex"),
      },
    });
  } catch {
    throw voiceError(502, "Could not connect to OpenAI voice. Try again.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403 || response.status === 404)
      throw voiceError(503, "The Tot host’s OpenAI project needs access to GPT-Realtime-2.1.");
    if (response.status === 429)
      throw voiceError(429, "OpenAI limited new voice calls. Try again in a moment.");
    throw voiceError(502, `OpenAI could not start voice (HTTP ${response.status}).`);
  }
  const answer = await response.text();
  if (answer.length > 64_000 || !/^v=0\r?\n/.test(answer))
    throw voiceError(502, "OpenAI returned an invalid voice connection answer.");
  return { sdp: answer, model: realtimeVoiceModel };
}

export async function startLiveVoice(input: Record<string, unknown>, instanceId: string) {
  const { sdp, history } = input;
  if (typeof sdp !== "string" || !/^v=0\r?\n/.test(sdp) || sdp.length > 64_000)
    throw voiceError(400, "A valid WebRTC offer is required.");
  if (input.mode === "realtime") {
    const key = process.env.TOT_OPENAI_VOICE_API_KEY?.trim();
    if (!key)
      throw voiceError(503, "Set TOT_OPENAI_VOICE_API_KEY on the Tot host to enable voice.");
    return startRealtimeVoice(sdp, key, instanceId);
  }
  if (!Array.isArray(history) || history.length > 16)
    throw voiceError(400, "Invalid voice conversation history.");
  const messages = history.map((entry: unknown) => {
    if (
      !isRecord(entry) ||
      (entry.role !== "user" && entry.role !== "assistant") ||
      typeof entry.text !== "string" ||
      !entry.text.trim() ||
      entry.text.length > 500
    )
      throw voiceError(400, "Invalid voice conversation history.");
    return {
      type: "message",
      role: entry.role,
      content: [{ type: entry.role === "user" ? "input_text" : "output_text", text: entry.text }],
    };
  });
  const key = process.env.TOT_OPENAI_VOICE_API_KEY?.trim();
  if (!key) throw voiceError(503, "Live Voice needs an OpenAI project API key on the Tot host.");

  let response: Response;
  try {
    response = await fetch("https://api.openai.com/v1/live/sessions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "OpenAI-Safety-Identifier": createHash("sha256").update(instanceId).digest("hex"),
      },
      body: JSON.stringify({
        session: {
          model: "gpt-live-1.1",
          instructions,
          input: messages,
          store: false,
          delegation: { type: "client" },
          wake_policy: { type: "speech" },
          idle_timeout_s: 8,
          client: {
            data_channel: {
              allowed_client_events: ["session.commentary.append", "session.close"],
              allowed_server_events: [
                "session.started",
                "session.paused",
                "session.resumed",
                "session.closed",
                "session.input_transcript.delta",
                "session.output_transcript.delta",
                "session.delegation.created",
                "error",
              ].map((type) => ({ type })),
            },
          },
        },
        transport: { type: "webrtc", sdp },
      }),
    });
  } catch {
    throw voiceError(502, "Could not connect to OpenAI Live Voice. Try again.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403)
      throw voiceError(503, "The Tot host’s OpenAI key needs access to GPT-Live-1.1.");
    if (response.status === 429)
      throw voiceError(429, "OpenAI limited new voice sessions. Try again in a moment.");
    throw voiceError(502, `OpenAI could not start Live Voice (HTTP ${response.status}).`);
  }
  const answer: unknown = await response.json().catch(() => null);
  if (
    !isRecord(answer) ||
    !isRecord(answer.session) ||
    typeof answer.session.id !== "string" ||
    !isRecord(answer.transport) ||
    answer.transport.type !== "webrtc" ||
    typeof answer.transport.sdp !== "string" ||
    !/^v=0\r?\n/.test(answer.transport.sdp)
  )
    throw voiceError(502, "OpenAI returned an invalid Live Voice answer.");
  return { id: answer.session.id, sdp: answer.transport.sdp };
}
