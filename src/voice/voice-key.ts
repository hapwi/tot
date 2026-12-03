import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const VOICE_KEY_ENV = "TOT_OPENAI_VOICE_API_KEY";

export type VoiceKeySource = "environment" | "settings";

export interface VoiceKeyStatus {
  configured: boolean;
  source: VoiceKeySource | null;
}

/**
 * The OpenAI API key Live Voice uses. It stays on the host: the environment variable wins,
 * otherwise the key saved from Settings in an owner-only file in the Tot data directory. It is
 * read for each call, so saving or clearing it never needs a restart.
 */
export class VoiceKey {
  readonly path: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(dataDir: string, env: NodeJS.ProcessEnv = process.env) {
    this.path = join(dataDir, "voice", "openai-api-key");
    this.env = env;
  }

  read(): { key: string; source: VoiceKeySource } | null {
    const fromEnv = this.env[VOICE_KEY_ENV]?.trim();
    if (fromEnv) return { key: fromEnv, source: "environment" };
    let saved = "";
    try {
      saved = readFileSync(this.path, "utf8").trim();
    } catch {
      return null;
    }
    return saved ? { key: saved, source: "settings" } : null;
  }

  status(): VoiceKeyStatus {
    const found = this.read();
    return { configured: Boolean(found), source: found?.source ?? null };
  }

  /** Saves the key. The error never repeats the submitted value. */
  save(value: unknown): VoiceKeyStatus {
    const key = typeof value === "string" ? value.trim() : "";
    if (!/^sk-[\x21-\x7e]{20,300}$/.test(key))
      throw new Error("That doesn’t look like an OpenAI API key. Keys start with sk-.");
    const dir = join(this.path, "..");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const temp = join(dir, `.openai-api-key.${randomUUID()}`);
    try {
      writeFileSync(temp, `${key}\n`, { mode: 0o600, flag: "wx" });
      renameSync(temp, this.path);
    } finally {
      rmSync(temp, { force: true });
    }
    chmodSync(this.path, 0o600);
    return this.status();
  }

  clear(): VoiceKeyStatus {
    rmSync(this.path, { force: true });
    return this.status();
  }
}
