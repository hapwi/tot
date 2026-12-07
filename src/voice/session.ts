import type WebSocket from "ws";
import { gptLiveUpstream, LiveVoiceCall, safetyIdentifier } from "./gpt-live.ts";
import {
  openAIVoiceUpstream,
  VoiceCall,
  type VoiceChat,
  type VoiceIdentity,
} from "./live-voice.ts";
import type { VoiceCallConfig } from "./settings.ts";

export function startVoiceCall(
  client: WebSocket,
  chat: VoiceChat,
  config: VoiceCallConfig,
  host: { key: string; readKey: () => string | undefined; instanceId: string },
  options: { onClose: () => void; identity: VoiceIdentity },
) {
  if (config.engine === "realtime") {
    return new VoiceCall(
      client,
      openAIVoiceUpstream(host.key, host.instanceId, config.model),
      chat,
      {
        ...options,
        model: config.model,
      },
    );
  }
  return new LiveVoiceCall(
    client,
    () => {
      // Wake keeps the call's model but uses the current key, so removal stops new sessions.
      const key = host.readKey();
      if (!key) throw new Error("Voice needs an OpenAI API key on the Tot host.");
      return gptLiveUpstream(key);
    },
    chat,
    {
      ...options,
      model: config.model,
      safetyIdentifier: safetyIdentifier(host.instanceId),
    },
  );
}
