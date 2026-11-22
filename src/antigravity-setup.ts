import type { T3ChatClient } from "./chat/t3-client.ts";
import type { ChatMethods } from "./shared/chat-contracts.ts";

type SetupStream = "provider.install.subscribe" | "provider.auth.subscribe";

export async function antigravitySetupStatus<K extends SetupStream>(
  rpc: T3ChatClient,
  method: K,
  instanceId: string,
): Promise<ChatMethods[K]["event"]> {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
  try {
    return await new Promise((resolve, reject) => {
      void rpc
        .request(method, { instanceId }, { signal, onItem: resolve })
        .then(
          () => reject(new Error("Antigravity setup ended before reporting its status.")),
          reject,
        );
    });
  } finally {
    controller.abort();
  }
}
