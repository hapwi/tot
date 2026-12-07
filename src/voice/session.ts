import type WebSocket from "ws";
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
  host: { readKey: () => string | undefined; instanceId: string },
  options: { onClose: () => void; identity: VoiceIdentity },
) {
  return new VoiceCall(
    client,
    () => {
      const key = host.readKey();
      if (!key) throw new Error("Voice needs an OpenAI API key on the Tot host.");
      return openAIVoiceUpstream(key, host.instanceId, config.model);
    },
    chat,
    { ...options, ...config },
  );
}
