import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { reconcileV2PreviewMigration } from "./reconcileV2PreviewMigration.ts";

const lazy = <E>(load: () => Promise<{ readonly default: Effect.Effect<void, E, SqlClient.SqlClient> }>): Effect.Effect<void, E, SqlClient.SqlClient> =>
  Effect.promise(load).pipe(Effect.flatMap((mod) => mod.default));

const Migration0001 = lazy(() => import("./Migrations/001_OrchestrationEvents.ts"));
const Migration0002 = lazy(() => import("./Migrations/002_OrchestrationCommandReceipts.ts"));
const Migration0003 = lazy(() => import("./Migrations/003_CheckpointDiffBlobs.ts"));
const Migration0004 = lazy(() => import("./Migrations/004_ProviderSessionRuntime.ts"));
const Migration0005 = lazy(() => import("./Migrations/005_Projections.ts"));
const Migration0006 = lazy(() => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"));
const Migration0007 = lazy(() => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"));
const Migration0008 = lazy(() => import("./Migrations/008_ProjectionThreadActivitySequence.ts"));
const Migration0009 = lazy(() => import("./Migrations/009_ProviderSessionRuntimeMode.ts"));
const Migration0010 = lazy(() => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"));
const Migration0011 = lazy(() => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"));
const Migration0012 = lazy(() => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"));
const Migration0013 = lazy(() => import("./Migrations/013_ProjectionThreadProposedPlans.ts"));
const Migration0014 = lazy(() => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"));
const Migration0015 = lazy(() => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"));
const Migration0016 = lazy(() => import("./Migrations/016_CanonicalizeModelSelections.ts"));
const Migration0017 = lazy(() => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"));
const Migration0018 = lazy(() => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"));
const Migration0019 = lazy(() => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"));
const Migration0020 = lazy(() => import("./Migrations/020_AuthAccessManagement.ts"));
const Migration0021 = lazy(() => import("./Migrations/021_AuthSessionClientMetadata.ts"));
const Migration0022 = lazy(() => import("./Migrations/022_AuthSessionLastConnectedAt.ts"));
const Migration0023 = lazy(() => import("./Migrations/023_ProjectionThreadShellSummary.ts"));
const Migration0024 = lazy(() => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"));
const Migration0025 = lazy(() => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"));
const Migration0026 = lazy(() => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"));
const Migration0027 = lazy(() => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"));
const Migration0028 = lazy(() => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"));
const Migration0029 = lazy(() => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"));
const Migration0030 = lazy(() => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"));
const Migration0031 = lazy(() => import("./Migrations/031_AuthAuthorizationScopes.ts"));
const Migration0032 = lazy(() => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"));
const Migration0033 = lazy(() => import("./Migrations/033_ProjectionThreadsSettled.ts"));
const Migration0034 = lazy(() => import("./Migrations/034_ProjectionThreadsSnoozed.ts"));
const Migration0035 = lazy(() => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"));
const Migration0036 = lazy(() => import("./Migrations/036_ProjectionThreadsPinned.ts"));
const Migration0037 = lazy(() => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"));
const Migration0038 = lazy(() => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"));
const Migration0039 = lazy(() => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"));
const Migration0040 = lazy(() => import("./Migrations/040_ProjectionProjectFaviconPath.ts"));
const Migration0041 = lazy(() => import("./Migrations/041_AuthSessionClientConnection.ts"));
const Migration0042 = lazy(() => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"));
const Migration0043 = lazy(() => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"));
const Migration0044 = lazy(() => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"));
const Migration0045 = lazy(() => import("./Migrations/045_ProjectionProjectsAutoPull.ts"));
const Migration0046 = lazy(() => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"));
const Migration0047 = lazy(() => import("./Migrations/047_ProjectionProjectIcon.ts"));
const Migration0048 = lazy(() => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"));
const Migration0049 = lazy(() => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"));
const Migration0050 = lazy(() => import("./Migrations/050_ProjectionThreadPullRequests.ts"));
const Migration0051 = lazy(() => import("./Migrations/051_ProjectionThreadMessageContext.ts"));
const Migration0052 = lazy(() => import("./Migrations/052_ProjectionThreadTitleState.ts"));
const Migration0053 = lazy(() => import("./Migrations/053_PullRequestFilesViewed.ts"));
const Migration0054 = lazy(() => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"));
const Migration0055 = lazy(() => import("./Migrations/055_OrchestrationV2.ts"));
const Migration0056 = lazy(() => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"));
const Migration0057 = lazy(() => import("./Migrations/057_ScheduledTaskWebhooks.ts"));
const Migration0058 = lazy(() => import("./Migrations/058_WebhookRelayDeliveries.ts"));
const Migration0059 = lazy(() => import("./Migrations/059_McpAppModelContext.ts"));
const Migration0060 = lazy(() => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"));
const Migration0061 = lazy(() => import("./Migrations/061_PullRequestReviewGuides.ts"));
const Migration0062 = lazy(() => import("./Migrations/062_ThreadFailureLookupIndex.ts"));
const Migration0063 = lazy(() => import("./Migrations/063_DropUnusedV1Projections.ts"));
const Migration0064 = lazy(() => import("./Migrations/064_TurnItemMessageOrdinalIndex.ts"));
const Migration0065 = lazy(() => import("./Migrations/065_NativeAttemptReceipts.ts"));
const Migration0066 = lazy(() => import("./Migrations/066_ConversationHistoryIndexes.ts"));
const Migration0067 = lazy(() => import("./Migrations/067_TotOutcomeReceipts.ts"));
const Migration0068 = lazy(() => import("./Migrations/068_PerformanceIndexes.ts"));
const Migration0069 = lazy(() => import("./Migrations/069_TurnItemsThreadTypeIndex.ts"));
const Migration0070 = lazy(() => import("./Migrations/070_RestartRecoveryIndexes.ts"));

export const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [37, "ProjectionTurnsKeysetIndex", Migration0037],
  [38, "ProjectionThreadsPinOrderKey", Migration0038],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "AuthSessionClientConnection", Migration0041],
  [42, "ProjectionThreadLinkedPullRequest", Migration0042],
  [43, "ProjectionThreadsUnsettledAt", Migration0043],
  [44, "ClearAutomaticProjectModelDefaults", Migration0044],
  [45, "ProjectionProjectsAutoPull", Migration0045],
  [46, "RepairAutomaticSettlementTimestamps", Migration0046],
  [47, "ProjectionProjectIcon", Migration0047],
  [48, "ProjectionThreadBranchPullRequest", Migration0048],
  [49, "ProjectionThreadsActiveOrderKey", Migration0049],
  [50, "ProjectionThreadPullRequests", Migration0050],
  [51, "ProjectionThreadMessageContext", Migration0051],
  [52, "ProjectionThreadTitleState", Migration0052],
  [53, "PullRequestFilesViewed", Migration0053],
  [54, "ProjectionThreadsAutoSettleDisabledAt", Migration0054],
  // Preserve this migration's schema. Future V2 schema changes need new migrations.
  [55, "OrchestrationV2", Migration0055],
  [56, "RemoveRedundantProjectionIndexes", Migration0056],
  [57, "ScheduledTaskWebhooks", Migration0057],
  [58, "WebhookRelayDeliveries", Migration0058],
  [59, "McpAppModelContext", Migration0059],
  [60, "ThreadSnapshotWindowIndexes", Migration0060],
  [61, "PullRequestReviewGuides", Migration0061],
  [62, "ThreadFailureLookupIndex", Migration0062],
  [63, "DropUnusedV1Projections", Migration0063],
  [64, "TurnItemMessageOrdinalIndex", Migration0064],
  [65, "NativeAttemptReceipts", Migration0065],
  [66, "ConversationHistoryIndexes", Migration0066],
  [67, "TotOutcomeReceipts", Migration0067],
  [68, "PerformanceIndexes", Migration0068],
  [69, "TurnItemsThreadTypeIndex", Migration0069],
  [70, "RestartRecoveryIndexes", Migration0070],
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
