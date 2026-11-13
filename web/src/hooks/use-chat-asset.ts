import { useEffect, useState } from "react";
import type { ChatMethods } from "../../../src/shared/chat-contracts.ts";
import type { ChatSession } from "@/lib/chat/session";
import { useDirectChat } from "@/components/chat/chat-context";

type Resource = ChatMethods["assets.createUrl"]["input"]["resource"];
type AssetValue = { key: string; url: string | null; error?: string };
type CachedAsset = { expiresAt: number; value?: AssetValue; pending: Promise<AssetValue> };
const assetUrls = new WeakMap<ChatSession, Map<string, CachedAsset>>();
const REFRESH_MS = 25 * 60000;

function sessionAssets(session: ChatSession) {
  let cache = assetUrls.get(session);
  if (!cache) assetUrls.set(session, (cache = new Map()));
  return cache;
}

/** Attachment URLs survive virtualized row remounts, within their session and signed expiry. */
function resolveAsset(session: ChatSession, key: string) {
  const cache = sessionAssets(session);
  const known = cache.get(key);
  if (known && known.expiresAt > Date.now()) return known.pending;
  const entry: CachedAsset = {
    expiresAt: Date.now() + REFRESH_MS,
    pending: session.thread.rpc
      .request("assets.createUrl", { resource: JSON.parse(key) })
      .then((result) => {
        const url = new URL(result.relativeUrl, location.origin);
        if (!result.relativeUrl.startsWith("/") || url.origin !== location.origin)
          throw new Error("The attachment address changed origin.");
        entry.expiresAt = Math.min(entry.expiresAt, Number(result.expiresAt) - 60000);
        entry.value = { key, url: url.href };
        return entry.value;
      })
      .catch((error) => {
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
      }),
  };
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > 256) cache.delete(cache.keys().next().value!);
  return entry.pending;
}

export function useChatAsset(resource: Resource) {
  const session = useDirectChat();
  const key = JSON.stringify(resource);
  const [value, setValue] = useState<AssetValue>();
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    if (session) sessionAssets(session).delete(key);
    setAttempt((value) => value + 1);
  };
  useEffect(() => {
    if (!session) return;
    let active = true;
    const refresh = () => {
      void resolveAsset(session, key)
        .then((result) => {
          if (active) setValue(result);
        })
        .catch(() => {
          if (active) setValue({ key, url: null, error: "Attachment unavailable" });
        });
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session, key, attempt]);
  const cached = session && sessionAssets(session).get(key);
  const result: AssetValue =
    cached && cached.expiresAt > Date.now() && cached.value
      ? cached.value
      : value?.key === key
        ? value
        : { key, url: null };
  return { ...result, retry };
}
