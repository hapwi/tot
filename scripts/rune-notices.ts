import { execFileSync } from "node:child_process";
import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

type Crate = {
  id: string;
  name: string;
  version: string;
  manifest_path: string;
  license: string | null;
  license_file: string | null;
  repository: string | null;
  source: string | null;
  authors: string[];
};
type Resolution = {
  packages: Crate[];
  resolve: {
    root: string;
    nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[];
  };
};

const noticeName = /^(?:licen[sc]e|copying|copyright|notice|third[_-]party[_-](?:notices?|licenses?))(?:[._-]|$)/i;

async function noticeFiles(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.filter((e) => e.isFile() && noticeName.test(e.name)).map((e) => join(dir, e.name));
}

export async function writeRuneNotices(root: string, rustTarget: string, resources: string) {
  await copyFile(join(root, "apps/rune/assets/browser-filter-lists.NOTICE.txt"), join(resources, "browser-filter-lists.NOTICE.txt"));
  const manifest = join(root, "apps/rune/Cargo.toml");
  const metadata: Resolution = JSON.parse(execFileSync("cargo", [
    "metadata", "--locked", "--format-version", "1", "--filter-platform", rustTarget,
    "--manifest-path", manifest,
  ], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const included = new Set<string>();
  function visit(id: string) {
    if (included.has(id)) return;
    included.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((entry) => entry.kind === null)) visit(dep.pkg);
    }
  }
  visit(metadata.resolve.root);

  const texts = new Map<string, number>();
  const index: string[] = [];
  const gitRoots = new Map<string, string>();
  async function references(files: string[]) {
    const refs = new Set<number>();
    for (const file of [...new Set(files)].sort()) {
      const content = await readFile(file, "utf8");
      if (!texts.has(content)) texts.set(content, texts.size + 1);
      refs.add(texts.get(content)!);
    }
    return [...refs].map((id) => `[${id}]`).join(" ");
  }
  for (const pkg of metadata.packages.filter((p) => included.has(p.id) && p.id !== metadata.resolve.root)) {
    const dir = dirname(pkg.manifest_path);
    const files = await noticeFiles(dir);
    if (pkg.license_file) files.push(resolve(dir, pkg.license_file));
    if (pkg.source?.startsWith("git+")) {
      let repo = gitRoots.get(pkg.source);
      if (!repo) {
        repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).trim();
        gitRoots.set(pkg.source, repo);
      }
      files.push(...await noticeFiles(repo));
    }
    index.push([`${pkg.name} ${pkg.version}`, pkg.license, pkg.authors.join(", "), pkg.repository,
      await references(files)].filter(Boolean).join(" | "));
  }
  index.push(`GitHub icon | ${await references([join(root, "apps/rune/GitHub-icon.NOTICE.txt")])}`);
  const fonts = join(root, "apps/native/Shared/Resources/Fonts");
  index.push(`Inter | ${await references([join(fonts, "LICENSE.txt")])}`);
  index.push(`OpenMono | ${await references([join(fonts, "OpenMono-OFL.txt")])}`);
  index.push(`Geist Mono Highlight (original and dark palette variant) | Copyright 2024 The Geist Project Authors | https://geist-mono-highlight.vercel.app/ | ${await references([join(fonts, "GeistMonoHighlight-OFL.txt")])}`);
  index.push(`gpu-lexer (embedded in Geist Mono Highlight) | ${await references([join(fonts, "LICENSE-gpu-lexer.txt")])}`);
  const appendix = [...texts].map(([text, id]) => `[${id}]\n\n${text}`);
  await writeFile(join(resources, "Rune-NOTICES.txt"), [index.join("\n"), ...appendix].join("\n\n"));
}
