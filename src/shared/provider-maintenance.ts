/** What Tot shows about the providers of one Tot Chat host. Built on that host from its native T3 catalog. */
export type ProviderUpdateStatus =
  | "idle"
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "unchanged";

export type ProviderUpdateState = {
  status: ProviderUpdateStatus;
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  output: string | null;
};

export type ProviderRow = {
  instanceId: string;
  driver: string;
  name: string;
  enabled: boolean;
  installed: boolean;
  version: string | null;
  status: "ready" | "warning" | "error" | "disabled";
  auth: "authenticated" | "unauthenticated" | "unknown";
  authType?: string | null;
  authLabel: string | null;
  message: string | null;
  /** Newest published provider version, independent of compatibility repair recommendations. */
  latestVersion: string | null;
  /** Exact compatibility repair only; ordinary updates use the native latest action. */
  targetVersion?: string | null;
  behindLatest: boolean;
  /** The host can run this provider's update itself; otherwise the tool that installed it updates it. */
  canUpdate: boolean;
  /** The newest version is known not to work with this Tot Chat build. */
  incompatible: boolean;
  versionMessage: string | null;
  installationMethod?: string;
  checkedAt: string | null;
  update: ProviderUpdateState | null;
  /** The T3-configured fields Tot can show. Null when the host did not report the instance's settings. */
  config: {
    binaryPath: string;
    homePath: string;
    launchArgs: string;
    customModels: number;
    environment: string[];
  } | null;
  /** Earlier hosts report T3-managed rows; current Tot hosts always return null. */
  managedBy: "t3-code" | null;
  /** The running Tot Chat conversation depends on it. */
  inUse: boolean;
};

export type ProviderMaintenanceView =
  | { available: false; reason: string }
  | {
      available: true;
      refreshing?: boolean;
      refreshError?: string;
      host: { name: string; environmentId: string };
      updateChecks: boolean;
      lastCheckedAt: string | null;
      drivers: string[];
      providers: ProviderRow[];
    };

export const ACTIVE_UPDATE: ProviderUpdateStatus[] = ["queued", "running"];

export function updateActive(row: Pick<ProviderRow, "update">) {
  return row.update ? ACTIVE_UPDATE.includes(row.update.status) : false;
}

/** The host would accept an Update click for this row. */
export function updateCandidate(row: ProviderRow) {
  return (
    row.enabled &&
    row.installed &&
    (row.behindLatest || Boolean(row.targetVersion && row.targetVersion !== row.version)) &&
    (row.targetVersion != null || row.latestVersion !== null) &&
    row.canUpdate &&
    !row.incompatible &&
    !updateActive(row)
  );
}

/** Rows that have a newer version, whether or not Tot can install it. */
export function outdated(row: ProviderRow) {
  return row.enabled && row.installed && row.behindLatest && row.latestVersion !== null;
}

export function versionLabel(version: string) {
  return version.startsWith("v") ? version : `v${version}`;
}

/** One key per host, instance and new version, so a toast appears once per version. */
export function updateKey(environmentId: string, row: ProviderRow) {
  return `${environmentId}|${row.instanceId}|${row.latestVersion}`;
}

export function updateProgress(row: ProviderRow) {
  const state = row.update;
  if (!state) return null;
  if (state.status === "queued") return state.message ?? "Waiting for another update to finish";
  if (state.status === "running") return state.message ?? "Updating";
  return null;
}

const DISMISSED_LIMIT = 200;

/** Candidates the launch notice may still offer: newer than what the user dismissed or already saw. */
export function noticeRows(
  environmentId: string,
  rows: ProviderRow[],
  dismissed: ReadonlySet<string>,
  seen: ReadonlySet<string>,
) {
  return rows.filter(
    (row) =>
      outdated(row) &&
      !row.incompatible &&
      !dismissed.has(updateKey(environmentId, row)) &&
      !seen.has(updateKey(environmentId, row)),
  );
}

export function rememberDismissed(keys: readonly string[], added: readonly string[]) {
  return [...new Set([...keys, ...added])].slice(-DISMISSED_LIMIT);
}

export function noticeTitle(rows: readonly ProviderRow[]) {
  const [only] = rows;
  return rows.length === 1 && only?.latestVersion
    ? `Update Available: ${only.name} ${versionLabel(only.latestVersion)}`
    : "Provider updates available";
}

export type UpdateOutcome = "waiting" | "running" | "succeeded" | "failed" | "unchanged";

/**
 * Where an update the user started at `since` stands. The native state may still hold an older
 * result until it reports the new run, so a finished state counts only when it is not older.
 */
export function updateOutcome(row: ProviderRow | undefined, since: number): UpdateOutcome {
  const state = row?.update;
  if (!row || !state) return "waiting";
  if (ACTIVE_UPDATE.includes(state.status)) return "running";
  const finished = Date.parse(state.finishedAt ?? "");
  if (!Number.isFinite(finished) || finished < since - 2000) return "waiting";
  return state.status === "succeeded" || state.status === "failed" || state.status === "unchanged"
    ? state.status
    : "waiting";
}

/**
 * Enabled providers first, in host order with installed ones ahead of missing installs; disabled ones
 * follow as their own group. Settings shows the two groups differently.
 */
export function providerGroups(rows: readonly ProviderRow[]) {
  const enabled = rows.filter((row) => row.enabled);
  return {
    enabled: [
      ...enabled.filter((row) => row.installed),
      ...enabled.filter((row) => !row.installed),
    ],
    disabled: rows.filter((row) => !row.enabled),
  };
}
