import { useEffect, useMemo, useSyncExternalStore } from "react";
import { SettingQueue } from "@/lib/setting-queue";

export function useSettingQueue<T>(key: string, value: T) {
  // The identity owns the queue; subsequent server values are reconciled below.
  const queue = useMemo(() => new SettingQueue(value), [key]);
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const signature = JSON.stringify(value);
  useEffect(() => queue.observe(value), [queue, signature, snapshot.pending]);
  useEffect(() => {
    queue.setActive(true);
    return () => queue.setActive(false);
  }, [queue]);
  return { ...snapshot, queue };
}
