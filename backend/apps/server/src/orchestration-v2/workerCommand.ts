const searchFlags = new Set([
  "-n", "-i", "-S", "-s", "-F", "-w", "-l", "-c", "-v", "-H", "-N", "-u", "-uu", "-uuu",
  "--line-number", "--ignore-case", "--smart-case", "--fixed-strings", "--word-regexp",
  "--files-with-matches", "--count", "--hidden", "--no-ignore", "--no-config", "--color=never",
]);
const searchFlag = (word: string) => searchFlags.has(word) || /^-[niSsFwlcHvN]{2,6}$/u.test(word);

const programs = new Set([
  "rg", "grep", "find", "git", "gh", "cargo", "npm", "bun", "pnpm", "yarn", "npx", "node",
  "python", "python3", "ruby", "sh", "bash", "zsh", "ls", "cat", "sed", "head", "tail",
  "nl", "stat", "wc", "pwd", "readlink", "diff", "curl", "wget", "jq", "printf", "echo",
  "mkdir", "cp", "mv", "rm", "touch", "rustfmt", "pytest", "vitest", "tsc", "make",
  "true", "false", "sleep", "test", "env", "which", "command", "cd", "file", "sort", "cut",
  "apply_patch", "xargs", "awk", "perl", "ps", "df", "du",
]);
const checkPrograms = new Set(["cargo", "npm", "bun", "pnpm", "yarn", "npx"]);
const checkActions = new Set(["test", "check", "lint", "typecheck", "build", "fmt", "clippy"]);
const gitActions = new Set([
  "status", "diff", "log", "show", "rev-parse", "rev-list", "worktree", "branch", "add", "fetch",
  "remote", "merge", "commit", "grep", "ls-files", "check-ignore", "push", "tag", "blame",
]);
const scriptPrograms = new Set(["node", "python", "python3", "ruby", "sh", "bash", "zsh"]);
const fileOperands = new Set([
  "cat", "ls", "head", "tail", "nl", "stat", "wc", "readlink", "diff", "cd", "file",
  "rustfmt", "pytest", "vitest", "tsc", "node", "python", "python3", "ruby",
]);
const knownDirs = new Set([
  ".", "src", "test", "tests", "docs", "apps", "backend", "packages", "scripts", "web", "public",
]);
const privatePath = /secret|credential|password|bearer|api[-_]?key|(?:^|[./_-])(?:auth|tokens?|private|settings|env|ssh|aws|kube|pem|p12|npmrc|netrc)(?=$|[./_-])/iu;
const keyLikePath = /(?:^|[./_-])(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|ya29\.|eyJ[A-Za-z0-9_-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{12,})/u;

export function workerFileName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1024 || privatePath.test(value) || keyLikePath.test(value) ||
      !/^(?:[A-Za-z]:)?[A-Za-z0-9_./\\-]+$/u.test(value)) return undefined;
  const file = value.split(/[/\\]/u).at(-1) ?? "";
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}(?:\.[A-Za-z][A-Za-z0-9_-]{0,15})*\.(?:[cm]?[jt]sx?|rs|py|rb|go|swift|css|html|md|toml|sql|lock|sh|ya?ml)$/u.test(file))
    return ["README", "CHANGELOG", "LICENSE", "Cargo.lock"].includes(file) ? file : undefined;
  return file.length <= 64 && !/[a-z\d]{8,}\d{3,}|[a-f\d]{16,}/iu.test(file) ? file : undefined;
}

type Segment = { words: string[]; next?: "&&" | "||" | "|" | ";" };

function unwrapped(command: string): string {
  const wrapper = /^(["']?)(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh)\1 -l?c (.*)$/u.exec(command);
  if (!wrapper) return command;
  const script = wrapper[2]!;
  if (/^'(?:[^']|'\\'')*'$/u.test(script)) return script.slice(1, -1).replace(/'\\''/gu, "'");
  if (/^"(?:[^"\\$`]|\\["\\])+"$/u.test(script))
    return script.slice(1, -1).replace(/\\(["\\])/gu, "$1");
  return command;
}

function shellSegments(command: string): Segment[] | undefined {
  if (command.length > 4096 || /[^\x20-\x7e\t]/u.test(command)) return undefined;
  const script = unwrapped(command.trim());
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
      segment.next = operator as Segment["next"];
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

function simpleRgArguments(args: string[]): { flags: string[]; paths: string[] } | undefined {
  const flags: string[] = [];
  let files = false;
  let explicitPattern = false;
  let index = 0;
  for (; index < args.length && args[index]!.startsWith("-"); index++) {
    const flag = args[index]!;
    if (flag === "--") { index++; break; }
    if (flag === "--files") { flags.push(flag); files = true; continue; }
    if (flag === "-g" || flag === "--glob" || flag === "-e" || flag === "--regexp") {
      if (args[++index] === undefined) return undefined;
      flags.push(flag, "…");
      if (flag === "-e" || flag === "--regexp") explicitPattern = true;
      continue;
    }
    if (!searchFlag(flag)) return undefined;
    flags.push(flag);
  }
  if (files && explicitPattern) return undefined;
  if (!files && !explicitPattern) {
    if (args[index++] === undefined) return undefined;
    flags.push("…");
  }
  const paths = args.slice(index);
  if (paths.some((path) => path.startsWith("-"))) return undefined;
  return { flags, paths };
}

function pathOperand(path: string): string {
  if (knownDirs.has(path.replace(/\/$/u, ""))) return path;
  const parts = path.replace(/^\.\//u, "").replace(/\/$/u, "").split("/");
  if (parts.length > 1 && path.length <= 160 && knownDirs.has(parts[0]!) &&
      parts.every((part) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,47}$/u.test(part) &&
        !/[a-f\d]{16,}/iu.test(part)) &&
      !privatePath.test(path) && !keyLikePath.test(path) &&
      (workerFileName(path) !== undefined || parts.every((part) => !part.includes(".")))) return path;
  return workerFileName(path) ?? "…";
}

function commandLine(words: string[]): { title: string; preview: string; simpleRg: boolean } {
  const [raw = "", ...args] = words;
  const name = raw.replace(/^(?:\/usr)?\/bin\//u, "");
  if (!programs.has(name)) return { title: "Command", preview: "…", simpleRg: false };
  const rg = name === "rg" ? simpleRgArguments(args) : undefined;
  const title = name === "rg" || name === "grep" || name === "find" ? "File search"
    : name === "git" ? "Git command"
    : checkPrograms.has(name) && (checkActions.has(args[0] ?? "") || checkActions.has(args[1] ?? "")) ? "Run checks"
    : scriptPrograms.has(name) ? "Run script"
    : ["cat", "head", "tail", "nl"].includes(name) ? "File read" : "Command";
  const preview: string[] = [name];
  const add = (word: string) => { if (word !== "…" || preview.at(-1) !== "…") preview.push(word); };
  if (rg) {
    rg.flags.slice(0, 6).forEach(add);
    if (rg.flags.length > 6) add("…");
    rg.paths.slice(0, 3).map(pathOperand).forEach(add);
    if (rg.paths.length > 3) add("…");
  } else {
    let action = 0;
    let acceptPaths = fileOperands.has(name);
    let manyPaths = !scriptPrograms.has(name);
    if ((name === "git" && gitActions.has(args[0] ?? "")) ||
        (checkPrograms.has(name) && (checkActions.has(args[0] ?? "") || args[0] === "run"))) {
      add(args[action++]!);
      if (preview.at(-1) === "run" && checkActions.has(args[action] ?? "")) add(args[action++]!);
    }
    for (const arg of args.slice(action, action + 6)) {
      if ((name === "git" && ["--short", "--branch", "--stat", "--oneline", "--name-only", "--check", "--porcelain", "--porcelain=v1", "--show-toplevel"].includes(arg)) ||
          (name === "node" && ["--test", "--check", "-e", "--eval", "--input-type=module"].includes(arg)) ||
          (checkPrograms.has(name) && ["--locked", "--offline", "--no-run", "--watch", "--run"].includes(arg)) ||
          (["python", "python3", "ruby", "sh", "bash", "zsh"].includes(name) && ["-c", "-e", "-lc"].includes(arg))) {
        add(arg);
        if (["-e", "--eval", "-c", "-lc"].includes(arg)) { add("…"); break; }
        if (arg === "--test") manyPaths = true;
      } else {
        add(acceptPaths && !arg.startsWith("-") ? pathOperand(arg) : "…");
        if (arg.startsWith("-") || !manyPaths) acceptPaths = false;
      }
    }
    if (args.length > action + 6) add("…");
  }
  return { title, preview: preview.join(" "), simpleRg: rg !== undefined };
}

export function workerCommand(input: unknown): { title: string; preview?: string; simpleRg: boolean; inputHidden?: true; outputAllowed?: true } {
  const command = typeof input === "string" ? input
    : typeof input === "object" && input !== null && "command" in input && typeof input.command === "string"
      ? input.command
      : typeof input === "object" && input !== null && "cmd" in input && typeof input.cmd === "string"
        ? input.cmd : "";
  const segments = shellSegments(command);
  if (!segments) {
    const lead = /^[A-Za-z0-9_/.-]+(?=[ \t]|$)/u.exec(unwrapped(command.slice(0, 4096).trim()))?.[0];
    const line = commandLine(lead ? [lead] : []);
    return { title: line.title, ...(line.preview !== "…" ? { preview: `${line.preview} …` } : {}), simpleRg: false, inputHidden: true };
  }
  const lines = segments.map(({ words }) => commandLine(words));
  const first = lines[0]!;
  const preview = lines.slice(0, 4).map((line, index) =>
    line.preview + (segments[index]!.next === ";" ? ";" : segments[index]!.next ? ` ${segments[index]!.next}` : "")).join(" ") +
    (lines.length > 4 ? " …" : "");
  return {
    title: lines.length === 1 ? first.title : "Command",
    ...(preview !== "…" ? { preview: preview.length <= 200 ? preview : `${preview.slice(0, 197)}…` } : {}),
    simpleRg: lines.length === 1 && first.simpleRg,
    ...(preview.includes("…") || preview.length > 200 || segments.some(({ words }, index) => {
      const safe = lines[index]!.preview.split(" ");
      return words.slice(1).some((word, offset) => safe[offset + 1] !== word);
    }) ? { inputHidden: true as const } : {}),
    ...(segments.every(({ words }) => {
      const [program = "", action] = words;
      const name = program.replace(/^(?:\/usr)?\/bin\//u, "");
      return name === "git" && (action === "status" || action === "diff" && words.includes("--check")) ||
        checkPrograms.has(name) && (action === "test" || action === "check" ||
          action === "run" && (words[2] === "test" || words[2] === "check")) ||
        name === "node" && action === "--test";
    }) && !preview.includes("…") ? { outputAllowed: true as const } : {}),
  };
}
