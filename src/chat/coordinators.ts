import type { WorkerStream } from "../provider/worker-stream.ts";

import type { ProjectRouter } from "../project-routing.ts";

import type { Engine } from "../engine.ts";

import type { ProviderCoordinator } from "../provider/coordinator.ts";
import type { Store } from "../store.ts";
import type { WorkRow } from "../shared/records.ts";
import type { CoordinatorBinding } from "../provider/coordinator-base.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";

export class Coordinators {
  store;
  native;
  chat;

  constructor(store: Store, native: ProviderCoordinator, chat: T3ChatCoordinator) {
    this.store = store;
    this.native = native;
    this.chat = chat;
  }
  current() {
    return this.store.get("coordinator-backend") === "tot-t3" ? this.chat : this.native;
  }
  owner(workId: string) {
    const source = this.store.get(`work-source:${workId}`);
    if (source?.backend === "tot-t3" && source.lane === "background" && this.chat.backgroundCoordinator)
      return this.chat.backgroundCoordinator;
    if (source?.backend === "tot-t3") return this.chat;
    if (source?.backend === "tot-provider") return this.native;
    const sessionId = this.store.get(`work-activity-provider-session:${workId}`);
    if (sessionId && this.chat.session(sessionId)) return this.chat;
    return this.native;
  }
  set engine(value: Engine) {
    this.native.engine = value;
    this.chat.engine = value;
    if (this.chat.backgroundCoordinator) this.chat.backgroundCoordinator.engine = value;
  }
  set router(value: ProjectRouter) {
    this.native.router = value;
    this.chat.router = value;
    if (this.chat.backgroundCoordinator) this.chat.backgroundCoordinator.router = value;
  }
  set stream(value: WorkerStream) {
    this.native.stream = value;
    this.chat.stream = value;
    if (this.chat.backgroundCoordinator) this.chat.backgroundCoordinator.stream = value;
  }
  active() {
    return (
      this.native.active() ||
      this.chat.active() ||
      this.store.get("coordinator-backend") === "paused"
    );
  }
  owns(work: WorkRow | null | undefined) {
    return this.native.owns(work) || this.chat.owns(work) ||
      Boolean(this.chat.backgroundCoordinator?.owns(work));
  }
  work(id: string | null | undefined) {
    return this.native.work(id);
  }
  controlFor(id: string) {
    return this.native.controlFor(id);
  }
  session(id?: string | null) {
    return id ? (this.chat.session(id) ?? this.native.session(id)) : this.current().session();
  }
  configuration() {
    return this.current().configuration();
  }
  view() {
    return this.store.get("coordinator-backend") === "paused"
      ? { ...this.chat.view(), backend: "paused" }
      : this.current().view();
  }
  pending() {
    return [...this.native.pending(), ...this.chat.pending(), ...(this.chat.backgroundCoordinator?.pending() ?? [])];
  }
  submit(...args: Parameters<T3ChatCoordinator["submit"]>) {
    if (this.store.get("coordinator-backend") === "paused")
      throw new Error(
        "Tot Chat intake is paused. Resume the exact acknowledged backend before sending.",
      );
    return this.current().submit(...args);
  }
  recover() {
    this.current().recover();
    this.chat.backgroundCoordinator?.recover();
  }
  source(args: CoordinatorBinding) {
    return this.owner(args.sourceWorkId ?? args.workId).source(args);
  }
  activity(id: string, options?: Parameters<T3ChatCoordinator["activity"]>[1]) {
    return this.owner(id).activity(id, options);
  }
  stop(id: string, runId?: string | null) {
    return this.owner(this.controlFor(id)?.id ?? id).stop(id, runId);
  }
  steer(id: string, text: string, clientId: string) {
    return this.owner(id).steer(id, text, clientId);
  }
  reconcile(id: string) {
    if (id === this.chat.backgroundCoordinator?.session()?.id) return this.chat.backgroundCoordinator.reconcile(id);
    return (this.chat.session(id) ? this.chat : this.native).reconcile(id);
  }
  answer(
    input: Parameters<T3ChatCoordinator["answer"]>[0] &
      Parameters<ProviderCoordinator["answer"]>[0],
  ) {
    const request = this.store.get(`chat-request:${input.key}`);
    return (request && this.chat.backgroundCoordinator && request.sessionId === this.chat.backgroundCoordinator.session()?.id
      ? this.chat.backgroundCoordinator : request ? this.chat : this.native)!.answer(input);
  }
  canRetryReport(
    input: Parameters<T3ChatCoordinator["canRetryReport"]>[0],
    reads?: Parameters<T3ChatCoordinator["canRetryReport"]>[1],
  ) {
    const owner = this.owner(input.workId);
    return owner === this.native
      ? this.native.canRetryReport(input)
      : (owner as T3ChatCoordinator).canRetryReport(input, reads);
  }
  // Only Tot Chat's own backend records facts; the older direct-provider coordinator cannot.
  recordFact(fact: Parameters<T3ChatCoordinator["recordFact"]>[0]) {
    return this.current() === this.chat ? this.chat.recordFact(fact) : Promise.resolve(null);
  }
  retainedEventWork(event: Parameters<T3ChatCoordinator["retainedEventWork"]>[0]) {
    return this.current().retainedEventWork(event);
  }
  dispatch(work: WorkRow, events: unknown[] | null) {
    return this.owner(work.id).dispatch(work, events);
  }
  discover() {
    return this.current().discover();
  }
  select(
    input:
      | Parameters<T3ChatCoordinator["select"]>[0]
      | Parameters<ProviderCoordinator["select"]>[0],
  ) {
    if (this.current() === this.chat) {
      if (!("providerId" in input))
        throw new Error("Choose the exact Tot Chat provider and model.");
      return this.chat.select(input);
    }
    if (!("profileId" in input))
      throw new Error("Choose the exact native coordinator profile and model.");
    return this.native.select(input);
  }
  configure(input: Parameters<ProviderCoordinator["configure"]>[0]) {
    if (this.chat.active())
      throw new Error(
        "Configure providers through Tot Chat’s own backend settings. The normal T3 worker profile is separate.",
      );
    return this.native.configure(input);
  }
  beginLogin() {
    if (this.chat.active())
      throw new Error(
        "Use Tot Chat’s provider setup flow for this backend. Normal T3 login is separate.",
      );
    return this.native.beginLogin();
  }
  close() {
    this.native.close();
    this.chat.close();
    this.chat.backgroundCoordinator?.close();
  }
}
