import { Component, Suspense, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** A missing chunk after a host update must leave chat and the other panels usable. */
export class PanelLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed)
      return (
        <div role="alert" className="flex items-center gap-3 p-4 text-sm">
          This view couldn’t load.
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            Reload Tot
          </Button>
        </div>
      );
    return <Suspense fallback={<Spinner className="m-4" />}>{this.props.children}</Suspense>;
  }
}
