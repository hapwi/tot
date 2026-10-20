import { type WorkArea } from "./work-area.ts";

/** Compatibility route. All delivery is now bound to the originating Tot renderer. */
export class PreviewRequests {
  workArea;

  constructor(workArea: WorkArea          ) { this.workArea = workArea; }
  open(input) { return this.workArea.open({ workId: input.workId, coordinatorRunId: input.coordinatorRunId, requestId: input.requestId, target: { kind: 'preview', projectId: input.projectId, url: input.url } }); }
  pending(token: string|string[]|undefined                           , access) { return this.workArea.pending(token, access); }
  acknowledge(input, access) { return this.workArea.acknowledge(input, access); }
}
