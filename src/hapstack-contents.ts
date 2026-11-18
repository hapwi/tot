import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export type HapstackItem = { name: string; title: string; description: string };
export type HapstackContents = {
  skills: HapstackItem[];
  playbooks: HapstackItem[];
  principles: HapstackItem[];
};

const kebab = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");

/** The first sentence, so the settings list stays one readable line per item. */
function summary(text: string) {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](?:\s|$)/);
  return end > 0 ? flat.slice(0, end + 1) : flat;
}

function frontmatter(source: string) {
  const match = /^---\n([\s\S]*?)\n---/.exec(source);
  const fields: Record<string, string> = {};
  let key: string | undefined;
  for (const line of match?.[1].split("\n") ?? []) {
    const field = /^([a-zA-Z_-]+):\s*(.*)$/.exec(line);
    if (field) {
      key = field[1];
      fields[key] = field[2].replace(/^[>|]-?$/, "");
    } else if (key && /^\s+\S/.test(line)) fields[key] = `${fields[key]} ${line.trim()}`;
  }
  for (const [name, value] of Object.entries(fields))
    fields[name] = value.trim().replace(/^(["'])([\s\S]*)\1$/, "$2");
  return fields;
}

const titleCase = (name: string) =>
  name.replace(/-/g, " ").replace(/^./, (letter) => letter.toUpperCase());

const markdownFiles = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith(".md"))
        .sort()
    : [];

/** Reads what a Hapstack bundle on disk actually contains: its skills, hap-mode playbooks and principles. */
export function readHapstackContents(root: string): HapstackContents {
  const skillsDir = join(root, "skills");
  const skills = (existsSync(skillsDir) ? readdirSync(skillsDir).sort() : []).flatMap((dir) => {
    const path = join(skillsDir, dir, "SKILL.md");
    if (!existsSync(path)) return [];
    const fields = frontmatter(readFileSync(path, "utf8"));
    const name = fields.name || dir;
    return [{ name, title: name, description: summary(fields.description ?? "") }];
  });

  const hapMode = join(skillsDir, "hap-mode");
  const routing = existsSync(join(hapMode, "SKILL.md"))
    ? readFileSync(join(hapMode, "SKILL.md"), "utf8")
    : "";
  const routed = new Map<string, string>();
  for (const [, title, rest] of routing.matchAll(/^- \*\*(.+?)\.\*\* (.+)$/gm)) {
    const file = /File: `playbooks\/([\w-]+)\.md`/.exec(rest)?.[1] ?? kebab(title);
    routed.set(file, summary(rest.replace(/File: `[^`]+`\.?/, "")));
  }
  const playbooksDir = join(hapMode, "playbooks");
  const playbooks = markdownFiles(playbooksDir).map((file) => {
    const name = basename(file, ".md");
    const heading = /^#{1,3} (.+)$/m.exec(readFileSync(join(playbooksDir, file), "utf8"))?.[1];
    return { name, title: heading?.trim() || titleCase(name), description: routed.get(name) ?? "" };
  });

  const principlesDir = join(hapMode, "references", "principles");
  const principles = markdownFiles(principlesDir).map((file) => {
    const source = readFileSync(join(principlesDir, file), "utf8");
    const name = basename(file, ".md");
    const heading = /^# (.+)$/m.exec(source)?.[1];
    const when = /^\*\*When:\*\*\s*(.+)$/m.exec(source)?.[1];
    return { name, title: heading?.trim() || titleCase(name), description: summary(when ?? "") };
  });

  return { skills, playbooks, principles };
}

const cache = new Map<string, HapstackContents>();

/** Bundles are immutable per commit, so each is read once. Unreadable bundles show as empty. */
export function hapstackContents(bundle: { root: string; commit: string }): HapstackContents {
  const key = `${bundle.root}\0${bundle.commit}`;
  let contents = cache.get(key);
  if (!contents) {
    try {
      contents = readHapstackContents(bundle.root);
    } catch {
      contents = { skills: [], playbooks: [], principles: [] };
    }
    cache.set(key, contents);
  }
  return contents;
}
