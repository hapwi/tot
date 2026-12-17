import type { VoiceSockets } from "./live-voice.ts";

export const VOICE_PROTOCOL = "tot-voice-v1";
export const VOICE_SOCKET_PATH = "/api/voice/socket";

export class VoiceSocketRegistry {
  private sockets?: VoiceSockets;

  get current() {
    return this.sockets;
  }

  async ensure() {
    if (!this.sockets) {
      const { VoiceSockets } = await import("./live-voice.ts");
      this.sockets ??= new VoiceSockets();
    }
    return this.sockets;
  }
}
