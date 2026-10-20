import type { HapstackBundle } from "./settings.ts";
export type InstalledHapstackBundle = Omit<HapstackBundle, "entryPath" | "root"> & { root: string };
export type HapstackFiles = Map<string, Buffer> & { modes?: Map<string, string> };
export interface HapstackUpdate {
  status?: "unchecked" | "checking" | "up_to_date" | "check_failed" | "incompatible";
  lastChecked?: string;
  lastSuccessfulAt?: string | null;
  availableVersion?: string;
  availableCommit?: string;
  error?: string | null;
}
