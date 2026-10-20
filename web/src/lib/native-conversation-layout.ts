export type NativePortalSlot = { element: Element; identity: string };

/** One owner for native-frame layout observers, listeners and their cleanup. */
export function subscribeNativeConversationLayout(
  nativeDocument: Document,
  onModal: (open: boolean) => void,
  onSlots: (slots: NativePortalSlot[]) => void,
) {
  let queued = false,
    disposed = false;
  // Centers the companion on T3's conversation column, which narrows as its right panel opens or resizes.
  const root = window.document.documentElement;
  let column: Element | null = null;
  const center = () => {
    const rect =
      column?.getAttribute("data-chat-column-maximized-away") === "false"
        ? column.getBoundingClientRect()
        : null;
    const value = rect?.width ? `${rect.left + rect.width / 2}px` : "";
    if (root.style.getPropertyValue("--tot-conversation-center") !== value) {
      if (value) root.style.setProperty("--tot-conversation-center", value);
      else root.style.removeProperty("--tot-conversation-center");
    }
  };
  const resize = nativeDocument.defaultView
    ? new nativeDocument.defaultView.ResizeObserver(center)
    : null;
  const read = () => {
    queued = false;
    const nextColumn = nativeDocument.querySelector("[data-chat-column-maximized-away]");
    if (nextColumn !== column) {
      if (column) resize?.unobserve(column);
      column = nextColumn;
      if (column) resize?.observe(column);
    }
    center();
    if (nativeDocument.querySelector('[data-testid="composer-editor"]'))
      window.dispatchEvent(new Event("tot-native-client-ready"));
    const next = [
      ...nativeDocument.querySelectorAll("[data-tot-agent-slot], [data-tot-workarea-slot]"),
    ].map((element) => ({
      element,
      identity: element.getAttribute("data-tot-workarea-slot") ?? "agents",
    }));
    // The frame sits under the shell header, so an open T3 dialog must lift it to own the screen.
    onModal(
      nativeDocument.querySelector('[data-slot$="dialog-backdrop"]:not([data-closed])') !== null,
    );
    onSlots(next);
  };
  // Slot discovery must also run while a native window or browser tab is not painting.
  const observer = new MutationObserver(() => {
    if (!queued) {
      queued = true;
      queueMicrotask(() => {
        if (!disposed) read();
      });
    }
  });
  const outside = () => window.dispatchEvent(new Event("tot-conversation-interaction"));
  nativeDocument.addEventListener("pointerdown", outside, true);
  observer.observe(nativeDocument.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-tot-workarea-slot", "data-chat-column-maximized-away"],
  });
  read();
  return () => {
    observer.disconnect();
    if (resize) resize.disconnect();
    onModal(false);
    root.style.removeProperty("--tot-conversation-center");
    disposed = true;
    nativeDocument.removeEventListener("pointerdown", outside, true);
  };
}
