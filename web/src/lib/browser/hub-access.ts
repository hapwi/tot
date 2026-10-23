// Adapted from T3 Code (MIT), revision 16918b57d6754d6f145e9b6367c825aa31a740da.
// Copyright (c) 2026 T3 Tools Inc. See ../chat/LICENSE.t3.
export interface DeviceHubAccess {
  readonly httpBase: string;
  readonly wsBase: string;
  readonly query: Readonly<Record<string, string>>;
  readonly credentials: boolean;
}

export const withDeviceHubQuery = (url: string, access: DeviceHubAccess): string => {
  const entries = Object.entries(access.query);
  if (entries.length === 0) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${new URLSearchParams(entries).toString()}`;
};
