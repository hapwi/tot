import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HeaderMotion } from "../components/header-motion";
import { useReducedMotion } from "../hooks/use-media-query";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { Button } from "../components/ui/button";
import { ListChecksIcon, SettingsIcon } from "../components/icons";
import { SETTLE_MS, type CompanionMood } from "../lib/companion-mood";
import "../index.css";

const states: CompanionMood[] = ["idle", "working", "waiting", "settled"];
const titles = {
  idle: "Idle",
  working: "Working",
  waiting: "Waiting for you",
  settled: "Finished",
};
const messages = {
  idle: "No tasks are running.",
  working: "Checking the changes and running the tests…",
  waiting: "The tests passed. Shall I open a pull request?",
  settled: "The pull request is ready for review.",
};
function Demo() {
  const [mood, setMood] = useState<CompanionMood>("idle");
  const [cycling, cycle] = useState(false);
  const reduced = useReducedMotion();
  const [dark, setDark] = useState(() => !matchMedia("(prefers-color-scheme: light)").matches);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => {
    if (!cycling && mood !== "settled") return;
    const timer = setTimeout(
      () => setMood((current) => states[(states.indexOf(current) + 1) % states.length]!),
      mood === "settled" ? SETTLE_MS : 3600,
    );
    return () => clearTimeout(timer);
  }, [cycling, mood]);
  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="sticky top-[var(--tot-safe-top)] z-10 flex h-[52px] items-center justify-center">
        <span aria-hidden className="tot-chat-header-fade" />
        <div className="max-sm:absolute max-sm:left-3">
          <HeaderMotion mood={mood} animate={!reduced} />
        </div>
        <div aria-hidden className="absolute right-4 flex items-center gap-4 text-muted-foreground">
          <ListChecksIcon className="size-4" />
          <SettingsIcon className="size-4" />
        </div>
      </header>
      <div className="mx-auto flex max-w-lg flex-col gap-5 px-5 pt-14">
        <h1 className="text-lg font-medium">Header motion</h1>
        <ToggleGroup
          type="single"
          aria-label="Preview state"
          value={mood}
          variant="outline"
          spacing={1}
          className="flex-wrap"
          onValueChange={(v) => {
            if (v) {
              cycle(false);
              setMood(v as CompanionMood);
            }
          }}
        >
          {states.map((s) => (
            <ToggleGroupItem key={s} value={s}>
              {titles[s]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <p aria-live="polite" className="min-h-12 text-sm text-muted-foreground">
          {messages[mood]}
        </p>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={cycling}
            onClick={() => cycle(!cycling)}
          >
            {cycling ? "Stop cycling" : "Cycle through states"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDark(!dark)}>
            {dark ? "Light appearance" : "Dark appearance"}
          </Button>
        </div>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Demo />);
