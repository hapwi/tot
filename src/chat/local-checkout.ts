import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { projectIdentity, type ProjectNames } from "./specialist-routing.ts";

const normalized = (value: string) =>
  (value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

/** `github.com/owner/repo` from an origin URL, without credentials or transport. */
export function canonicalRepository(url: string) {
  const match =
    /^(?:[a-z][\w+.-]*:\/\/)?(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?[:/]+(.+?)(?:\.git)?\/*$/i.exec(
      url.trim(),
    );
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined;
}

function gitConfig(root: string) {
  const dotGit = join(root, ".git");
  const stat = statSync(dotGit, { throwIfNoEntry: false });
  if (!stat) return undefined;
  let directory = dotGit;
  if (!stat.isDirectory()) {
    // A linked worktree's .git file points at its own git directory; config lives in the common one.
    const linked = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
    if (!linked) return undefined;
    directory = resolve(root, linked);
    const common = join(directory, "commondir");
    if (statSync(common, { throwIfNoEntry: false }))
      directory = resolve(directory, readFileSync(common, "utf8").trim());
  }
  return readFileSync(join(directory, "config"), "utf8");
}

function originRepository(root: string) {
  let section = "";
  for (const line of (gitConfig(root) ?? "").split(/\r?\n/)) {
    const header = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line);
    if (header) section = header[1]!.replace(/\s+/g, " ");
    else if (section === 'remote "origin"') {
      const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line)?.[1];
      if (url) return canonicalRepository(url);
    }
  }
  return undefined;
}

type CatalogProject = {
  id: string;
  title?: string;
  workspaceRoot?: unknown;
  repositoryIdentity?: unknown;
};

/**
 * Exact read-only lookup of a named project. Registered projects match by exact normalized title,
 * checkout folder or repository. Local checkouts are only the direct children of the folders that
 * already hold registered projects, matched by exact folder name or exact path, and report their
 * git origin read from the checkout's own config. Nothing is indexed, registered or written.
 */
export function lookupNamedProject(
  query: string,
  catalog: readonly CatalogProject[],
  { local }: { local: boolean },
) {
  const wanted = query.trim();
  const path = isAbsolute(wanted) ? resolve(wanted) : undefined;
  const name = normalized(path ? basename(path) : wanted);
  const roots = catalog.flatMap((project) =>
    typeof project.workspaceRoot === "string" && isAbsolute(project.workspaceRoot)
      ? [{ id: project.id, root: resolve(project.workspaceRoot) }]
      : [],
  );
  const identities = catalog.map(projectIdentity);
  const names = (project: ProjectNames) =>
    [
      project.name,
      project.folder,
      project.repository,
      project.repository?.split("/").slice(-2).join("/"),
      project.repository?.split("/").at(-1),
    ].flatMap((value) => (value ? [normalized(value)] : []));
  const registered = identities
    .filter((project) =>
      path
        ? roots.some(({ id, root }) => id === project.id && root === path)
        : Boolean(name) && names(project).includes(name),
    )
    .map(({ id, name: title, folder, repository }) => ({ id, title, folder, repository }));
  if (!local || !name) return { registered, localCheckouts: [] };
  const parents = [...new Set(roots.map(({ root }) => dirname(root)))];
  const candidates = path
    ? parents.includes(dirname(path))
      ? [path]
      : []
    : parents.flatMap((parent) => {
        try {
          return readdirSync(parent, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && normalized(entry.name) === name)
            .map((entry) => join(parent, entry.name));
        } catch {
          return [];
        }
      });
  const localCheckouts = candidates.slice(0, 10).flatMap((checkout) => {
    if (!statSync(checkout, { throwIfNoEntry: false })?.isDirectory()) return [];
    let repository: string | undefined;
    try {
      repository = originRepository(checkout);
    } catch {
      repository = undefined;
    }
    return [
      {
        path: checkout,
        folder: basename(checkout),
        repository: repository ?? null,
        registeredProjectId: roots.find(({ root }) => root === checkout)?.id ?? null,
      },
    ];
  });
  return { registered, localCheckouts };
}
