import { phoneLimitSnapshot } from "../../../src/shared/usage-limits";

export function project(...args: Parameters<typeof phoneLimitSnapshot>) {
  return JSON.stringify(phoneLimitSnapshot(...args));
}
