/**
 * Several `useOverlayOpen` watchers share one native barrier. One leaving must not drop it
 * while another is still mounted; the last cleanup clears it, including when an earlier
 * watcher was the one that opened it.
 */
export function createOverlayWatcherCount(clear: () => void) {
  let watchers = 0;
  return {
    start() {
      watchers += 1;
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        if (watchers === 0) clear();
      };
    },
  };
}
