import { afterAll, vi } from "vite-plus/test";

// These transcripts record standalone provider traffic. A Tot-hosted test runner
// must not supply its gateway, credentials, or application policy to that traffic.
for (const key of [
  "TOT_CHAT_GATEWAY_URL",
  "TOT_CHAT_GATEWAY_SECRET_FILE",
  "TOT_CHAT_INSTRUCTIONS_FILE",
  "TOT_CHAT_PROVIDER_CREDENTIALS_DIR",
]) {
  vi.stubEnv(key, undefined);
}

afterAll(() => {
  vi.unstubAllEnvs();
});
