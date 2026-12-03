import { EventEmitter } from "node:events";

type Receipt = { session: string; accepted: boolean | Promise<boolean> };
type Intake = Receipt & { after?: string; attempts: number; resolve: (value: boolean) => void };

const unconfirmed = () => new Error("The earlier message has no confirmed delivery. Check it and retry this message.");
const changed = () => Object.assign(new Error("The conversation changed. Retry in the current conversation."), { status: 409 });

// A client can write its next request before the earlier HTTP response reaches it.
// A predecessor's actual intake outcome, independent of its socket, releases the chain.
export class ChatIntakeOrder {
  private running = new Map<string, Intake>();
  private receipts = new Map<string, Receipt>();
  private arrivals = new EventEmitter();
  private arrivalTimeout: number;
  constructor(arrivalTimeout = 10_000) { this.arrivalTimeout = arrivalTimeout; }

  start(key: string, session: string, after?: string) {
    const existing = this.running.get(key) ?? this.receipts.get(key);
    if (existing && existing.session !== session) throw changed();
    if (existing?.accepted === true) return (_accepted: boolean) => {};
    let intake = this.running.get(key);
    if (!intake) {
      if (this.running.size >= 256) throw new Error("Too many messages are being accepted. Retry this message.");
      for (let parent = after; parent; parent = this.running.get(parent)?.after) {
        if (parent === key) throw new Error("Invalid circular chat delivery.");
      }
      const { promise, resolve } = Promise.withResolvers<boolean>();
      intake = { session, after, attempts: 0, accepted: promise, resolve };
      this.running.set(key, intake);
      this.receipts.delete(key);
      this.arrivals.emit(key, intake);
    } else if (intake.after !== after) {
      throw new Error("This message already has an intake in progress.");
    }
    intake.attempts++;
    const attempt = intake;
    return (accepted: boolean) => {
      if (this.running.get(key) !== attempt) return;
      if (--attempt.attempts > 0 && !accepted) return;
      this.running.delete(key);
      this.receipts.set(key, { session, accepted });
      if (this.receipts.size > 4096) this.receipts.delete(this.receipts.keys().next().value!);
      attempt.resolve(accepted);
    };
  }

  async wait(key: string, session: string) {
    const receipt = this.running.get(key) ?? this.receipts.get(key) ??
      await new Promise<Receipt>((resolve, reject) => {
        const received = (entry: Receipt) => { clearTimeout(timer); resolve(entry); };
        const timer = setTimeout(() => {
          this.arrivals.off(key, received);
          reject(unconfirmed());
        }, this.arrivalTimeout);
        this.arrivals.once(key, received);
      });
    if (receipt.session !== session) throw changed();
    if (!await receipt.accepted) throw unconfirmed();
  }
}
