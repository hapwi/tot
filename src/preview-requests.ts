import type { WorkArea } from "./work-area.ts";

/** Compatibility route. All delivery is now bound to the originating Tot renderer. */
export class PreviewRequests {
  workArea: WorkArea;
  constructor(workArea: WorkArea) {
    this.workArea = workArea;
  }
  open(
    input: Omit<Parameters<WorkArea["open"]>[0], "target"> & { projectId: string; url: string },
  ) {
    return this.workArea.open({
      workId: input.workId,
      coordinatorRunId: input.coordinatorRunId,
      requestId: input.requestId,
      target: { kind: "preview", projectId: input.projectId, url: input.url },
    });
  }
  pending(token: unknown, access: Parameters<WorkArea["pending"]>[1]) {
    return this.workArea.pending(token, access);
  }
  acknowledge(
    input: Parameters<WorkArea["acknowledge"]>[0],
    access: Parameters<WorkArea["acknowledge"]>[1],
  ) {
    return this.workArea.acknowledge(input, access);
  }
}
