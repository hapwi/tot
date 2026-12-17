import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import type { ProjectionStoreV2Shape } from "./ProjectionLogic.ts";
import { makeProjectionStoreMemory } from "./ProjectionStoreMemory.ts";
import { makeProjectionStoreSql } from "./ProjectionStoreSql.ts";

export class ProjectionStoreV2 extends Context.Service<ProjectionStoreV2, ProjectionStoreV2Shape>()(
  "t3/orchestration-v2/ProjectionStore/ProjectionStoreV2",
) {}

export {
  ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
  ProjectionStoreApplyEventError,
  ProjectionStoreReadError,
  ProjectionStoreSetupError,
  ProjectionStoreThreadNotFoundError,
  ProjectionStoreV2Error,
  applyToProjection,
  emptyProjection,
  encodeProviderThreadPayload,
  isTurnItemAtOrBeforeRun,
  threadShellFromProjection,
  upsertProviderTurn,
} from "./ProjectionLogic.ts";
export type {
  ProjectionCheckpointCaptureContext,
  ProjectionCheckpointContext,
  ProjectionLimitRecoveryCandidate,
  ProjectionPendingUserInputs,
  ProjectionProviderControlContext,
  ProjectionProviderControlTarget,
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ProjectionRecoveryKind,
  ProjectionReplayState,
  ProjectionRuntimeRecoveryState,
  ProjectionRuntimeResponseContext,
  ProjectionSettlementCandidate,
  ProjectionStoreV2Shape,
  ProjectionThreadProviderContext,
  ProjectionThreadPullRequests,
  ProjectionTimelinePage,
  ProjectionTimelinePageOptions,
  ShellSnapshotOptions,
} from "./ProjectionLogic.ts";

export const layer = Layer.effect(ProjectionStoreV2, makeProjectionStoreSql);
export const layerMemory = Layer.effect(ProjectionStoreV2, makeProjectionStoreMemory);
