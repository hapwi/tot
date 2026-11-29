import {
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  PackageCheckIcon,
  ShieldCheckIcon,
} from "@/components/icons";
import { useId, useState, type ReactNode } from "react";

import { safeHref, type ReleaseEvent } from "@/lib/api";
import { useClientVersion } from "@/hooks/use-client-version";
import { cn } from "@/lib/utils";
import { keyedItems } from "@/lib/list-keys";

const shippedTime = (value: string) =>
  new Date(value).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const repositoryLabel = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
const versionLabel = (version: string) => (/^v\d/i.test(version) ? version : `v${version}`);

function ReleaseLink({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: ReactNode;
}) {
  const safe = safeHref(href);
  if (!safe) return <span className="min-w-0 truncate">{children}</span>;
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className="inline-flex min-h-7 min-w-0 items-center gap-1 rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11"
    >
      <span className="min-w-0 truncate">{children}</span>
      <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
    </a>
  );
}

function ReleaseList({ title, items, icon }: { title: string; items: string[]; icon?: boolean }) {
  if (!items.length) return null;
  return (
    <section className="min-w-0">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      <ul className="mt-1.5 flex flex-col gap-1 text-ui leading-5">
        {keyedItems(items, String).map(({ key, item }) => (
          <li key={key} className="flex min-w-0 gap-2">
            {icon ? (
              <CheckIcon aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <span
                aria-hidden
                className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60"
              />
            )}
            <span className="min-w-0 break-words">{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function RunningTotVersion() {
  const client = useClientVersion();
  if (!client.version) return null;
  return <span className="text-xs text-muted-foreground">{client.label === "App" ? "This desktop runs" : "This web app runs"} {versionLabel(client.version)}</span>;
}

export function ReleaseCard({ release }: { release: ReleaseEvent }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const version = versionLabel(release.version);
  const repository = repositoryLabel(release.repositoryUrl);
  const verified = release.verification === "github_default_branch_and_package_version";
  const verifiedDetail = `${release.commit.slice(0, 7)} is on the default branch of ${repository} and its package version is ${release.version}${release.verifiedAt ? `, checked ${shippedTime(release.verifiedAt)}` : ""}.`;
  const hasDetails = release.changes.length > 0 || release.checks.length > 0;
  return (
    <article
      aria-label={`${release.projectTitle} ${version} shipped${verified ? " and verified" : ""}`}
      className="tot-card p-4"
    >
      <header className="flex min-w-0 items-start gap-3">
        <span aria-hidden className="tot-card-tile mt-px size-8 text-(--tot-settled)">
          <PackageCheckIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 truncate text-sm font-medium">{release.projectTitle}</h3>
            <span className="rounded-md bg-muted px-1.5 font-mono text-xs leading-5 tabular-nums">
              {version}
            </span>
            <span
              className="tot-status-chip gap-1 text-(--tot-settled) before:hidden"
              title={verified ? verifiedDetail : undefined}
            >
              {verified ? (
                <ShieldCheckIcon aria-hidden className="size-3.5" />
              ) : (
                <CheckIcon aria-hidden className="size-3.5" />
              )}
              {verified ? "Verified shipment" : "Shipped"}
            </span>
            <time
              dateTime={release.shippedAt}
              className="text-xs text-muted-foreground tabular-nums"
            >
              {shippedTime(release.shippedAt)}
            </time>
          </div>
          {/^https:\/\/github\.com\/hapwi\/tot\/?$/i.test(release.repositoryUrl) && <RunningTotVersion />}
          {release.summary && (
            <p className="mt-1 text-sm leading-relaxed text-foreground/90">{release.summary}</p>
          )}
          {verified && <p className="sr-only">Verified: {verifiedDetail}</p>}
        </div>
      </header>
      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 pl-11 text-xs">
        {hasDetails && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((value) => !value)}
            className="-ml-1 inline-flex min-h-7 items-center gap-1 rounded-md px-1 font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [@media(hover:none)]:min-h-11"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-90")}
            />
            {[
              release.changes.length && count(release.changes.length, "change", "changes"),
              release.checks.length && count(release.checks.length, "check", "checks"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </button>
        )}
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 sm:ml-auto">
          <ReleaseLink href={release.repositoryUrl} label={`Open repository ${repository}`}>
            {repository}
          </ReleaseLink>
          <ReleaseLink href={release.commitUrl} label={`Open commit ${release.commit}`}>
            <span className="font-mono">{release.commit.slice(0, 7)}</span>
          </ReleaseLink>
        </span>
      </div>
      {hasDetails && (
        <div
          id={detailsId}
          hidden={!open}
          className="mt-2 grid gap-x-6 gap-y-3 border-t pt-3 pl-11 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
        >
          <ReleaseList title="Changes" items={release.changes} />
          <ReleaseList title="Checks" items={release.checks} icon />
        </div>
      )}
    </article>
  );
}
