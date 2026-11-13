import { useEffect, useState, useSyncExternalStore } from "react";
import { SettingQueue } from "@/lib/setting-queue";

export function useSettingQueue<T>(key: string, value: T) {
  // The identity owns the queue; subsequent server values are reconciled below.
  const [owned, setOwned] = useState(() => ({ key, queue: new SettingQueue(value) }));
  if (owned.key !== key) setOwned({ key, queue: new SettingQueue(value) });
  const queue = owned.queue;
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  // observe reconciles server snapshots; it acquires no resource or subscription.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => queue.observe(value), [queue, value, snapshot.pending]);
  // Deactivation prevents queued writes after this queue loses its owner.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => {
    queue.setActive(true);
    return () => queue.setActive(false);
  }, [queue]);
  return { ...snapshot, queue };
}
