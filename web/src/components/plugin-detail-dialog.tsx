import { useEffect, useState } from "react";
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon, PlusIcon } from "@/components/icons";
import { AppIcon } from "@/components/app-icon";
import { getJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { machineEpoch } from "@/lib/machines";
import type { ExtensionAction } from "../../../src/shared/provider-plugins.ts";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

type Detail = {
  id: string;
  name: string;
  description: string | null;
  longDescription: string | null;
  developer: string | null;
  category: string | null;
  capabilities: string[];
  prompts: string[];
  icon: string | null;
  brandColor: string | null;
  website: string | null;
  privacy: string | null;
  terms: string | null;
  version: string | null;
  installed: boolean;
  apps: { name: string; description: string | null }[];
  skills: { name: string; description: string | null }[];
  mcpServers: string[];
};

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
// One request per plugin, shared by hover prefetch and the open dialog.
const details = new Map<string, Promise<Detail>>();
const detailFor = (instanceId: string, pluginId: string) => {
  const key = `${machineEpoch()}\u0000${instanceId}\u0000${pluginId}`;
  let pending = details.get(key);
  if (!pending) {
    pending = getJson<Detail>(
      `/api/provider-plugins/detail?instanceId=${encodeURIComponent(instanceId)}&id=${encodeURIComponent(pluginId)}`,
    );
    pending.catch(() => details.delete(key));
    details.set(key, pending);
  }
  return pending;
};
export const prefetchPluginDetail = (instanceId: string, pluginId: string) => {
  void detailFor(instanceId, pluginId).catch(() => {});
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
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setDetail(null);
    setError("");
    if (!pluginId) return;
    let active = true;
    void detailFor(instanceId, pluginId)
      .then((value) => active && setDetail(value))
      .catch((cause) => active && setError(cause instanceof Error ? cause.message : "Details are unavailable."));
    return () => {
      active = false;
    };
  }, [instanceId, pluginId]);

  const name = detail?.name ?? initial?.name ?? "";
  const icon = detail?.icon ?? initial?.icon ?? null;
  const developer = detail?.developer ?? initial?.developer ?? null;
  const summary = detail?.description ?? initial?.description ?? null;
  const installed = initial?.installed ?? detail?.installed ?? false;
  const tint = detail?.brandColor ?? "var(--primary)";
  const info: [string, string | null][] = detail
    ? [
        ["Capabilities", detail.capabilities.join(", ") || null],
        ["Developer", detail.developer],
        ["Category", detail.category],
        ["Version", detail.version?.replace(/[-+][0-9a-f]{7,}$/i, "") ?? null],
      ]
    : [];
  const links: [string, string | null][] = detail
    ? [
        ["Website", detail.website],
        ["Privacy policy", detail.privacy],
        ["Terms of service", detail.terms],
      ]
    : [];
  const brings = detail ? [...detail.apps.map((app) => ({ ...app, kind: "App" })), ...detail.skills.map((skill) => ({ ...skill, kind: "Skill" }))] : [];

  return (
    <Dialog open={Boolean(pluginId)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(44rem,calc(100dvh-2rem))] gap-0 overflow-y-auto p-0 sm:max-w-2xl">
        <div className="flex items-start gap-4 p-6 pb-5">
          <AppIcon icon={initial?.brandIcon ?? null} source={icon} name={name} className="size-14 rounded-2xl" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-xl font-semibold">{name}</DialogTitle>
            <DialogDescription className="mt-1 text-sm">
              {[developer && `By ${developer}`, summary].filter(Boolean).join(" · ")}
            </DialogDescription>
          </div>
          <div className="mr-8 shrink-0">
            {pending ? (
              <span role="status" className="flex h-8 items-center gap-1.5 text-sm text-muted-foreground">
                <Spinner className="size-4" /> {pending === "install" ? "Adding…" : "Updating…"}
              </span>
            ) : installed ? (
              <span className="flex h-8 items-center gap-1.5 text-sm text-muted-foreground">
                <CheckIcon className="size-4 text-emerald-500" /> Installed
              </span>
            ) : (
              <Button size="sm" disabled={!canInstall} onClick={onInstall}>
                <PlusIcon data-icon="inline-start" /> Add
              </Button>
            )}
          </div>
        </div>

        {message && (
          <p role={message.error ? "alert" : "status"} className={`px-6 pb-4 text-sm ${message.error ? "text-destructive" : "text-muted-foreground"}`}>
            {message.text}
          </p>
        )}

        {/* The rest fills in place; the header above is already complete. */}
        {!detail && !error && (
          <div className="flex flex-col gap-3 px-6 pb-6" aria-hidden>
            <div className="h-40 animate-pulse rounded-2xl bg-muted/50 motion-reduce:animate-none" />
            <div className="h-3 w-4/5 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
            <div className="h-3 w-3/5 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
          </div>
        )}
        {error && <p className="px-6 pb-6 text-sm text-destructive">{error}</p>}

        {detail && (
          <div className="flex flex-col gap-6 px-6 pb-6">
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
                      <span className="font-medium" style={{ color: detail.brandColor ?? undefined }}>
                        {detail.name}
                      </span>{" "}
                      {prompt}
                    </span>
                    <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-enabled:group-hover:translate-x-0.5" />
                  </button>
                ))}
              </div>
            )}

            {detail.longDescription && (
              <p className="text-sm leading-relaxed whitespace-pre-line text-foreground/90">{detail.longDescription}</p>
            )}

            {brings.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="border-b border-border pb-2 text-sm font-medium">
                  Includes <span className="text-muted-foreground tabular-nums">{brings.length}</span>
                </h3>
                <ul className="flex flex-col gap-3">
                  {brings.map((item) => (
                    <li key={`${item.kind}-${item.name}`} className="flex items-start gap-3">
                      <AppIcon icon={null} source={detail.icon} name={item.name} className="size-9 [&_img]:size-6" />
                      <div className="min-w-0">
                        <p className="text-sm font-medium">
                          {item.name} <span className="text-xs font-normal text-muted-foreground">{item.kind}</span>
                        </p>
                        {item.description && <p className="line-clamp-2 text-xs text-muted-foreground">{item.description}</p>}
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
                        <a href={value!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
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
