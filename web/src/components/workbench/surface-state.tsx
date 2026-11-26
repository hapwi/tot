import type { ReactNode } from "react";
import { RefreshCwIcon, XIcon } from "@/components/icons";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";

type SurfaceStateProps =
  | { kind: "loading"; label?: string }
  | { kind: "empty"; title: string; description?: ReactNode }
  | { kind: "error"; message: string; onRetry?: () => void; onDismiss?: () => void }
  /** A plain note about what this view cannot show. Not an error. */
  | { kind: "limited"; children: ReactNode };

/** One vocabulary for the four things a surface can say instead of its content. */
export function SurfaceState(props: SurfaceStateProps) {
  switch (props.kind) {
    case "loading":
      return (
        <p
          role="status"
          className="flex items-center gap-2 px-3 py-3 text-ui text-muted-foreground"
        >
          <Spinner className="size-3.5 motion-reduce:animate-none" />
          {props.label ?? "Loading…"}
        </p>
      );
    case "empty":
      return (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{props.title}</EmptyTitle>
            {props.description && <EmptyDescription>{props.description}</EmptyDescription>}
          </EmptyHeader>
        </Empty>
      );
    case "error":
      return (
        <div data-work-area-error className="p-3">
          <Alert variant="destructive" role="alert">
            <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 flex-1">{props.message}</span>
              {props.onRetry && (
                <Button variant="outline" size="xs" onClick={props.onRetry}>
                  <RefreshCwIcon data-icon="inline-start" />
                  Retry
                </Button>
              )}
              {props.onDismiss && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Dismiss browser error"
                  title="Dismiss"
                  onClick={props.onDismiss}
                >
                  <XIcon />
                </Button>
              )}
            </AlertDescription>
          </Alert>
        </div>
      );
    case "limited":
      return <p className="px-3 py-1.5 text-ui text-muted-foreground">{props.children}</p>;
  }
}
