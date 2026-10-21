import { useState } from "react";
import {
  CalendarClockIcon,
  NetworkIcon,
  PaletteIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  CpuIcon,
  PlugIcon,
} from "lucide-react";
import { useClientVersion } from "@/hooks/use-client-version";
import { useConnected, useStoreSelector } from "@/state/selectors";
import type { SettingsTab } from "@/components/settings-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";

const pages = [
  { tab: "instructions", label: "General", icon: SlidersHorizontalIcon },
  { tab: "tot", label: "Appearance", icon: PaletteIcon },
  { tab: "model", label: "Model", icon: CpuIcon },
  { tab: "connection", label: "Connections", icon: NetworkIcon },
  { tab: "workers", label: "T3 Code", icon: PlugIcon },
] as const;

export function SettingsMenu({
  onSettings,
  onRoutines,
}: {
  onSettings: (tab: SettingsTab) => void;
  onRoutines: () => void;
}) {
  const [open, setOpen] = useState(false);
  const connected = useConnected();
  const client = useClientVersion();
  const hostVersion = useStoreSelector((state) => state.meta?.service?.version);
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  return (
    <div className="tot-settings-menu absolute bottom-[max(0.75rem,var(--tot-safe-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-40">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="floating" size="floating" aria-label="Settings" title="Settings">
            <Settings2Icon />
          </Button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={10} className="w-56 gap-1 p-1.5">
          <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Settings</p>
          {pages.map(({ tab, label, icon: Icon }) => (
            <Button
              key={tab}
              variant="ghost"
              className="w-full justify-start"
              onClick={() => choose(() => onSettings(tab))}
            >
              <Icon />
              {label}
            </Button>
          ))}
          <Separator className="my-1" />
          <Button
            variant="ghost"
            className="w-full justify-start"
            disabled={!connected}
            onClick={() => choose(onRoutines)}
          >
            <CalendarClockIcon />
            Routines
          </Button>
          <Separator className="my-1" />
          <div className="flex flex-col gap-0.5 px-2 py-1.5 text-xs text-muted-foreground">
            <span>
              {client.label} {client.version ? `v${client.version}` : "version unavailable"}
            </span>
            {hostVersion && <span>Host v{hostVersion}</span>}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
