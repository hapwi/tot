import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { reconcileV2PreviewMigration } from "./reconcileV2PreviewMigration.ts";

const lazy = <E>(load: () => Promise<{ readonly default: Effect.Effect<void, E, SqlClient.SqlClient> }>): Effect.Effect<void, E, SqlClient.SqlClient> =>
  Effect.promise(load).pipe(Effect.flatMap((mod) => mod.default));

export const migrationEntries = [
  [1, "OrchestrationEvents", lazy(() => import("./Migrations/001_OrchestrationEvents.ts"))],
  [2, "OrchestrationCommandReceipts", lazy(() => import("./Migrations/002_OrchestrationCommandReceipts.ts"))],
  [3, "CheckpointDiffBlobs", lazy(() => import("./Migrations/003_CheckpointDiffBlobs.ts"))],
  [4, "ProviderSessionRuntime", lazy(() => import("./Migrations/004_ProviderSessionRuntime.ts"))],
  [5, "Projections", lazy(() => import("./Migrations/005_Projections.ts"))],
  [6, "ProjectionThreadSessionRuntimeModeColumns", lazy(() => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"))],
  [7, "ProjectionThreadMessageAttachments", lazy(() => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"))],
  [8, "ProjectionThreadActivitySequence", lazy(() => import("./Migrations/008_ProjectionThreadActivitySequence.ts"))],
  [9, "ProviderSessionRuntimeMode", lazy(() => import("./Migrations/009_ProviderSessionRuntimeMode.ts"))],
  [10, "ProjectionThreadsRuntimeMode", lazy(() => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"))],
  [11, "OrchestrationThreadCreatedRuntimeMode", lazy(() => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"))],
  [12, "ProjectionThreadsInteractionMode", lazy(() => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"))],
  [13, "ProjectionThreadProposedPlans", lazy(() => import("./Migrations/013_ProjectionThreadProposedPlans.ts"))],
  [14, "ProjectionThreadProposedPlanImplementation", lazy(() => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"))],
  [15, "ProjectionTurnsSourceProposedPlan", lazy(() => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"))],
  [16, "CanonicalizeModelSelections", lazy(() => import("./Migrations/016_CanonicalizeModelSelections.ts"))],
  [17, "ProjectionThreadsArchivedAt", lazy(() => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"))],
  [18, "ProjectionThreadsArchivedAtIndex", lazy(() => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"))],
  [19, "ProjectionSnapshotLookupIndexes", lazy(() => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"))],
  [20, "AuthAccessManagement", lazy(() => import("./Migrations/020_AuthAccessManagement.ts"))],
  [21, "AuthSessionClientMetadata", lazy(() => import("./Migrations/021_AuthSessionClientMetadata.ts"))],
  [22, "AuthSessionLastConnectedAt", lazy(() => import("./Migrations/022_AuthSessionLastConnectedAt.ts"))],
  [23, "ProjectionThreadShellSummary", lazy(() => import("./Migrations/023_ProjectionThreadShellSummary.ts"))],
  [24, "BackfillProjectionThreadShellSummary", lazy(() => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"))],
  [25, "CleanupInvalidProjectionPendingApprovals", lazy(() => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"))],
  [26, "CanonicalizeModelSelectionOptions", lazy(() => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"))],
  [27, "ProviderSessionRuntimeInstanceId", lazy(() => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"))],
  [28, "ProjectionThreadSessionInstanceId", lazy(() => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"))],
  [29, "ProjectionThreadDetailOrderingIndexes", lazy(() => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"))],
  [30, "ProjectionThreadShellArchiveIndexes", lazy(() => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"))],
  [31, "AuthAuthorizationScopes", lazy(() => import("./Migrations/031_AuthAuthorizationScopes.ts"))],
  [32, "AuthPairingProofKeyThumbprint", lazy(() => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"))],
  [33, "ProjectionThreadsSettled", lazy(() => import("./Migrations/033_ProjectionThreadsSettled.ts"))],
  [34, "ProjectionThreadsSnoozed", lazy(() => import("./Migrations/034_ProjectionThreadsSnoozed.ts"))],
  [35, "ProjectionThreadTitleRegeneration", lazy(() => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"))],
  [36, "ProjectionThreadsPinned", lazy(() => import("./Migrations/036_ProjectionThreadsPinned.ts"))],
  [37, "ProjectionTurnsKeysetIndex", lazy(() => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"))],
  [38, "ProjectionThreadsPinOrderKey", lazy(() => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"))],
  [39, "ProjectionProjectsDefaultThreadEnvMode", lazy(() => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"))],
  [40, "ProjectionProjectFaviconPath", lazy(() => import("./Migrations/040_ProjectionProjectFaviconPath.ts"))],
  [41, "AuthSessionClientConnection", lazy(() => import("./Migrations/041_AuthSessionClientConnection.ts"))],
  [42, "ProjectionThreadLinkedPullRequest", lazy(() => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"))],
  [43, "ProjectionThreadsUnsettledAt", lazy(() => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"))],
  [44, "ClearAutomaticProjectModelDefaults", lazy(() => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"))],
  [45, "ProjectionProjectsAutoPull", lazy(() => import("./Migrations/045_ProjectionProjectsAutoPull.ts"))],
  [46, "RepairAutomaticSettlementTimestamps", lazy(() => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"))],
  [47, "ProjectionProjectIcon", lazy(() => import("./Migrations/047_ProjectionProjectIcon.ts"))],
  [48, "ProjectionThreadBranchPullRequest", lazy(() => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"))],
  [49, "ProjectionThreadsActiveOrderKey", lazy(() => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"))],
  [50, "ProjectionThreadPullRequests", lazy(() => import("./Migrations/050_ProjectionThreadPullRequests.ts"))],
  [51, "ProjectionThreadMessageContext", lazy(() => import("./Migrations/051_ProjectionThreadMessageContext.ts"))],
  [52, "ProjectionThreadTitleState", lazy(() => import("./Migrations/052_ProjectionThreadTitleState.ts"))],
  [53, "PullRequestFilesViewed", lazy(() => import("./Migrations/053_PullRequestFilesViewed.ts"))],
  [54, "ProjectionThreadsAutoSettleDisabledAt", lazy(() => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"))],
  // Preserve this migration's schema. Future V2 schema changes need new migrations.
  [55, "OrchestrationV2", lazy(() => import("./Migrations/055_OrchestrationV2.ts"))],
  [56, "RemoveRedundantProjectionIndexes", lazy(() => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"))],
  [57, "ScheduledTaskWebhooks", lazy(() => import("./Migrations/057_ScheduledTaskWebhooks.ts"))],
  [58, "WebhookRelayDeliveries", lazy(() => import("./Migrations/058_WebhookRelayDeliveries.ts"))],
  [59, "McpAppModelContext", lazy(() => import("./Migrations/059_McpAppModelContext.ts"))],
  [60, "ThreadSnapshotWindowIndexes", lazy(() => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"))],
  [61, "PullRequestReviewGuides", lazy(() => import("./Migrations/061_PullRequestReviewGuides.ts"))],
  [62, "ThreadFailureLookupIndex", lazy(() => import("./Migrations/062_ThreadFailureLookupIndex.ts"))],
  [63, "DropUnusedV1Projections", lazy(() => import("./Migrations/063_DropUnusedV1Projections.ts"))],
  [64, "TurnItemMessageOrdinalIndex", lazy(() => import("./Migrations/064_TurnItemMessageOrdinalIndex.ts"))],
  [65, "NativeAttemptReceipts", lazy(() => import("./Migrations/065_NativeAttemptReceipts.ts"))],
  [66, "ConversationHistoryIndexes", lazy(() => import("./Migrations/066_ConversationHistoryIndexes.ts"))],
  [67, "TotOutcomeReceipts", lazy(() => import("./Migrations/067_TotOutcomeReceipts.ts"))],
  [68, "PerformanceIndexes", lazy(() => import("./Migrations/068_PerformanceIndexes.ts"))],
  [69, "TurnItemsThreadTypeIndex", lazy(() => import("./Migrations/069_TurnItemsThreadTypeIndex.ts"))],
  [70, "RestartRecoveryIndexes", lazy(() => import("./Migrations/070_RestartRecoveryIndexes.ts"))],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

const FIRST_V2_MIGRATION_ID = 55;

/**
 * Fail before migrating when the migrator would skip one of V2's own
 * migrations. It skips every id up to the highest recorded one, whatever name
 * was recorded, so a database that took a V2 id for another migration would
 * start without V2's schema and fail on first use.
 */
const assertV2MigrationsCanRun = Effect.fn("assertV2MigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  const recordedNames = new Map(recorded.map((row) => [row.migration_id, row.name]));
  const skipped = migrationEntries.flatMap(([id, name]) => {
    if (
      id < FIRST_V2_MIGRATION_ID ||
      id > latestRecordedId ||
      (throughId !== undefined && id > throughId)
    )
      return [];
    const recordedName = recordedNames.get(id);
    if (recordedName === name) return [];
    return [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const includesV2 =
    toMigrationInclusive === undefined || toMigrationInclusive >= FIRST_V2_MIGRATION_ID;
  const previewMigrations = includesV2 ? yield* reconcileV2PreviewMigration() : [];
  if (includesV2) {
    yield* assertV2MigrationsCanRun(toMigrationInclusive);
  }
  const executedMigrations = [
    ...previewMigrations,
    ...(yield* run({ loader: makeMigrationLoader(toMigrationInclusive) })),
  ];
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log("Migrations ran successfully").pipe(Effect.annotateLogs({ migrations }));

  const sql = yield* SqlClient.SqlClient;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const manifestNames = new Map<number, string>(migrationEntries.map(([id, name]) => [id, name]));
  const divergent = recorded.flatMap((row) => {
    const expected = manifestNames.get(row.migration_id);
    if (expected === undefined) {
      return [`${row.migration_id}:${row.name} (unknown to this build)`];
    }
    return expected === row.name
      ? []
      : [`${row.migration_id}:${row.name} (this build: ${expected})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return executedMigrations;
});
