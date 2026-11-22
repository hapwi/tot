import { desktopBridge } from "./workbench-bridge.ts";

/** Keep a DOM overlay together until every native surface has moved out of its way. */
export class NativeOverlayBarrier {
  private surfaces = new Set<symbol>();
  private waiting = new Set<symbol>();
  private open = false;
  private generation = 0;
  private changed: (pending: boolean) => void;
  constructor(changed: (pending: boolean) => void) {
    this.changed = changed;
  }
  get pending() {
    return this.open && this.waiting.size > 0;
  }
  get covered() {
    return this.open;
  }
  setOpen(open: boolean) {
    if (open === this.open) return;
    this.open = open;
    this.generation++;
    this.waiting = open ? new Set(this.surfaces) : new Set();
    this.changed(this.pending);
  }
  register() {
    const id = Symbol();
    this.surfaces.add(id);
    if (this.open) {
      this.waiting.add(id);
      this.changed(this.pending);
    }
    return {
      ticket: () => {
        const generation = this.generation;
        return () => {
          if (generation !== this.generation) return;
          this.waiting.delete(id);
          this.changed(this.pending);
        };
      },
      dispose: () => {
        this.surfaces.delete(id);
        this.waiting.delete(id);
        this.changed(this.pending);
      },
    };
  }
}

let notified = false;
export const nativeOverlayBarrier = new NativeOverlayBarrier((pending) => {
  if (typeof document === "undefined") return;
  if (nativeOverlayBarrier.covered !== notified) {
    notified = nativeOverlayBarrier.covered;
    void desktopBridge()
      ?.setFloatingPageCovered?.(notified)
      .catch(() => {});
  }
  if (pending) document.documentElement.setAttribute("data-tot-overlay-pending", "");
  else
    requestAnimationFrame(() => {
      if (!nativeOverlayBarrier.pending)
        document.documentElement.removeAttribute("data-tot-overlay-pending");
    });
});
