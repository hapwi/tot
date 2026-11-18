import { useState } from "react";

import {
  BrainIcon,
  ListChecksIcon,
  PackageCheckIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
} from "@/components/icons";
import {
  post,
  relativeTime,
  type HapstackInfo,
  type HapstackItem,
  type Preferences,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/components/preferences";
import { SettingsSection } from "@/components/settings-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

type ContentKind = "skills" | "playbooks" | "principles";

const kinds: { kind: ContentKind; label: string; icon: typeof SparklesIcon }[] = [
  { kind: "skills", label: "Skills", icon: SparklesIcon },
  { kind: "playbooks", label: "Playbooks", icon: ListChecksIcon },
  { kind: "principles", label: "Principles", icon: BrainIcon },
];

export function hapstackStatusText(update: HapstackInfo["update"]) {
  if (!update) return null;
  const checked = update.lastChecked ? ` · checked ${relativeTime(update.lastChecked)}` : "";
  if (update.status === "checking") return "Checking for updates…";
  if (update.status === "up_to_date") return `Up to date${checked}`;
  if (update.status === "check_failed") return `Couldn’t check for updates${checked}`;
  if (update.status === "incompatible")
    return `${update.availableVersion ?? "A newer version"} needs a newer Tot${checked}`;
  return "Not checked yet";
}

/** New requests use the active bundle; running work keeps the one it started with. */
export function HapstackSettings({
  hapstack,
  save,
  onError,
}: {
  hapstack?: HapstackInfo;
  save: (next: Partial<Preferences>) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { prefs } = usePreferences();
  const [requesting, setRequesting] = useState(false);
  const update = hapstack?.update;
  const checking = requesting || update?.status === "checking";
  const failed = update?.status === "check_failed";
  const status =
    hapstackStatusText(update) ??
    (hapstack?.source === "app-managed" ? "Updated by Tot" : "Bundled");
  async function check() {
    setRequesting(true);
    try {
      await post("/api/hapstack/check", {});
    } catch (error) {
      onError(error instanceof Error ? error.message : "The update check could not start.");
    } finally {
      setRequesting(false);
    }
  }
  const usage = hapstack?.usage;
  return (
    <>
      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="flex items-start gap-3 p-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground [&_svg]:size-[18px]">
            <PackageCheckIcon />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <label htmlFor="hapstack" className="text-sm font-medium text-foreground">
                Hapstack
              </label>
              {hapstack?.version && (
                <span className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-1.5 py-0.5 text-[11px] leading-none text-muted-foreground tabular-nums">
                  <span className="font-medium text-foreground">v{hapstack.version}</span>
                  {hapstack.commit && (
                    <code className="font-mono" title={hapstack.commit}>
                      {hapstack.commit.slice(0, 7)}
                    </code>
                  )}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
              Pinned engineering workflows for project workers. Ordinary chat doesn’t run a
              workflow.
            </p>
          </div>
          <Switch
            id="hapstack"
            checked={prefs.hapstack}
            onCheckedChange={(value) => void save({ hapstack: value })}
          />
        </div>
        {hapstack?.version && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/60 bg-muted/20 px-4 py-2.5">
            <div className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
              <span
                role="status"
                className={cn("flex items-center gap-1.5", failed && "text-destructive")}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    failed
                      ? "bg-destructive"
                      : update?.status === "up_to_date"
                        ? "bg-emerald-500"
                        : "bg-muted-foreground/50",
                  )}
                />
                {status}
              </span>
              {failed && update?.error && <span>{update.error}</span>}
              <span>
                {hapstack.source === "app-managed" ? "Updated by Tot" : "Bundled with Tot"}
                {update?.automatic &&
                  ` · checks every ${Math.round(update.checkIntervalMs / 3600000) || 1} hours`}
              </span>
            </div>
            {update && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                disabled={checking}
                onClick={() => void check()}
              >
                {checking ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <RefreshCwIcon data-icon="inline-start" />
                )}
                {failed ? "Retry" : "Check now"}
              </Button>
            )}
          </div>
        )}
        {usage && (
          <p className="border-t border-border/60 px-4 py-2.5 text-xs text-muted-foreground">
            {usage.workerCount > 0
              ? `Supplied to ${usage.workerCount} project ${usage.workerCount === 1 ? "worker" : "workers"}${usage.lastVersion ? ` · v${usage.lastVersion} last supplied` : ""}${usage.lastSuppliedAt ? ` ${relativeTime(usage.lastSuppliedAt)}` : ""}`
              : "No project worker has received Hapstack guidance yet."}
          </p>
        )}
      </section>
      {hapstack?.contents && (
        <HapstackContents contents={hapstack.contents} enabled={prefs.hapstack} />
      )}
    </>
  );
}

function HapstackContents({
  contents,
  enabled,
}: {
  contents: NonNullable<HapstackInfo["contents"]>;
  enabled: boolean;
}) {
  const [kind, setKind] = useState<ContentKind>("skills");
  const [query, setQuery] = useState("");
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (item: HapstackItem) =>
    terms.every((term) =>
      `${item.title} ${item.name} ${item.description}`.toLowerCase().includes(term),
    );
  const items = contents[kind].filter(matches);
  return (
    <SettingsSection
      title="In this bundle"
      description={
        enabled
          ? "Read from the installed, pinned bundle. Workers use exactly these files."
          : "Hapstack is off, so workers don’t receive these."
      }
      bare
    >
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 p-2">
          <div
            role="tablist"
            aria-label="Bundle contents"
            className="grid w-full grid-cols-3 gap-0.5 rounded-lg bg-muted/60 p-0.5 sm:flex sm:w-auto"
          >
            {kinds.map(({ kind: value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={kind === value}
                onClick={() => setKind(value)}
                className={cn(
                  "inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-3.5",
                  kind === value && "bg-background text-foreground shadow-xs",
                )}
              >
                <Icon className="max-sm:hidden" />
                {label}
                <span className="tabular-nums text-muted-foreground">{contents[value].length}</span>
              </button>
            ))}
          </div>
          <div className="relative ml-auto min-w-36 flex-1 sm:max-w-52">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter"
              aria-label="Filter bundle contents"
              className="h-7 pl-8 text-xs"
            />
          </div>
        </div>
        <ul
          role="tabpanel"
          className={cn("max-h-[22rem] overflow-y-auto", !enabled && "opacity-60")}
        >
          {items.map((item) => (
            <li
              key={item.name}
              className="flex flex-col gap-0.5 border-b border-border/40 px-4 py-2 last:border-b-0"
              title={item.description || undefined}
            >
              <span className="text-[13px] font-medium text-foreground">{item.title}</span>
              {item.description && (
                <span className="truncate text-xs text-muted-foreground">{item.description}</span>
              )}
            </li>
          ))}
          {items.length === 0 && (
            <li className="px-4 py-6 text-center text-xs text-muted-foreground">
              {contents[kind].length ? "Nothing matches that filter." : "This bundle has none."}
            </li>
          )}
        </ul>
      </div>
    </SettingsSection>
  );
}
