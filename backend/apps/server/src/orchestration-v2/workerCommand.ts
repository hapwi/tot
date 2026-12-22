import { WORKER_INPUT_LIMIT, workerActivityText } from "../../../../packages/shared/src/workerActivityText.ts";

const searchFlags = new Set([
  "-n", "-i", "-S", "-s", "-F", "-w", "-l", "-c", "-v", "-H", "-N", "-u", "-uu", "-uuu",
  "--line-number", "--ignore-case", "--smart-case", "--fixed-strings", "--word-regexp",
  "--files-with-matches", "--count", "--hidden", "--no-ignore", "--no-config", "--color=never",
]);
const searchFlag = (word: string) => searchFlags.has(word) || /^-[niSsFwlcHvN]{2,6}$/u.test(word);

const checkPrograms = new Set(["cargo", "npm", "bun", "pnpm", "yarn", "npx"]);
const checkActions = new Set(["test", "check", "lint", "typecheck", "build", "fmt", "clippy"]);
const scriptPrograms = new Set(["node", "python", "python3", "ruby", "sh", "bash", "zsh"]);

const privatePath = /secret|credential|password|bearer|api[-_]?key|(?:^|[./_-])(?:auth|tokens?|private|settings|ssh|aws|kube|gnupg|keychain|keyring|pem|p12|pfx|jks|npmrc|netrc|pypirc|id_rsa|id_ed25519)(?=$|[./_-])/iu;
const keyLikePath = /(?:^|[./_-])(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|ya29\.|eyJ[A-Za-z0-9_-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{12,})/u;
const dotEnvPath = /(?:^|[/\\])\.env(?:\.(?!example$|sample$|template$|dist$)[^/\\\s'"]+)?$/iu;
const sensitiveFileOperand = /(?:^|[/\\])(?:\.(?:env(?:\.(?!example$|sample$|template$|dist$)[^/\\\s'"]+)?|ssh|aws|kube|gnupg|npmrc|netrc|pypirc|git-credentials)|id_(?:rsa|ed25519|ecdsa|dsa)|[^/\\\s'"]+\.(?:pem|p12|pfx|jks|key)|(?:credentials|auth|secrets?)\.json|environ)(?:$|[/\\])/iu;
const sensitiveSubcommands = [
  /\bgh\s+auth\s+token\b/iu,
  /\bgcloud\s+auth\s+print-(?:access|identity)-token\b/iu,
  /\baws\s+(?:sts\s+get-session-token|configure\s+get)\b/iu,
  /\bsecurity\s+find-(?:generic|internet)-password\b/iu,
  /\bop\s+(?:read|item\s+get)\b/iu,
  /\bpass\s+show\b/iu,
  /\bvault\s+kv\s+get\b/iu,
  /\bsecret-tool\s+lookup\b/iu,
  /\bbw\s+get\b/iu,
  /\/proc\/[^/\s]+\/environ\b/u,
];

export function isSensitivePath(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  return dotEnvPath.test(value) || privatePath.test(value) || keyLikePath.test(value) || sensitiveFileOperand.test(value);
}

export function workerFileName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1024 || isSensitivePath(value) ||
      !/^(?:[A-Za-z]:)?[A-Za-z0-9_./\\-]+$/u.test(value)) return undefined;
  const file = value.split(/[/\\]/u).at(-1) ?? "";
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}(?:\.[A-Za-z][A-Za-z0-9_-]{0,15})*\.(?:[cm]?[jt]sx?|rs|py|rb|go|swift|css|html|md|toml|sql|lock|sh|ya?ml|json)$/u.test(file))
    return ["README", "CHANGELOG", "LICENSE", "Cargo.lock", "Makefile", "Dockerfile"].includes(file) ? file : undefined;
  return file.length <= 64 && !/[a-z\d]{8,}\d{3,}|[a-f\d]{16,}/iu.test(file) ? file : undefined;
}

export function workerDisplayPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || isSensitivePath(trimmed)) return undefined;
  const normalized = trimmed.replace(/\\/gu, "/").replace(/\/+$/u, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) return undefined;
  if (!normalized.startsWith("/") && normalized.length <= 120) return normalized;
  const repoRoots = new Set(["src", "apps", "backend", "packages", "test", "tests", "docs", "scripts", "web", "public"]);
  const rootIndex = parts.findIndex((part) => repoRoots.has(part));
  const shortened = rootIndex >= 0
    ? parts.slice(rootIndex).join("/")
    : parts.slice(-Math.min(parts.length, 3)).join("/");
  return shortened.length <= 120 ? shortened : shortened.slice(shortened.length - 119);
}

export function unwrapShellCommand(command: string): string {
  const trimmed = command.trim();
  const wrapper = /^(["']?)(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh)\1\s+-[a-z]*c\s+([\s\S]+)$/u.exec(trimmed);
  if (!wrapper) return trimmed;
  const script = wrapper[2]!.trim();
  if (script.startsWith("'") && script.endsWith("'") && script.length >= 2) {
    const inner = script.slice(1, -1);
    if (!/(?:^|[^\\])'(?!\\'')(?!$)/u.test(inner.replace(/'\\''/gu, "")))
      return inner.replace(/'\\''/gu, "'").trim();
  }
  if (script.startsWith('"') && script.endsWith('"') && script.length >= 2) {
    const inner = script.slice(1, -1);
    if (!/(?:^|[^\\])"/u.test(inner))
      return inner.replace(/\\(["\\])/gu, "$1").trim();
  }
  return trimmed;
}

type Segment = { words: string[]; next?: "&&" | "||" | "|" | ";" };

function shellSegments(script: string): Segment[] | undefined {
  if (script.length > 4096 || /[^\x20-\x7e\t]/u.test(script)) return undefined;
  const token = /[ \t]+|'([^']*)'|"([^"\\$`]*)"|(&&|\|\||[|;])|([\w./:=+%,-]+)/y;
  const segments: Segment[] = [{ words: [] }];
  for (let index = 0; index < script.length;) {
    token.lastIndex = index;
    const match = token.exec(script);
    if (!match) return undefined;
    const [, single, double, operator, bare] = match;
    const segment = segments.at(-1)!;
    if (operator !== undefined) {
      if (!segment.words.length || segments.length >= 8) return undefined;
      segment.next = operator as "&&" | "||" | "|" | ";";
      segments.push({ words: [] });
    } else if (single !== undefined || double !== undefined || bare !== undefined) {
      if (segment.words.length >= 64 || (index > 0 && !/[ \t;|&]/u.test(script[index - 1]!)))
        return undefined;
      segment.words.push(single ?? double ?? bare!);
    }
    index = token.lastIndex;
  }
  return segments.at(-1)!.words.length ? segments : undefined;
}

function isSimpleRg(segments: Segment[] | undefined): boolean {
  if (!segments || segments.length !== 1) return false;
  const [raw = "", ...args] = segments[0]!.words;
  if (!["rg", "bgrep"].includes(raw.replace(/^(?:\/usr)?\/bin\//u, ""))) return false;
  let files = false;
  let explicitPattern = false;
  let index = 0;
  for (; index < args.length && args[index]!.startsWith("-"); index++) {
    const flag = args[index]!;
    if (flag === "--") { index++; break; }
    if (flag === "--files") { files = true; continue; }
    if (flag === "-g" || flag === "--glob" || flag === "-e" || flag === "--regexp") {
      if (args[++index] === undefined) return false;
      if (flag === "-e" || flag === "--regexp") explicitPattern = true;
      continue;
    }
    if (!searchFlag(flag)) return false;
  }
  if (files && explicitPattern) return false;
  if (!files && !explicitPattern && args[index++] === undefined) return false;
  return !args.slice(index).some((path) => path.startsWith("-"));
}

export function isSensitiveCommand(script: string): boolean {
  if (sensitiveSubcommands.some((pattern) => pattern.test(script))) return true;
  for (const part of script.split(/(?:\r?\n|&&|\|\||[|;])/u)) {
    const words = part.trim().split(/\s+/u).filter(Boolean);
    if (words.length === 0) continue;
    let index = 0;
    while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index]!)) index++;
    const cmd = words[index]?.replace(/^(?:\/usr)?\/bin\//u, "") ?? "";
    const rest = words.slice(index + 1);
    if (cmd === "printenv" || (cmd === "env" && rest.every((word) => word.startsWith("-"))) ||
        (cmd === "set" && rest.length === 0) ||
        (cmd === "export" && (rest.length === 0 || rest.includes("-p"))) ||
        (cmd === "declare" && rest.includes("-x") && !rest.some((word) => word.includes("="))) ||
        (cmd === "compgen" && rest.includes("-v"))) {
      return true;
    }
    for (const word of rest) {
      const cleaned = word.replace(/^['"]|['"]$/gu, "");
      if (cleaned && !cleaned.startsWith("-") && sensitiveFileOperand.test(cleaned)) return true;
    }
  }
  return false;
}

function classifyTitle(script: string): string {
  const firstSegment = script.split(/(?:\r?\n|&&|\|\||[|;])/u, 1)[0]?.trim() ?? "";
  const words = firstSegment.split(/\s+/u).filter(Boolean);
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index]!)) index++;
  const name = (words[index] ?? "").replace(/^['"]|['"]$/gu, "").replace(/^(?:\/usr)?\/bin\//u, "");
  const arg0 = words[index + 1] ?? "";
  const arg1 = words[index + 2] ?? "";
  if (["rg", "bgrep", "grep", "find", "fd", "bfd"].includes(name)) return "File search";
  if (name === "git") return "Git command";
  if (checkPrograms.has(name) && (checkActions.has(arg0) || checkActions.has(arg1))) return "Run checks";
  if (scriptPrograms.has(name)) return "Run script";
  if (["cat", "head", "tail", "nl"].includes(name)) return "File read";
  return "Command";
}

function commandPreview(sanitizedCommand: string): string | undefined {
  const lines = sanitizedCommand.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return undefined;
  const joined = lines.length === 1 ? lines[0]! : lines.join("; ");
  const collapsed = joined.replace(/[ \t]+/gu, " ").trim();
  if (!collapsed) return undefined;
  return collapsed.length <= 200 ? collapsed : `${collapsed.slice(0, 197)}…`;
}

export function extractCommandText(input: unknown): string {
  if (typeof input === "string") return input;
  if (typeof input === "object" && input !== null) {
    if ("command" in input && typeof input.command === "string") return input.command;
    if ("cmd" in input && typeof input.cmd === "string") return input.cmd;
    if ("CommandLine" in input && typeof input.CommandLine === "string") return input.CommandLine;
  }
  return "";
}

export function workerCommand(input: unknown): {
  title: string;
  preview?: string;
  fullCommand?: string;
  inputRedacted?: boolean;
  inputTruncated?: boolean;
  simpleRg: boolean;
  inputHidden?: true;
  outputAllowed?: true;
} {
  const raw = extractCommandText(input);
  const script = unwrapShellCommand(raw);
  if (!script) return { title: "Command", simpleRg: false };
  const segments = shellSegments(script);
  const sensitive = isSensitiveCommand(script);
  const sanitized = workerActivityText(script, WORKER_INPUT_LIMIT);
  const preview = commandPreview(sanitized.text);
  const title = classifyTitle(script);
  return {
    title,
    ...(preview ? { preview } : {}),
    ...(sanitized.text ? { fullCommand: sanitized.text } : {}),
    ...(sanitized.redacted ? { inputRedacted: true } : {}),
    ...(sanitized.truncated ? { inputTruncated: true } : {}),
    simpleRg: isSimpleRg(segments),
    ...(sanitized.redacted || sensitive ? { inputHidden: true as const } : {}),
    ...(!sensitive ? { outputAllowed: true as const } : {}),
  };
}
