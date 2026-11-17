import { useEffect, useState } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
} from "@/components/icons";
import { AppIcon } from "@/components/app-icon";
import { loadPluginDetail } from "@/lib/plugin-details";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type {
  ExtensionAction,
  PluginDetail as Detail,
  PluginSessionRefresh,
} from "../../../src/shared/provider-plugins.ts";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** What the list already knows, so the page opens at once with its logo, name and summary. */
export type PluginPreview = {
  name: string;
  description: string | null;
  developer: string | null;
  category: string | null;
  icon: string | null;
  brandIcon: string | null;
  version: string | null;
  installed: boolean;
};

/**
 * One plugin's page, the way ChatGPT and Codex present it: who makes it, what to ask it, what it
 * brings, and its links. Add runs the same direct provider action as the list.
 */
export function PluginDetailDialog({
  instanceId,
  pluginId,
  initial,
  canInstall,
  pending,
  message,
  onOpenChange,
  onInstall,
  onTryPrompt,
  refreshPending,
  refreshResult,
  onRefreshSession,
}: {
  instanceId: string;
  pluginId: string | null;
  initial: PluginPreview | null;
  canInstall: boolean;
  pending: ExtensionAction | null;
  message: { text: string; error: boolean } | null;
  onOpenChange: (open: boolean) => void;
  onInstall: () => void;
  onTryPrompt?: (prompt: string) => void;
  refreshPending?: boolean;
  refreshResult?: PluginSessionRefresh;
  onRefreshSession?: () => void;
}) {
  return (
    <PluginDetailDialogContent
      {...usePluginDetailDialogController({
        instanceId,
        pluginId,
        initial,
        canInstall,
        pending,
        message,
        onOpenChange,
        onInstall,
        onTryPrompt,
        refreshPending,
        refreshResult,
        onRefreshSession,
      })}
    />
  );
}

function usePluginDetailDialogController({
  instanceId,
  pluginId,
  initial,
  canInstall,
  pending,
  message,
  onOpenChange,
  onInstall,
  onTryPrompt,
  refreshPending,
  refreshResult,
  onRefreshSession,
}: {
  instanceId: string;
  pluginId: string | null;
  initial: PluginPreview | null;
  canInstall: boolean;
  pending: ExtensionAction | null;
  message: { text: string; error: boolean } | null;
  onOpenChange: (open: boolean) => void;
  onInstall: () => void;
  onTryPrompt?: (prompt: string) => void;
  refreshPending?: boolean;
  refreshResult?: PluginSessionRefresh;
  onRefreshSession?: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setDetail(null);
    setError("");
    if (!pluginId) return;
    let active = true;
    void loadPluginDetail(instanceId, pluginId, revision > 0)
      .then((value) => active && setDetail(value))
      .catch(
        (cause) =>
          active && setError(cause instanceof Error ? cause.message : "Details are unavailable."),
      );
    return () => {
      active = false;
    };
  }, [instanceId, pluginId, initial?.installed, revision]);

  const name = derivePluginDetailDialogControllerName(detail, initial);
  const icon = detail?.icon ?? initial?.icon ?? null;
  const developer = detail?.developer ?? initial?.developer ?? null;
  const summary = detail?.description ?? initial?.description ?? null;
  const installed = initial?.installed ?? detail?.installed ?? false;
  const tint = detail?.brandColor ?? "var(--primary)";
  const info: [string, string | null][] = derivePluginDetailDialogControllerInfo(detail);
  const links: [string, string | null][] = detail
    ? [
        ["Website", detail.website],
        ["Privacy policy", detail.privacy],
        ["Terms of service", detail.terms],
      ]
    : [];
  const brings = detail
    ? [
        ...detail.apps.map((app) => ({ ...app, kind: "App" })),
        ...detail.skills.map((skill) => ({ ...skill, kind: "Skill" })),
      ]
    : [];

  return {
    brings,
    canInstall,
    detail,
    developer,
    error,
    icon,
    info,
    initial,
    installed,
    links,
    message,
    name,
    onInstall,
    onOpenChange,
    onRefreshSession,
    onTryPrompt,
    pending,
    pluginId,
    refreshPending,
    refreshResult,
    setRevision,
    summary,
    tint,
  };
}

function PluginDetailDialogContent({
  brings,
  canInstall,
  detail,
  developer,
  error,
  icon,
  info,
  initial,
  installed,
  links,
  message,
  name,
  onInstall,
  onOpenChange,
  onRefreshSession,
  onTryPrompt,
  pending,
  pluginId,
  refreshPending,
  refreshResult,
  setRevision,
  summary,
  tint,
}: ReturnType<typeof usePluginDetailDialogController>) {
  return (
    <Dialog open={Boolean(pluginId)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(44rem,calc(100dvh-2rem))] gap-0 overflow-y-auto p-0 sm:max-w-2xl">
        <PluginDetailDialogContentDetails
          sectionState={{
            initial,
            icon,
            name,
            developer,
            summary,
            pending,
            installed,
            canInstall,
            onInstall,
          }}
        />

        {message && (
          <p
            role={message.error ? "alert" : "status"}
            className={`px-6 pb-4 text-sm ${message.error ? "text-destructive" : "text-muted-foreground"}`}
          >
            {message.text}
          </p>
        )}

        {/* The rest fills in place; the header above is already complete. */}
        {!detail && !error && (
          <div className="flex flex-col gap-3 px-6 pb-6" role="status">
            <p className="text-sm text-muted-foreground">Loading setup and plugin details…</p>
            <div className="h-40 animate-pulse rounded-xl bg-foreground/8 motion-reduce:animate-none" />
            <div className="h-3 w-4/5 animate-pulse rounded-md bg-foreground/8 motion-reduce:animate-none" />
            <div className="h-3 w-3/5 animate-pulse rounded-md bg-foreground/8 motion-reduce:animate-none" />
          </div>
        )}
        {error && (
          <div className="flex flex-col gap-3 px-6 pb-6">
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
            <Button size="sm" variant="outline" onClick={() => setRevision((value) => value + 1)}>
              Retry details
            </Button>
          </div>
        )}

        {detail && (
          <div className="flex flex-col gap-6 px-6 pb-6">
            <PluginDetailDialogContentSection
              sectionState={{
                detail,
                setRevision,
                installed,
                onRefreshSession,
                refreshPending,
                refreshResult,
                onTryPrompt,
              }}
            />
            {detail.prompts.length > 0 && (
              <div
                className="flex flex-col gap-2.5 rounded-2xl p-5 sm:px-10"
                style={{
                  background: `radial-gradient(120% 120% at 20% 0%, color-mix(in oklab, ${tint} 35%, transparent), transparent 70%), linear-gradient(135deg, color-mix(in oklab, ${tint} 18%, var(--card)), var(--card))`,
                }}
              >
                {detail.prompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={!onTryPrompt || !installed}
                    onClick={() => onTryPrompt?.(prompt)}
                    className="group flex items-center gap-3 rounded-xl border border-border/60 bg-background/80 px-3.5 py-2.5 text-left text-sm backdrop-blur-sm transition-colors enabled:hover:bg-background disabled:cursor-default"
                  >
                    <span className="min-w-0 flex-1">
                      <span
                        className="font-medium"
                        style={{ color: detail.brandColor ?? undefined }}
                      >
                        {detail.name}
                      </span>{" "}
                      {prompt}
                    </span>
                    <ArrowRightIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-enabled:group-hover:translate-x-0.5"
                    />
                  </button>
                ))}
              </div>
            )}

            {detail.longDescription && (
              <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/90">
                {detail.longDescription}
              </p>
            )}

            {brings.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="border-b border-border pb-2 text-sm font-medium">
                  Includes{" "}
                  <span className="text-muted-foreground tabular-nums">{brings.length}</span>
                </h3>
                <ul className="flex flex-col gap-3">
                  {brings.map((item) => (
                    <li key={`${item.kind}-${item.name}`} className="flex items-start gap-3">
                      <AppIcon
                        icon={null}
                        source={detail.icon}
                        name={item.name}
                        className="size-9 [&_img]:size-6"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium">
                          {item.name}{" "}
                          <span className="text-xs font-normal text-muted-foreground">
                            {item.kind}
                          </span>
                        </p>
                        {item.description && (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {item.description}
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="flex flex-col gap-2">
              <h3 className="border-b border-border pb-2 text-sm font-medium">Information</h3>
              <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-6 gap-y-2.5 text-sm">
                {info
                  .filter(([, value]) => value)
                  .map(([label, value]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                {links
                  .filter(([, value]) => value)
                  .map(([label, value]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd>
                        <a
                          href={value!}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 hover:underline"
                        >
                          Open <ExternalLinkIcon className="size-3.5" />
                        </a>
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function derivePluginDetailDialogControllerInfo(detail: Detail | null): [string, string | null][] {
  return detail
    ? [
        ["Capabilities", detail.capabilities.join(", ") || null],
        ["Developer", detail.developer],
        ["Category", detail.category],
        ["Version", detail.version?.replace(/[-+][0-9a-f]{7,}$/i, "") ?? null],
      ]
    : [];
}

function derivePluginDetailDialogControllerName(
  detail: Detail | null,
  initial: PluginPreview | null,
): string {
  return detail?.name ?? initial?.name ?? "";
}

function PluginDetailDialogContentDetails({
  sectionState,
}: {
  sectionState: {
    initial: Parameters<typeof PluginDetailDialogContent>[0]["initial"];
    icon: Parameters<typeof PluginDetailDialogContent>[0]["icon"];
    name: Parameters<typeof PluginDetailDialogContent>[0]["name"];
    developer: Parameters<typeof PluginDetailDialogContent>[0]["developer"];
    summary: Parameters<typeof PluginDetailDialogContent>[0]["summary"];
    pending: Parameters<typeof PluginDetailDialogContent>[0]["pending"];
    installed: Parameters<typeof PluginDetailDialogContent>[0]["installed"];
    canInstall: Parameters<typeof PluginDetailDialogContent>[0]["canInstall"];
    onInstall: Parameters<typeof PluginDetailDialogContent>[0]["onInstall"];
  };
}) {
  const { initial, icon, name, developer, summary, pending, installed, canInstall, onInstall } =
    sectionState;
  return (
    <div className="flex items-start gap-4 p-6 pb-5">
      <AppIcon
        icon={initial?.brandIcon ?? null}
        source={icon}
        name={name}
        className="size-14 rounded-2xl"
      />
      <div className="min-w-0 flex-1">
        <DialogTitle className="text-xl font-medium">{name}</DialogTitle>
        <DialogDescription className="mt-1 text-sm">
          {[developer && `By ${developer}`, summary].filter(Boolean).join(" · ")}
        </DialogDescription>
      </div>
      <div className="mr-8 shrink-0">
        {pending ? (
          <span
            role="status"
            className="flex h-8 items-center gap-1.5 text-sm text-muted-foreground"
          >
            <Spinner className="size-4" /> {pending === "install" ? "Adding…" : "Updating…"}
          </span>
        ) : installed ? (
          <span className="flex h-8 items-center gap-1.5 text-sm text-muted-foreground">
            <CheckIcon className="size-4 text-(--tot-settled)" /> Installed
          </span>
        ) : (
          <Button size="sm" disabled={!canInstall} onClick={onInstall}>
            <PlusIcon data-icon="inline-start" /> Add
          </Button>
        )}
      </div>
    </div>
  );
}

function PluginDetailDialogContentButton({
  sectionState,
}: {
  sectionState: {
    onRefreshSession: Parameters<
      typeof PluginDetailDialogContentSection
    >[0]["sectionState"]["onRefreshSession"];
    refreshPending: Parameters<
      typeof PluginDetailDialogContentSection
    >[0]["sectionState"]["refreshPending"];
  };
}) {
  const { onRefreshSession, refreshPending } = sectionState;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!onRefreshSession || refreshPending}
      onClick={onRefreshSession}
    >
      {refreshPending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <RefreshCwIcon data-icon="inline-start" />
      )}
      {refreshPending ? "Queueing tool refresh…" : "Refresh conversation tools"}
    </Button>
  );
}

function PluginDetailDialogContentSection({
  sectionState,
}: {
  sectionState: {
    detail: Parameters<typeof PluginDetailDialogContent>[0]["detail"];
    setRevision: Parameters<typeof PluginDetailDialogContent>[0]["setRevision"];
    installed: Parameters<typeof PluginDetailDialogContent>[0]["installed"];
    onRefreshSession: Parameters<typeof PluginDetailDialogContent>[0]["onRefreshSession"];
    refreshPending: Parameters<typeof PluginDetailDialogContent>[0]["refreshPending"];
    refreshResult: Parameters<typeof PluginDetailDialogContent>[0]["refreshResult"];
    onTryPrompt: Parameters<typeof PluginDetailDialogContent>[0]["onTryPrompt"];
  };
}) {
  const {
    detail,
    setRevision,
    installed,
    onRefreshSession,
    refreshPending,
    refreshResult,
    onTryPrompt,
  } = sectionState;
  if (!detail) return null;
  return (
    <section className="space-y-3 rounded-xl border border-border p-4" aria-label="Plugin setup">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {detail.setup.state === "required"
            ? "Setup required"
            : detail.setup.state === "unavailable"
              ? "Setup unavailable"
              : "Access not verified"}
        </h3>
        <Button size="sm" variant="outline" onClick={() => setRevision((value) => value + 1)}>
          <RefreshCwIcon data-icon="inline-start" /> Recheck setup
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{detail.setup.detail}</p>
      {detail.warning && (
        <p role="alert" className="text-sm text-destructive">
          {detail.warning}
        </p>
      )}
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        {detail.setup.instructions.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-3">
        {detail.setup.links.map((link) => (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm font-medium underline"
          >
            {link.label}
            <ExternalLinkIcon className="size-3.5" />
          </a>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{detail.setup.sessionNotice}</p>
      {installed && (
        <PluginDetailDialogContentButton sectionState={{ onRefreshSession, refreshPending }} />
      )}
      {refreshPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Requesting a refresh from the current provider session…
        </p>
      )}
      {refreshResult && (
        <p
          role={refreshResult.status === "queued" ? "status" : "alert"}
          className="text-sm text-muted-foreground"
        >
          {refreshResult.message}
        </p>
      )}
      {installed && detail.id === "icloud-calendar@openai-curated-remote" && onTryPrompt && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            onTryPrompt(
              "Use the installed iCloud Calendar plugin to list my calendars with a read-only call. Do not change any events. If its tools are unavailable or setup is incomplete, report that exact blocker. Never ask for passwords in chat.",
            )
          }
        >
          Prepare read-only access check
        </Button>
      )}
    </section>
  );
}
