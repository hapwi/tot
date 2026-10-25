import {
  appPresets,
  type AppConnectionView,
  type AppConnectionsView,
  type AppPreset,
} from "../../../src/shared/app-connections.ts";

export type ConnectionRow = {
  key: string;
  name: string;
  description: string;
  category: string;
  icon: string | null;
  preset?: AppPreset;
  connection?: AppConnectionView;
};
export function connectionRows(view: AppConnectionsView, query: string, category: string) {
  const saved = view.connections.map((connection) => {
    const preset = appPresets.find((row) => row.id === connection.presetId);
    return {
      key: connection.id,
      name: connection.name,
      description: preset?.description ?? new URL(connection.url).hostname,
      category: preset?.category ?? "Custom",
      icon: preset?.icon ?? null,
      preset,
      connection,
    };
  });
  const available = view.presets
    .filter((preset) => !view.connections.some((connection) => connection.url === preset.url))
    .map((preset) => ({ key: preset.id, ...preset, preset }));
  const needle = query.trim().toLowerCase();
  const rows: ConnectionRow[] = [...saved, ...available].filter(
    (row) =>
      (category === "All" || category === row.category) &&
      `${row.name} ${row.description} ${row.category}`.toLowerCase().includes(needle),
  );
  return [
    { title: "Connected", rows: rows.filter((row) => row.connection?.status === "connected") },
    {
      title: "Needs attention",
      rows: rows.filter(
        (row) => row.connection && !["connected", "disconnected"].includes(row.connection.status),
      ),
    },
    {
      title: "Available",
      rows: rows.filter((row) => !row.connection || row.connection.status === "disconnected"),
    },
  ].filter((group) => group.rows.length);
}

export const connectionStatus = (row: AppConnectionView) =>
  ({
    disconnected: "Connect",
    checking: "Checking",
    "needs-sign-in": "Needs sign-in",
    connected: "Connected",
    unavailable: "Unavailable",
  })[row.status];
