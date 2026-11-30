import { useContext } from "react";
import { Button } from "@/components/ui/button";
import { useLivePages } from "@/hooks/use-live-pages";
import { LocalNavigationContext } from "@/lib/local-navigation";

export function ProjectDevLinks({ projectId, onOpen }: { projectId: string; onOpen?: () => void }) {
  const navigation = useContext(LocalNavigationContext);
  const pages = useLivePages().filter((page) => page.projectId === projectId);
  return pages.map((page) => (
    <Button key={page.url} asChild size="sm" variant="outline">
      <a
        href={page.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          onOpen?.();
          if (navigation?.browser) {
            event.preventDefault();
            void navigation.browser(page.url);
          }
        }}
      >
        {pages.length === 1 ? "Open dev preview" : page.name}
      </a>
    </Button>
  ));
}
