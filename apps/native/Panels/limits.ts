import { phoneLimitSnapshot } from "./model/usage-limits";

export function project(...args: Parameters<typeof phoneLimitSnapshot>) {
  return JSON.stringify(phoneLimitSnapshot(...args));
}
