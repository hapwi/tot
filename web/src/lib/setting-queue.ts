/** Immediate choices with ordered writes and rollback to the last successful save. */
export class SettingQueue<T> {
  private snapshot: { value: T; pending: number };
  private confirmed: T;
  private observed: string;
  private awaitingAck = false;
  private revision = 0;
  private active = true;
  private tail = Promise.resolve();
  private listeners = new Set<() => void>();
  constructor(value: T) {
    this.snapshot = { value, pending: 0 };
    this.confirmed = value;
    this.observed = JSON.stringify(value);
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  setActive(active: boolean) {
    this.active = active;
  }
  private publish(value: T, pending: number) {
    this.snapshot = { value, pending };
    for (const listener of this.listeners) listener();
  }
  observe(value: T) {
    const signature = JSON.stringify(value);
    const changed = signature !== this.observed;
    this.observed = signature;
    if (this.snapshot.pending) return;
    if (this.awaitingAck) {
      if (signature !== JSON.stringify(this.confirmed)) return;
      this.awaitingAck = false;
    }
    if (changed) {
      this.confirmed = value;
      this.publish(value, 0);
    }
  }
  write(value: T, save: (value: T) => Promise<unknown>, onError: (error: unknown) => void) {
    const revision = ++this.revision;
    this.publish(value, this.snapshot.pending + 1);
    this.tail = this.tail.then(async () => {
      try {
        if (!this.active) return;
        await save(value);
        this.confirmed = value;
        this.awaitingAck = true;
      } catch (error) {
        if (this.active) {
          if (revision === this.revision) this.publish(this.confirmed, this.snapshot.pending);
          onError(error);
        }
      } finally {
        this.publish(this.snapshot.value, this.snapshot.pending - 1);
      }
    });
    return this.tail;
  }
}
