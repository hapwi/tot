import { useContext, useState } from "react";
import { FileTextIcon, LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalNavigationContext } from "@/components/workbench/local-navigation";

export function ResultPreviewEntry({ id, title }: { id: string; title: string }) {
  const navigation = useContext(LocalNavigationContext);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="my-2 flex min-w-0 flex-col gap-1">
      <Button
        variant="outline"
        className="h-auto min-h-11 w-fit max-w-full justify-start gap-2 py-2 text-left whitespace-normal"
        disabled={loading || !navigation}
        onClick={() => {
          setLoading(true);
          setError(null);
          void navigation
            ?.preview(id)
            .catch((error) => setError(error.message))
            .finally(() => setLoading(false));
        }}
      >
        {loading ? (
          <LoaderCircleIcon className="size-4 shrink-0 animate-spin" />
        ) : (
          <FileTextIcon className="size-4 shrink-0" />
        )}
        <span className="min-w-0">
          <span className="block font-medium">{title}</span>
          <span className="block text-xs font-normal text-muted-foreground">
            {loading ? "Opening preview…" : "Read in Tot · worker workspace"}
          </span>
        </span>
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
