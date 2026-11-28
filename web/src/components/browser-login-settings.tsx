import { useEffect, useEffectEvent, useState } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { AppIcon } from "@/components/app-icon";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SettingsRow, SettingsSection } from "@/components/settings-layout";
import { cn } from "@/lib/utils";
import { desktopBridge } from "@/lib/workbench-bridge";
import {
  browserImportHost,
  importFailureMessage,
  type BrowserImportSource,
  type BrowserLoginStatus,
} from "../../../desktop/browser-login-types.ts";

const browserMarks: Record<string, string> = {
  chrome: "chrome",
  brave: "brave",
  vivaldi: "vivaldi",
  opera: "opera",
  arc: "arc",
  firefox: "firefox",
  "firefox-snap": "firefox",
  "firefox-flatpak": "firefox",
  safari: "safari",
};

const limits = [
  "Quit the source browser first so its cookie store can be read.",
  "Cookies are copied once and can replace matching Tot cookies.",
  "Passwords and passkeys stay in their original store.",
  "Some sites require a fresh sign-in.",
  "Partitioned, container, expired and unsupported encrypted cookies are skipped.",
  "Cookie values and keys stay on this device.",
];

const choiceClass =
  "rounded-xl border text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=unchecked]:border-border/60 data-[state=unchecked]:bg-card/40 data-[state=unchecked]:hover:bg-muted/50";

export function BrowserLoginSettings({ active }: { active: boolean }) {
  const bridge = desktopBridge()?.browserLogin;
  const [status, setStatus] = useState<BrowserLoginStatus | null>(null);
  const [sources, setSources] = useState<BrowserImportSource[]>([]);
  const [selection, setSelection] = useState("");
  const [website, setWebsite] = useState("");
  const site = browserImportHost(website);
  const invalidSite = !!website.trim() && !site;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const busy = status?.import.status === "reading" || status?.import.status === "writing";

  async function refresh(current = () => true) {
    if (!bridge) return;
    setLoading(true);
    setError("");
    try {
      const [next, found] = await Promise.all([
        bridge({ type: "status" }),
        bridge({ type: "sources" }),
      ]);
      if (!current()) return;
      setStatus(next);
      setSources(found);
      setSelection((previous) =>
        found.some((s) => s.profiles.some((p) => `${s.id}/${p.id}` === previous)) ? previous : "",
      );
    } catch {
      if (current()) setError("Browser settings could not be read. Reopen Settings and try again.");
    } finally {
      // This finally resets only the still-current request.
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
      if (current()) setLoading(false);
    }
  }
  const initialRefresh = useEffectEvent((current: () => boolean) => refresh(current));
  useEffect(() => {
    let stopped = false;
    if (active) void initialRefresh(() => !stopped);
    return () => {
      stopped = true;
    };
  }, [active, bridge]);
  useEffect(() => {
    if (!active || !bridge || !busy) return;
    let stopped = false;
    const timer = setInterval(() => {
      void bridge({ type: "status" }).then(
        (next) => {
          if (!stopped) setStatus(next);
        },
        () => {
          if (!stopped)
            setError("The desktop stopped responding. Reopen Settings to see the import result.");
        },
      );
    }, 400);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, busy, bridge]);

  async function start() {
    if (!bridge || !selection) return;
    const [sourceId, profileId] = selection.split("/");
    setError("");
    try {
      if (invalidSite) return;
      const operationId = crypto.randomUUID();
      const next = await bridge(site
        ? { type: "import-site", site, sourceId, profileId, operationId }
        : { type: "import", sourceId, profileId, operationId });
      setStatus((previous) => (previous ? { ...previous, import: next } : previous));
    } catch {
      setError("The import could not start. Refresh browser profiles and try again.");
    }
  }
  async function cancel() {
    if (!bridge || !status || status.import.status === "idle") return;
    try {
      const next = await bridge({ type: "cancel", operationId: status.import.operationId });
      setStatus((previous) => (previous ? { ...previous, import: next } : previous));
    } catch {
      setError(
        "Cancellation could not reach the desktop. Reopen Settings to see the import result.",
      );
    }
  }

  const [sourceId, profileId] = selection.split("/");
  const source = sources.find((s) => s.id === sourceId);
  const progress = status?.import;
  const result = deriveBrowserLoginSettingsResult(progress);
  const frozen = busy || loading;
  return (
    <SettingsSection title="Browser sessions">
      {!bridge ? (
        <SettingsRow
          title="Open Tot Desktop"
          description="Cookie imports are available on the computer running Tot Desktop."
        />
      ) : (
        <>
          <SettingsRow
            title="Tot on this device"
            description="Every Tot browser tab on this computer shares one sign-in profile. Other computers keep their own."
          />
          <SettingsRow
            title="Saved passwords"
            description="Choose Sign in privately in the browser to save or fill a password for the current site. Saved passwords stay on this device."
          />
          <SettingsRow
            title="Use your password manager"
            description="Open the site in your regular browser and sign in with 1Password or a passkey there. Then import just that site’s session below. Tot doesn’t get your vault credentials."
          />
          {status?.passkeys && (
            <SettingsRow
              title="Passkeys & password managers"
              description={status.passkeys.message}
            />
          )}
          {status?.storage.status === "unavailable" && (
            <p role="status" className="px-4 py-3 text-sm text-destructive">
              {status.storage.message}
            </p>
          )}
          <div className="flex flex-col gap-4 px-4 py-4">
            <div className="flex flex-col gap-0.5">
              <p id="cookie-import-source" className="text-sm font-medium">
                Import cookies from
              </p>
              <p className="text-xs text-muted-foreground">
                Bring signed-in sessions from a browser on this computer.
              </p>
            </div>
            {sources.length > 0 && (
              <RadioGroupPrimitive.Root
                aria-labelledby="cookie-import-source"
                value={sourceId ?? ""}
                disabled={frozen}
                onValueChange={(next) => {
                  const chosen = sources.find((s) => s.id === next);
                  setSelection(
                    chosen?.profiles.length === 1 ? `${chosen.id}/${chosen.profiles[0]!.id}` : next,
                  );
                }}
                className="grid grid-cols-1 gap-2 min-[30rem]:grid-cols-2"
              >
                {sources.map((s) => (
                  <RadioGroupPrimitive.Item
                    key={s.id}
                    value={s.id}
                    disabled={s.profiles.length === 0}
                    className={cn(choiceClass, "flex items-center gap-3 p-2.5")}
                  >
                    <AppIcon icon={browserMarks[s.id] ?? null} name={s.name} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{s.name}</span>
                      <span
                        className={cn(
                          "text-xs text-muted-foreground",
                          s.unavailable && "text-foreground",
                        )}
                      >
                        {s.unavailable
                          ? "Action needed"
                          : `${s.profiles.length} ${s.profiles.length === 1 ? "profile" : "profiles"}`}
                      </span>
                    </span>
                  </RadioGroupPrimitive.Item>
                ))}
              </RadioGroupPrimitive.Root>
            )}
            {
              <BrowserLoginSettingsDetails3
                sectionState={{ source, profileId, frozen, setSelection }}
              />
            }
            {!loading && !sources.length && (
              <p className="text-sm text-muted-foreground">
                No supported local browser profiles were found. Sign in directly in Tot or refresh
                after opening your browser once.
              </p>
            )}
            {source?.unavailable && (
              <p role="status" className="text-sm">
                {importFailureMessage[source.unavailable]}
              </p>
            )}
            {(source?.unavailable === "needsFullDiskAccess" ||
              (progress?.status === "failed" && progress.reason === "needsFullDiskAccess")) && (
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void bridge({ type: "safari-permission" }).catch(() =>
                      setError(
                        "Open System Settings → Privacy & Security → Full Disk Access and allow Tot.",
                      ),
                    );
                  }}
                >
                  Open Full Disk Access settings
                </Button>
              </div>
            )}
            <Field data-invalid={invalidSite || undefined}>
              <FieldLabel htmlFor="browser-import-website">Website</FieldLabel>
              <Input
                id="browser-import-website"
                value={website}
                onChange={(event) => setWebsite(event.target.value)}
                placeholder="example.com"
                aria-describedby="browser-import-website-detail"
                aria-invalid={invalidSite || undefined}
                disabled={frozen}
                autoCapitalize="none"
                spellCheck={false}
              />
              <FieldDescription id="browser-import-website-detail">
                {invalidSite
                  ? "Enter a hostname or HTTPS address with no username or password."
                  : "Enter a website to import only its session, or leave blank to migrate all cookies."}
              </FieldDescription>
            </Field>
            <p className="text-sm text-muted-foreground">
              Quit the source browser first. This copies cookies once and can replace matching Tot
              cookies.
            </p>
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button size="sm" variant="ghost" className="group -ml-2">
                  What import can and can’t do
                  <ChevronDownIcon
                    data-icon="inline-end"
                    className="transition-transform group-data-[state=open]:rotate-180"
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
                  {limits.map((limit) => (
                    <li key={limit}>{limit}</li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
            <BrowserLoginSettingsDetails2
              sectionState={{ profileId, busy, loading, source, status, start, refresh, cancel, site, invalidSite }}
            />
            <BrowserLoginSettingsDetails sectionState={{ progress, result }} />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        </>
      )}
    </SettingsSection>
  );
}

function deriveBrowserLoginSettingsResult(
  progress: import("../../../desktop/browser-login-types.ts").CookieImportState | undefined,
): import("../../../desktop/browser-login-types.ts").CookieImportCounts | null {
  return progress && "result" in progress ? progress.result : null;
}

function BrowserLoginSettingsDetails({
  sectionState,
}: {
  sectionState: {
    progress: import("../../../desktop/browser-login-types.ts").CookieImportState | undefined;
    result: ReturnType<typeof deriveBrowserLoginSettingsResult>;
  };
}) {
  const { progress, result } = sectionState;
  return (
    <div role="status" aria-live="polite" className="text-sm empty:hidden">
      {progress?.status === "reading" &&
        "Waiting for confirmation or reading the source cookie store…"}
      {progress?.status === "writing" &&
        `Importing ${progress.processed} of ${progress.total} cookies…`}
      {progress?.status === "failed" && importFailureMessage[progress.reason]}
      {progress?.status === "cancelled" &&
        "Import cancelled. Cookies already copied remain in Tot. "}
      {result && (
        <p>
          {progress?.status === "complete"
            ? result.site
              ? result.imported
                ? `Imported ${result.imported} ${result.imported === 1 ? "cookie" : "cookies"} for ${result.site}. Reload the site in Tot to check whether it stayed signed in.`
                : `No importable cookies were found for ${result.site}. Check that you signed in using the selected browser profile.`
              : `Imported ${result.imported} ${result.imported === 1 ? "cookie" : "cookies"}. Reload a site in Tot to check whether it stayed signed in.`
            : `${result.imported} copied.`}
          {!result.persisted && " Copies have not been confirmed saved to disk."}
        </p>
      )}
      {result && result.skipped + result.failed > 0 && (
        <p className="text-xs text-muted-foreground">
          {result.skipped + result.failed} left out: expired, from containers or private windows, or
          in a form Tot's browser can't store.
        </p>
      )}
      {result?.warnings.map((reason) => (
        <p key={reason}>{importFailureMessage[reason]}</p>
      ))}
    </div>
  );
}

function BrowserLoginSettingsDetails2({
  sectionState,
}: {
  sectionState: {
    profileId: string;
    site: string | null;
    invalidSite: boolean;
    busy: boolean;
    loading: boolean;
    source: BrowserImportSource | undefined;
    status: BrowserLoginStatus | null;
    start: () => Promise<void>;
    refresh: (current?: () => boolean) => Promise<void>;
    cancel: () => Promise<void>;
  };
}) {
  const { profileId, busy, loading, source, status, start, refresh, cancel, site, invalidSite } = sectionState;
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        disabled={
          !profileId ||
          invalidSite ||
          busy ||
          loading ||
          Boolean(source?.unavailable) ||
          status?.storage.status !== "protected"
        }
        onClick={() => void start()}
      >
        {site ? "Import this site" : "Import all cookies"}
      </Button>
      <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => void refresh()}>
        {loading ? "Discovering…" : "Refresh profiles"}
      </Button>
      {busy && (
        <Button variant="outline" size="sm" onClick={() => void cancel()}>
          Cancel import
        </Button>
      )}
    </div>
  );
}

function BrowserLoginSettingsDetails3({
  sectionState,
}: {
  sectionState: {
    source: BrowserImportSource | undefined;
    profileId: string;
    frozen: boolean;
    setSelection: import("react").Dispatch<import("react").SetStateAction<string>>;
  };
}) {
  const { source, profileId, frozen, setSelection } = sectionState;
  return (
    source &&
    source.profiles.length > 1 && (
      <div className="flex flex-col gap-2">
        <p id="cookie-import-profile" className="text-xs text-muted-foreground">
          {source.name} profile
        </p>
        <RadioGroupPrimitive.Root
          aria-labelledby="cookie-import-profile"
          value={profileId ?? ""}
          disabled={frozen}
          onValueChange={(next) => setSelection(`${source.id}/${next}`)}
          className="flex flex-wrap gap-2"
        >
          {source.profiles.map((p) => (
            <RadioGroupPrimitive.Item
              key={p.id}
              value={p.id}
              className={cn(choiceClass, "h-8 px-3 text-sm")}
            >
              {p.name}
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroupPrimitive.Root>
      </div>
    )
  );
}
