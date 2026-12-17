import type { VoiceSockets } from "./live-voice.ts";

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
