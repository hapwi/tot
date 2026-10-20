import { machineRequest } from "./machines";
import { ApiError, type TotState } from "./api";
import { acceptWorkAreaClient } from "./work-area-client";

export async function openNativeConversation(): Promise<
  (TotState & { nativeClientUrl: string; harnessPending: true }) | null
> {
  const request = machineRequest("/api/chat/bootstrap");
  const response = await fetch(request.url, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: request.signal,
    headers: { ...request.headers, "content-type": "application/json", "x-tot-request": "1" },
    body: JSON.stringify({ visible: !document.hidden, nativePreview: Boolean(window.totDesktop) }),
  });
  const result = await response.json();
  if (!response.ok)
    throw new ApiError(result.error ?? "Tot could not open its conversation.", response.status);
  if (!result.native) return null;
  if (
    result.environmentId !== result.shell?.coordinator?.session?.environmentId ||
    result.threadId !== result.shell?.coordinator?.session?.threadId ||
    typeof result.url !== "string" ||
    !result.url.startsWith("/code/")
  )
    throw new Error("Tot’s conversation identity changed. Reload to reconnect.");
  if (result.client?.clientToken) acceptWorkAreaClient(result.client);
  return { ...result.shell, nativeClientUrl: result.url };
}
