import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChoicePicker } from "@/components/choice-picker";
import { useState, useEffect, useContext } from "react";
import { post } from "@/lib/api";
import { LocalNavigationContext } from "@/lib/local-navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldSet, FieldLegend, FieldGroup, Field, FieldLabel } from "@/components/ui/field";
import type { previewCatalog } from "../../../../foundry/preview";
import type { previewServerStatus } from "../../../../foundry/processes";
import type { RunCommand } from "../../../../foundry/commands";
type Workspace = ReturnType<typeof previewCatalog>[number] & {
  commands: RunCommand[];
  services: NonNullable<ReturnType<typeof previewServerStatus>>[];
  server: ReturnType<typeof previewServerStatus>;
};
type Inventory = { workspaces: Workspace[] };

export function WorkspacePreview({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<Workspace[]>(),
    [owner, setOwner] = useState(""),
    [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    post<Inventory>("/api/project-work/preview", { projectId, action: "list" }, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) {
          setItems(r.workspaces);
          setError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e.message));
      });
    return () => controller.abort();
  }, [projectId, refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setRefresh((n) => n + 1);
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);
  const board = items?.find((b) => b.owner === owner) ?? items?.[0];
  return (
    <section className="h-full overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Workspace</h2>
          <Button variant="ghost" size="sm" onClick={() => setRefresh((n) => n + 1)}>
            Refresh
          </Button>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {items && items.length > 1 && (
          <Field>
            <FieldLabel htmlFor="foundry-workspace">Workspace</FieldLabel>
            <ChoicePicker
              id="foundry-workspace"
              label="Workspace"
              value={board?.owner ?? ""}
              onChange={setOwner}
              options={items.map((b) => ({ value: b.owner, label: b.title }))}
            />
          </Field>
        )}
        {board ? (
          <PreviewSelection
            key={board.owner + ":" + (board.preview?.version ?? 0)}
            board={board}
            projectId={projectId}
            onChange={setItems}
          />
        ) : items ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No shared workspace yet</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          !error && <Skeleton aria-label="Loading workspace" className="h-16 w-full" />
        )}
      </div>
    </section>
  );
}
function PreviewSelection({
  board,
  projectId,
  onChange,
}: {
  board: Workspace;
  projectId: string;
  onChange: (b: Workspace[]) => void;
}) {
  const [ids, setIds] = useState<string[]>(board.preview?.current?.ids ?? []),
    [whole, setWhole] = useState(board.preview?.current?.whole ?? false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [command, setCommand] = useState(
      board.commands.find((c) => c.name === "dev")?.id ?? board.commands[0]?.id ?? "",
    ),
    [port, setPort] = useState(String(board.commands.find((c) => c.id === command)?.port ?? ""));
  const [auto, setAuto] = useState(board.preview?.autoInclude !== false);
  const nav = useContext(LocalNavigationContext);
  const p = board.preview,
    current = p?.current,
    changed =
      auto !== (p?.autoInclude !== false) ||
      !current ||
      whole !== current.whole ||
      (!whole &&
        (ids.length !== current.ids.length || ids.some((id) => !current.ids.includes(id))));
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError("");
    try {
      const r = await post<Inventory>("/api/project-work/preview", {
        projectId,
        owner: board.owner,
        action,
        revision: board.revision,
        previewVersion: p?.version ?? 0,
        ...extra,
      });
      onChange(r.workspaces);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preview unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <FieldSet disabled={busy}>
        <FieldLegend>Changes to include</FieldLegend>
        <FieldGroup className="gap-2">
          {board.reviewed && (
            <Field orientation="horizontal">
              <FieldLabel>
                <Switch size="sm" checked={whole} onCheckedChange={setWhole} />
                Entire reviewed workspace
              </FieldLabel>
            </Field>
          )}
          {!whole &&
            board.assignments.map((a) => (
              <Field key={a.id} orientation="horizontal">
                <FieldLabel className="min-w-0">
                  <Switch
                    size="sm"
                    checked={ids.includes(a.id)}
                    onCheckedChange={(checked) =>
                      setIds((v) => (checked ? [...v, a.id] : v.filter((id) => id !== a.id)))
                    }
                  />
                  <span className="min-w-0 break-words">{a.title}</span>
                </FieldLabel>
                <span className="shrink-0 text-ui-xs text-muted-foreground">
                  {a.status === "ready" ? "Handed off" : "Integrated"}
                </span>
              </Field>
            ))}
          {!whole && !board.assignments.length && (
            <p className="text-ui text-muted-foreground">Completed handoffs will appear here.</p>
          )}
        </FieldGroup>
      </FieldSet>
      <label className="flex items-center gap-2 text-ui">
        <Switch size="sm" disabled={busy} checked={auto} onCheckedChange={setAuto} />
        Add new completed handoffs automatically
      </label>
      {Object.keys(board.waiting ?? {}).length > 0 && (
        <div className="flex flex-col gap-2 text-ui">
          {Object.entries(board.waiting).map(([id, job]) => (
            <p key={id}>
              {board.assignments.find((a) => a.id === id)?.title ?? id} ·{" "}
              {job.reason ?? "Waiting for preview"}
            </p>
          ))}
          <Button variant="outline" size="sm" onClick={() => void act("retry-handoffs")}>
            Retry handoffs
          </Button>
        </div>
      )}
      {p?.pending ? (
        <Button className="self-start" disabled={busy} onClick={() => void act("recover-preview")}>
          Resume preview update
        </Button>
      ) : (
        <Button
          className="self-start"
          disabled={busy || !changed}
          onClick={() =>
            void act(
              "update-preview",
              whole ? { whole: true, autoInclude: auto } : { ids, autoInclude: auto },
            )
          }
        >
          {current ? "Update workspace files" : "Prepare workspace files"}
        </Button>
      )}
      {current && (
        <div className="flex flex-col gap-3 border-t pt-4">
          <div className="flex flex-wrap items-center gap-2 text-ui">
            <Badge variant="secondary">
              {p?.pending
                ? "Update interrupted"
                : p?.approved
                  ? "Approved preview"
                  : "Ready for review"}
            </Badge>
            <span className="text-muted-foreground">
              {current.ids.length} {current.ids.length === 1 ? "assignment" : "assignments"}
            </span>
          </div>
          {board.server?.state === "running" && (
            <Button
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() => {
                if (nav?.browser) void nav.browser(board.server!.url);
                else window.open(board.server!.url, "_blank", "noopener");
              }}
            >
              Open dev preview
            </Button>
          )}
          <Collapsible defaultOpen={board.server?.state !== "running"}>
            <CollapsibleTrigger asChild>
              <Button variant="outline" size="sm">
                Development servers
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-3 flex flex-col gap-3">
                <div>
                  <span className="text-ui-xs text-muted-foreground">Preview folder</span>
                  <code className="block break-all text-ui-xs">{p!.path}</code>
                </div>
                {board.services.map((service) => (
                  <div key={service.name} className="flex flex-wrap items-center gap-2 text-ui">
                    <span>
                      {board.commands.find((c) => c.id === service.name)?.name ?? service.name} ·{" "}
                      {service.state}
                    </span>
                    {service.state === "running" && service.url && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (nav?.browser) void nav.browser(service.url);
                          else window.open(service.url, "_blank", "noopener");
                        }}
                      >
                        Open
                      </Button>
                    )}
                    {service.state !== "stopped" && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void act("stop-command", { command: service.name })}
                      >
                        Stop
                      </Button>
                    )}
                  </div>
                ))}
                {board.commands.length ? (
                  <>
                    <FieldGroup className="flex flex-row flex-wrap gap-2">
                      <Field className="min-w-32 flex-1">
                        <FieldLabel htmlFor="preview-command">Project command</FieldLabel>
                        <ChoicePicker
                          id="preview-command"
                          label="Project command"
                          value={command}
                          disabled={busy}
                          options={board.commands.map((c) => ({
                            value: c.id,
                            label: c.name + " · " + c.origin,
                          }))}
                          onChange={(value) => {
                            setCommand(value);
                            setPort(String(board.commands.find((c) => c.id === value)?.port ?? ""));
                          }}
                        />
                      </Field>
                      <Field className="w-28">
                        <FieldLabel htmlFor="preview-port">HTTP port</FieldLabel>
                        <Input
                          id="preview-port"
                          type="number"
                          placeholder="Optional"
                          value={port}
                          onChange={(e) => setPort(e.target.value)}
                        />
                      </Field>
                    </FieldGroup>
                    <Button
                      className="self-start"
                      variant="outline"
                      size="sm"
                      disabled={
                        busy ||
                        !!p?.pending ||
                        board.services.some((s) => s.name === command && s.state !== "stopped")
                      }
                      onClick={() =>
                        void act("run-command", { command, port: port ? Number(port) : null })
                      }
                    >
                      Run command
                    </Button>
                  </>
                ) : (
                  <p className="text-ui text-muted-foreground">
                    Import the project’s package scripts or alias file, or define a command in
                    Project settings.
                  </p>
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
          {!p?.approved && (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              disabled={busy || changed || !!p?.pending || (!current.ids.length && !current.whole)}
              onClick={() => void act("approve-preview", { snapshot: current.snapshot })}
            >
              Approve this preview
            </Button>
          )}
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
