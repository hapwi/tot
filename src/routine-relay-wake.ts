import { readFileSync, statSync } from "node:fs";

/** The relay also retries independently. This hint shortens recovery when the host comes online. */
export function routineRelayWake(configPath: string | undefined) {
  let pending: NodeJS.Timeout | undefined;
  let sending = false;

  async function send() {
    if (!configPath || sending) return;
    sending = true;
    try {
      const file = statSync(configPath);
      if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size > 16_384)
        throw new Error("Invalid configuration file");
      const entries: unknown = JSON.parse(readFileSync(configPath, "utf8"));
      if (!Array.isArray(entries) || entries.length > 32) throw new Error("Invalid relay list");
      const outcomes = await Promise.allSettled(
        entries.map(async (entry) => {
          const url = new URL(entry.url);
          const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
          if (
            (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            typeof entry.token !== "string" ||
            !entry.token
          )
            throw new Error("Invalid relay configuration");
          const response = await fetch(url, {
            method: "POST",
            headers: { authorization: `Bearer ${entry.token}` },
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          });
          await response.body?.cancel();
          if (!response.ok) throw new Error("Relay wake declined");
        }),
      );
      if (outcomes.some((result) => result.status === "rejected")) throw new Error("Wake failed");
    } catch {
      // Never log a credential or a private relay address.
      console.warn("Routine webhook relay wake failed. Check the host relay settings.");
    } finally {
      sending = false;
    }
  }

  return {
    online() {
      if (!configPath || pending || sending) return;
      pending = setTimeout(() => {
        pending = undefined;
        void send();
      }, 1000).unref();
    },
    close() {
      clearTimeout(pending);
      pending = undefined;
    },
  };
}
