/** Coalesce browser/PWA wake events. Hidden pages do not open replacement connections. */
export function watchForeground(
  events: { window: EventTarget; document: EventTarget & { hidden: boolean } },
  wake: () => void,
  offline?: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resume = () => {
    clearTimeout(timer);
    if (!events.document.hidden)
      timer = setTimeout(() => {
        if (!events.document.hidden) wake();
      }, 0);
  };
  const lost = () => {
    clearTimeout(timer);
    offline?.();
  };
  for (const name of ["focus", "pageshow", "online"]) events.window.addEventListener(name, resume);
  events.document.addEventListener("visibilitychange", resume);
  events.window.addEventListener("offline", lost);
  return () => {
    clearTimeout(timer);
    for (const name of ["focus", "pageshow", "online"])
      events.window.removeEventListener(name, resume);
    events.document.removeEventListener("visibilitychange", resume);
    events.window.removeEventListener("offline", lost);
  };
}
