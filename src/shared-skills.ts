import { totSkillSelector } from "../backend/packages/shared/src/totSkillInvocation.ts";
import { harnessGuides } from "../backend/packages/shared/src/totHarnessGuides.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { localBundleMatchesPin, requestWorkflow } from "./hapstack-context.ts";
import { hapstackContents } from "./hapstack-contents.ts";
import { safeBundlePath } from "./hapstack-updates.ts";
import type { Store } from "./store.ts";
import type { McpTool } from "./shared/worker-mcp.ts";

type FileEntry = { path: string; digest: string };
type Manifest = { name: string; description: string; files: FileEntry[] };
export type Skill = { userInvocationOnly?: boolean; id: string; description: string; revision: string; root: string; source: string };
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const shadcnRoot = fileURLToPath(new URL("../vendor/shadcn/", import.meta.url));
const shadcnSource = JSON.parse(readFileSync(join(shadcnRoot, "SOURCE.json"), "utf8")) as {
  repository: string;
  commit: string;
};
const builtIn: Skill = {
  id: "builtin:shadcn",
  description: "Build and maintain shadcn/ui components, themes and registries.",
  revision: shadcnSource.commit,
  source: shadcnSource.repository,
  root: shadcnRoot,
};

function plainFile(root: string, path: string) {
  if (!safeBundlePath(path)) throw new Error("Choose a path relative to the skill folder.");
  const parts = path.split("/");
  let file = root;
  if (!lstatSync(root).isDirectory()) throw new Error("The skill folder is unavailable.");
  for (const [i, part] of parts.entries()) {
    file = join(file, part);
    const stat = lstatSync(file);
    if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
      throw new Error(`Not an ordinary skill file: ${path}`);
  }
  return file;
}

function fingerprint(root: string, copy?: string) {
  let size = 0;
  const files: FileEntry[] = [];
  function visit(dir: string, relativeDir = "") {
    for (const name of readdirSync(dir).sort()) {
      const path = relativeDir ? `${relativeDir}/${name}` : name;
      if (path === ".git") continue;
      if (!safeBundlePath(path)) throw new Error(`Unsupported skill path: ${path}`);
      const from = join(root, path);
      const stat = lstatSync(from);
      if (stat.isDirectory()) {
        if (copy) mkdirSync(join(copy, path), { mode: 0o700 });
        visit(from, path);
      } else {
        if (!stat.isFile())
          throw new Error(`Skill links and special files are unsupported: ${path}`);
        size += stat.size;
        if (size > 25 * 1024 * 1024 || files.length >= 1500)
          throw new Error("This skill exceeds Tot's 25 MB or 1,500 file limit.");
        const bytes = readFileSync(from);
        if (copy) writeFileSync(join(copy, path), bytes, { mode: 0o600, flag: "wx" });
        files.push({ path, digest: hash(bytes) });
      }
    }
  }
  visit(root);
  return files;
}

const skillLibrary = (data: string) => join(data, "skills");
function atomicJson(path: string, value: unknown) {
  const tmp = `${path}.${randomUUID()}`;
  try {
    writeFileSync(tmp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Deliberate local operator action. Copy the full tree without running any of it. */
export function installSharedSkill(data: string, source: string) {
  source = resolve(source);
  const entry = plainFile(source, "SKILL.md");
  if (lstatSync(entry).size > 256 * 1024) throw new Error("SKILL.md exceeds 256 KB.");
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(readFileSync(entry, "utf8"))?.[1];
  const metadata = (key: string) =>
    new RegExp(`^${key}: *([^\\r\\n]*)`, "m")
      .exec(header ?? "")?.[1]
      ?.trim()
      .replace(/^(['"])(.*)\1$/, "$2");
  const name = metadata("name");
  const descriptionLine = metadata("description");
  const description = /^[>|]/.test(descriptionLine ?? "")
    ? /^description: [^\r\n]*\r?\n((?:[ \t]+[^\r\n]*\r?\n?)+)/m
        .exec(header ?? "")?.[1]
        ?.trim()
        .replace(/\s+/g, " ")
    : descriptionLine;
  if (
    !name ||
    name.length > 64 ||
    !namePattern.test(name) ||
    !description ||
    description.length > 1024
  )
    throw new Error("SKILL.md must have an Agent Skills name and description.");
  const library = skillLibrary(data);
  const versions = join(library, "versions");
  const active = join(library, "active");
  mkdirSync(versions, { recursive: true, mode: 0o700 });
  mkdirSync(active, { recursive: true, mode: 0o700 });
  const tmp = join(versions, `.incoming-${randomUUID()}`);
  mkdirSync(join(tmp, "package"), { recursive: true, mode: 0o700 });
  try {
    const manifest: Manifest = {
      name,
      description,
      files: fingerprint(source, join(tmp, "package")),
    };
    const revision = hash(JSON.stringify(manifest));
    atomicJson(join(tmp, "manifest.json"), manifest);
    const target = join(versions, revision);
    try {
      renameSync(tmp, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      verifySharedSkill(data, revision);
    }
    atomicJson(join(active, `${name}.json`), revision);
    return { id: `shared:${name}`, revision, directory: join(target, "package") };
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}

export function sharedManifest(data: string, revision: string) {
  if (!/^[a-f0-9]{64}$/.test(revision)) throw new Error("Invalid shared skill revision.");
  const directory = join(skillLibrary(data), "versions", revision);
  const raw = JSON.parse(readFileSync(plainFile(directory, "manifest.json"), "utf8")) as Manifest;
  if (hash(JSON.stringify(raw)) !== revision) throw new Error("Shared skill manifest changed.");
  return { manifest: raw, root: join(directory, "package") };
}

export function verifySharedSkill(data: string, revision: string) {
  const { manifest, root } = sharedManifest(data, revision);
  if (
    !lstatSync(root).isDirectory() ||
    JSON.stringify(fingerprint(root)) !== JSON.stringify(manifest.files)
  )
    throw new Error(`Shared skill ${manifest.name} no longer matches its approved revision.`);
  return { manifest, root };
}

export function activeSharedSkills(data: string): Skill[] {
  const active = join(skillLibrary(data), "active");
  let entries: string[];
  try {
    entries = readdirSync(active).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((name) => name.endsWith(".json") && namePattern.test(name.slice(0, -5)))
    .map((file) => {
      const revision = JSON.parse(readFileSync(plainFile(active, file), "utf8")) as string;
      const { manifest, root } = sharedManifest(data, revision);
      if (file !== `${manifest.name}.json`) throw new Error(`Mismatched skill activation: ${file}`);
      return {
        id: `shared:${manifest.name}`,
        description: manifest.description,
        revision,
        root,
        source: "Tot shared library",
      };
    });
}

export function skillCatalog(store: Store, requestId: string) {
  const key = `request-shared-skills:${requestId}`;
  let imports = store.get<Skill[]>(key);
  if (!imports) {
    imports = activeSharedSkills(store.directory);
    store.set(key, imports);
  }
  const workflow = requestWorkflow(store, requestId);
  const hapstack =
    workflow.enabled && workflow.bundle.root && localBundleMatchesPin(workflow.bundle)
      ? hapstackContents({ ...workflow.bundle, root: workflow.bundle.root }).skills.map((skill) => ({
          id: `hapstack:${skill.name}`,
          description: skill.description,
          revision: workflow.bundle.commit,
          root: join(workflow.bundle.root!, "skills", skill.name),
          source: workflow.bundle.repository ?? "Hapstack",
        }))
      : [];
  return [builtIn, ...hapstack, ...imports];
}

// Surface explicitly named CLIs only. Skill metadata never runs a command.
function skillSummary({ root: _root, ...skill }: Skill) {
  const command = /`([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})`\s+(?:CLI|executable)\b/i.exec(skill.description)?.[1];
  return command ? { ...skill, documentedCommand: command } : skill;
}

export const sharedSkillTool: McpTool = {
  name: "tot_skills",
  description:
    "Search Tot's bundled, shared, project, .agents and active provider skills by task or name, invoke a skill (read its SKILL.md), read supporting files, or check shared skill integrity. Invoke by qualified id or an unambiguous name; use search with offset to see every result. Verify availability with the command documented by the skill, which may differ from its name. Use userInvocationOnly skills only on explicit request. Load SKILL.md before starting and read only the linked files you need. Reload on each recurring job. An installed skill cannot grant additional tool, shell, or shipping permissions.",
  inputSchema: {
    type: "object",
    properties: {
      action: { enum: ["search", "invoke", "read", "check"] },
      query: { type: "string" },
      offset: { type: "integer", minimum: 0 },
      id: { type: "string" },
      file: { type: "string" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export function callSharedSkill(store: Store, requestId: string, args: Record<string, unknown>, local: Skill[] = []) {
  if ((args.action === "read" || args.action === "invoke") && typeof args.id === "string" && Object.hasOwn(harnessGuides, args.id)) {
    if (args.file !== undefined && args.file !== "SKILL.md") throw new Error("Unknown Tot guide file.");
    return { content: [{ type: "text", text: harnessGuides[args.id as keyof typeof harnessGuides] }] };
  }
  const pinned = skillCatalog(store, requestId);
  const skills = [...pinned, ...local];
  if (args.action === "check") {
    const findings = skills
      .filter((skill) => skill.id.startsWith("shared:"))
      .flatMap((skill) => {
        try {
          verifySharedSkill(store.directory, skill.revision);
          return [];
        } catch (error) {
          return [{ id: skill.id, revision: skill.revision, reason: (error as Error).message }];
        }
      });
    const result = {
      checked: skills.filter((skill) => skill.id.startsWith("shared:")).length,
      findings,
    };
    return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
  }
  if (args.action === "search") {
    const terms =
      typeof args.query === "string"
        ? args.query.toLowerCase().trim().split(/\s+/).filter(Boolean)
        : [];
    const exact = totSkillSelector(args.query);
    const matches = skills.filter((skill) =>
      skill.id === exact || terms.every((term) => `${skill.id} ${skill.description}`.toLowerCase().includes(term)),
    );
    const offset = typeof args.offset === "number" && Number.isSafeInteger(args.offset) && args.offset >= 0
      ? args.offset : 0;
    const next = offset + 30;
    const result = {
      skills: matches.slice(offset, next).map(skillSummary),
      total: matches.length,
      ...(next < matches.length ? { nextOffset: next } : {}),
    };
    return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
  }
  const invoking = args.action === "invoke";
  if (!invoking && args.action !== "read") throw new Error("Choose search, invoke, read, or check.");
  if (invoking && args.file !== undefined) throw new Error("Invoke loads SKILL.md; use read for supporting files.");
  const selector = totSkillSelector(args.id);
  // A local installation must never shadow a managed Tot skill or its pin.
  const matches = (item: Skill) => item.id === selector ||
    (typeof selector === "string" && (item.id.slice(item.id.indexOf(":") + 1) === selector ||
      (!selector.includes(":") && item.id.endsWith(":" + selector))));
  const managed = pinned.filter(matches);
  const candidates = managed.length ? managed : local.filter(matches);
  if (candidates.length > 1) throw new Error(`Choose a qualified skill id: ${candidates.map(({ id }) => id).join(", ")}.`);
  const [skill] = candidates;
  if (!skill) throw new Error("That skill is not available in this workspace or active provider. Search by name and check the provider’s native skills. Hapstack uses its own request pin.");
  const file = args.file ?? "SKILL.md";
  if (typeof file !== "string") throw new Error("Choose a relative skill file.");
  const hapstack = skill.id.startsWith("hapstack:");
  const base = hapstack ? dirname(skill.root) : skill.root;
  const resolved =
    hapstack && !file.startsWith("/") ? relative(base, resolve(skill.root, file)) : file;
  const path = plainFile(base, resolved.replace(/^\.\//, ""));
  if (lstatSync(path).size > 256 * 1024) throw new Error("This file is too large to load as text.");
  const bytes = readFileSync(path);
  if (local.includes(skill)) {
    const key = `request-local-skill:${hash(JSON.stringify([requestId, skill.id, skill.root]))}`;
    const revision = store.get<string>(key);
    if ((revision && revision !== skill.revision) || (path === join(skill.root, "SKILL.md") && hash(bytes) !== skill.revision))
      throw new Error("This skill changed during the request. Start a new request to load the updated instructions.");
    if (!revision) store.set(key, skill.revision);
  }
  if (skill.id.startsWith("shared:")) {
    const { manifest } = sharedManifest(store.directory, skill.revision);
    if (hash(bytes) !== manifest.files.find((item) => item.path === file)?.digest)
      throw new Error("The skill file differs from its approved revision.");
  }
  const info = {
    ...skill,
    ...(invoking ? { invoked: true, local: true } : {}),
    file,
    path,
    ...(skill.id.startsWith("shared:") && file.startsWith("scripts/")
      ? {
          runner: [
            "env",
            `TOT_DATA_DIR=${store.directory}`,
            "node",
            fileURLToPath(new URL("./shared-skills-cli.ts", import.meta.url)),
            "run",
            skill.revision,
            file,
            "--",
          ],
        }
      : {}),
  };
  return {
    structuredContent: info,
    content: [
      { type: "text", text: JSON.stringify(info) },
      { type: "text", text: bytes.toString("utf8") },
    ],
  };
}
