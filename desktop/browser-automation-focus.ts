// Adapted from T3 Code DesktopBrowserHost (MIT, T3-LICENSE.txt).
/** DOM focus and capture painting belong to this tab, never to the operating-system window. */
export class BrowserAutomationFocus {
  private generation = 0;
  private uses = 0;
  private captures = 0;
  private streams = new Set<string>();
  private closed = false;
  private focused = false;
  private painting = false;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private changing = Promise.resolve();
  private send: (enabled: boolean) => Promise<unknown>;
  private paint: (enabled: boolean) => void;
  private idleMs: number;
  constructor(
    send: (enabled: boolean) => Promise<unknown>,
    paint: (enabled: boolean) => void,
    idleMs = 1000,
  ) {
    this.send = send;
    this.paint = paint;
    this.idleMs = idleMs;
  }
  private focus(enabled: boolean) {
    if (this.focused === enabled) return;
    this.focused = enabled;
    this.changing = this.changing.then(async () => {
      if (enabled && this.closed) return;
      try {
        await this.send(enabled);
      } catch {
        /* A detached guest behaves as unfocused. */
      }
    });
  }
  private syncPainting() {
    const next = !this.closed && (this.captures > 0 || this.streams.size > 0);
    if (this.painting !== next) {
      this.painting = next;
      this.paint(next);
    }
  }
  private releaseWhenIdle() {
    clearTimeout(this.idle);
    if (this.uses || this.streams.size || this.closed) return;
    this.idle = setTimeout(() => {
      if (!this.uses && !this.streams.size) this.focus(false);
    }, this.idleMs);
    this.idle.unref?.();
  }
  stream(owner: string, enabled: boolean) {
    if (this.closed) return;
    if (enabled) {
      clearTimeout(this.idle);
      this.streams.add(owner);
      this.focus(true);
    } else this.streams.delete(owner);
    this.syncPainting();
    this.releaseWhenIdle();
  }
  async run<T>(operation: () => Promise<T>, capture = false): Promise<T> {
    if (this.closed) throw new Error("This browser automation attachment has closed.");
    const generation = this.generation;
    clearTimeout(this.idle);
    this.uses++;
    if (capture) this.captures++;
    this.focus(true);
    this.syncPainting();
    try {
      await this.changing;
      if (this.closed || generation !== this.generation)
        throw new Error("This browser automation attachment has closed.");
      return await operation();
    } finally {
      if (generation === this.generation) {
        this.uses--;
        if (capture) this.captures--;
        this.syncPainting();
        this.releaseWhenIdle();
      }
    }
  }
  reset() {
    this.generation++;
    clearTimeout(this.idle);
    this.streams.clear();
    this.uses = 0;
    this.captures = 0;
    this.syncPainting();
    this.focus(false);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.reset();
  }
}
