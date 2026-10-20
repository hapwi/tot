import { getJson, post } from "@/lib/api";
import type { PointerEvent } from "react";

type StopReceipt = { status: "pending" | "confirmed" };
const requests = new Map<string, Promise<void>>();

export function confirmedStop(path: string, input: Record<string, string>) {
  const key = JSON.stringify([path, input]);
  const existing = requests.get(key);
  if (existing) return existing;
  const operation = (async () => {
    let receipt = await post<StopReceipt>(path, input);
    const deadline = Date.now() + 60000;
    while (receipt.status === "pending") {
      if (Date.now() >= deadline)
        throw new Error("The stop is still unconfirmed. Retry to check this same run again.");
      await new Promise((resolve) => setTimeout(resolve, 1500));
      receipt = await getJson<StopReceipt>(`${path}?${new URLSearchParams(input)}`);
    }
    if (receipt.status !== "confirmed")
      throw new Error("T3 did not confirm this stop. Your work references are kept.");
  })().finally(() => requests.delete(key));
  requests.set(key, operation);
  return operation;
}

export function preserveEditorFocus(event: PointerEvent<HTMLElement>) {
  if (event.button === 0 && document.activeElement?.id === "composer") event.preventDefault();
}
