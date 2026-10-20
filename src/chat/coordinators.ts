import type { WorkerStream } from "../provider/worker-stream.ts";


import type { ProjectRouter } from "../project-routing.ts";


import type { Engine } from "../engine.ts";


import type { ProviderCoordinator } from "../provider/coordinator.ts";
import type { Store } from "../store.ts";
import type { T3ChatCoordinator } from "./coordinator.ts";

export class Coordinators {
  store;
  native;
  chat;

  constructor(store: Store       , native: ProviderCoordinator                     , chat: T3ChatCoordinator                   ) { this.store = store; this.native = native; this.chat = chat; }
  current() { return this.store.get('coordinator-backend') === 'tot-t3' ? this.chat : this.native; }
  owner(workId) {
    const source = this.store.get(`work-source:${workId}`);
    if (source?.backend === 'tot-t3') return this.chat;
    if (source?.backend === 'tot-provider') return this.native;
    const sessionId = this.store.get(`work-activity-provider-session:${workId}`);
    if (sessionId && this.chat.session(sessionId)) return this.chat;
    return this.native;
  }
  set engine(value: Engine        ) { this.native.engine = value; this.chat.engine = value; }
  set router(value: ProjectRouter               ) { this.native.router = value; this.chat.router = value; }
  set stream(value: WorkerStream              ) { this.native.stream = value; this.chat.stream = value; }
  active() { return this.native.active() || this.chat.active() || this.store.get('coordinator-backend') === 'paused'; }
  owns(work) { return this.native.owns(work) || this.chat.owns(work); }
  work(id) { return this.native.work(id); }
  controlFor(id) { return this.native.controlFor(id); }
  session(id?: string | null) { return id ? this.chat.session(id) ?? this.native.session(id) : this.current().session(); }
  configuration() { return this.current().configuration(); }
  view() { return this.store.get('coordinator-backend') === 'paused' ? { ...this.chat.view(), backend: 'paused' } : this.current().view(); }
  pending() { return [...this.native.pending(), ...this.chat.pending()]; }
  submit(...args) { if (this.store.get('coordinator-backend') === 'paused') throw new Error('Tot Chat intake is paused. Resume the exact acknowledged backend before sending.'); return this.current().submit(...args); }
  recover() { this.current().recover(); }
  source(args) { return this.owner(args.sourceWorkId ?? args.workId).source(args); }
  activity(id, options) { return this.owner(id).activity(id, options); }
  stop(id, runId) { return this.owner(this.controlFor(id)?.id ?? id).stop(id, runId); }
  steer(id, text, clientId) { return this.owner(id).steer(id, text, clientId); }
  reconcile(id) { return (this.chat.session(id) ? this.chat : this.native).reconcile(id); }
  answer(input) { return (this.store.get(`chat-request:${input.key}`) ? this.chat : this.native).answer(input); }
  retainedEventWork(event) { return this.current().retainedEventWork(event); }
  dispatch(work, events) { return this.owner(work.id).dispatch(work, events); }
  discover() { return this.current().discover(); }
  select(input) { return this.current().select(input); }
  configure(input) {
    if (this.chat.active()) throw new Error('Configure providers through Tot Chat’s own backend settings. The normal T3 worker profile is separate.');
    return this.native.configure(input);
  }
  beginLogin() {
    if (this.chat.active()) throw new Error('Use Tot Chat’s provider setup flow for this backend. Normal T3 login is separate.');
    return this.native.beginLogin();
  }
  close() { this.native.close(); this.chat.close(); }
}
