import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HeaderMotion } from "../components/header-motion";
import { useReducedMotion } from "../hooks/use-media-query";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group";
import { Button } from "../components/ui/button";
import {
  ArrowUpIcon,
  ChartLineIcon,
  GitPullRequestIcon,
  ListChecksIcon,
  PanelRightOpenIcon,
  PlusIcon,
  SettingsIcon,
} from "../components/icons";
import { SETTLE_MS, type CompanionMood } from "../lib/companion-mood";
import "../index.css";

// Sample data only. This page never connects to a host or account.
const states: CompanionMood[] = ["idle", "working", "waiting", "settled"];
const titles = {
  idle: "Idle",
  working: "Working",
  waiting: "Waiting for you",
  settled: "Finished",
};
const replies = {
  idle: "Everything is quiet. Two projects are up to date and nothing is scheduled for today.",
  working: "I’m checking the changes in the billing project and running its tests now…",
  waiting: "The tests passed. Shall I open a pull request for the invoice fixes?",
  settled: "The pull request is open and ready for your review.",
};
const views = ["thread", "motion"] as const;
type View = (typeof views)[number];

function useStates() {
  const [mood, setMood] = useState<CompanionMood>("idle");
  const [cycling, cycle] = useState(false);
  useEffect(() => {
    if (!cycling && mood !== "settled") return;
    const timer = setTimeout(
      () => setMood((current) => states[(states.indexOf(current) + 1) % states.length]!),
      mood === "settled" ? SETTLE_MS : 3600,
    );
    return () => clearTimeout(timer);
  }, [cycling, mood]);
  return { mood, cycling, cycle, setMood };
}

function useAppearance() {
  const [dark, setDark] = useState(() => !matchMedia("(prefers-color-scheme: light)").matches);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  return { dark, setDark };
}

function StatePicker({
  mood,
  onPick,
  className,
}: {
  mood: CompanionMood;
  onPick: (mood: CompanionMood) => void;
  className?: string;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label="Preview state"
      value={mood}
      variant="outline"
      size="sm"
      spacing={1}
      className={className}
      onValueChange={(v) => v && onPick(v as CompanionMood)}
    >
      {states.map((s) => (
        <ToggleGroupItem key={s} value={s}>
          {titles[s]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function Header({ mood, animate }: { mood: CompanionMood; animate: boolean }) {
  return (
    <header className="pointer-events-none absolute inset-x-0 top-[var(--tot-safe-top)] z-10 flex h-[52px] items-center gap-1 px-3">
      <span aria-hidden className="tot-chat-header-fade" />
      <div className="pointer-events-none absolute left-1/2 flex -translate-x-1/2 select-none items-center max-sm:left-3 max-sm:translate-x-0">
        <HeaderMotion mood={mood} animate={animate} />
      </div>
      <div className="ml-auto flex items-center gap-1.5 max-sm:gap-1">
        <Button variant="floating" size="floating" aria-label="Tasks">
          <ListChecksIcon className="size-4" />
        </Button>
        <Button variant="floating" size="floating" aria-label="Changes">
          <GitPullRequestIcon className="size-4" />
        </Button>
        <Button
          variant="floating"
          size="floating"
          aria-label="Usage and provider limits"
          className="max-sm:hidden"
        >
          <ChartLineIcon className="size-4" />
        </Button>
        <Button variant="floating" size="floating" aria-label="Settings">
          <SettingsIcon className="size-4" />
        </Button>
        <Button
          variant="floating"
          size="floating"
          aria-label="Show work area"
          className="max-sm:hidden"
        >
          <PanelRightOpenIcon />
        </Button>
      </div>
    </header>
  );
}

function UserMessage({ children }: { children: string }) {
  return (
    <div className="flex flex-col items-end pt-3">
      <div className="max-w-[min(85%,40rem)] rounded-2xl bg-(--message-surface) px-4 py-3 text-sm">
        {children}
      </div>
    </div>
  );
}

function TotMessage({ children }: { children: string }) {
  return <p className="pt-3 text-sm leading-relaxed">{children}</p>;
}

function ThreadView({ onMotion }: { onMotion: () => void }) {
  const { mood, cycling, cycle, setMood } = useStates();
  const { dark, setDark } = useAppearance();
  const reduced = useReducedMotion();
  return (
    <div className="relative h-svh overflow-hidden bg-background text-foreground">
      <Header mood={mood} animate={!reduced} />
      <div className="h-full overflow-y-auto pt-[calc(var(--tot-safe-top)+52px)] pb-64">
        <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-2 px-5 sm:px-6">
          <UserMessage>Morning. What changed overnight?</UserMessage>
          <TotMessage>
            Two pull requests merged in the website project and the nightly build passed. The
            billing project has a failing invoice test from yesterday’s rounding change.
          </TotMessage>
          <UserMessage>Can you fix the invoice test and check nothing else broke?</UserMessage>
          <TotMessage>
            The rounding helper now keeps cents as integers until the final total, which matches how
            refunds are calculated. I updated the two affected tests and added one for partial
            refunds.
          </TotMessage>
          <div className="mt-3 flex w-fit items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
            <ListChecksIcon className="size-3.5" /> Billing · Fix invoice rounding
          </div>
          <TotMessage>{replies[mood]}</TotMessage>
        </div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col px-3 pt-2 pb-[max(0.75rem,var(--tot-safe-bottom))] sm:px-6 sm:pb-[max(1.25rem,var(--tot-safe-bottom))]">
        <div className="pointer-events-auto mx-auto flex w-full max-w-[46rem] flex-col gap-2">
          <div className="flex flex-col rounded-2xl border bg-card">
            <div className="px-4 pt-3 pb-2 text-sm text-muted-foreground">Message Tot…</div>
            <div className="flex items-center justify-between px-2 pb-2">
              <Button variant="ghost" size="icon-sm" aria-label="Attach">
                <PlusIcon className="size-4" />
              </Button>
              <Button size="icon-sm" className="rounded-full" aria-label="Send message">
                <ArrowUpIcon className="size-4" />
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium">Preview</span>
            <StatePicker
              mood={mood}
              onPick={(next) => {
                cycle(false);
                setMood(next);
              }}
            />
            <Button
              variant="ghost"
              size="xs"
              aria-pressed={cycling}
              onClick={() => cycle(!cycling)}
            >
              {cycling ? "Stop" : "Cycle"}
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setDark(!dark)}>
              {dark ? "Light" : "Dark"}
            </Button>
            <Button variant="ghost" size="xs" onClick={onMotion}>
              Motion tester
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function MotionView({ onThread }: { onThread: () => void }) {
  const { mood, cycling, cycle, setMood } = useStates();
  const { dark, setDark } = useAppearance();
  const reduced = useReducedMotion();
  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="sticky top-[var(--tot-safe-top)] z-10 flex h-[52px] items-center justify-center">
        <span aria-hidden className="tot-chat-header-fade" />
        <div className="max-sm:absolute max-sm:left-3">
          <HeaderMotion mood={mood} animate={!reduced} />
        </div>
      </header>
      <div className="mx-auto flex max-w-lg flex-col gap-5 px-5 pt-14">
        <h1 className="text-lg font-medium">Header motion</h1>
        <StatePicker
          mood={mood}
          className="flex-wrap"
          onPick={(next) => {
            cycle(false);
            setMood(next);
          }}
        />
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
          <Button size="sm" variant="ghost" onClick={onThread}>
            Thread preview
          </Button>
        </div>
      </div>
    </div>
  );
}

function Demo() {
  const [view, setView] = useState<View>(() =>
    new URLSearchParams(location.search).get("view") === "motion" ? "motion" : "thread",
  );
  const show = (next: View) => {
    history.replaceState(null, "", next === "thread" ? location.pathname : "?view=motion");
    setView(next);
  };
  return view === "thread" ? (
    <ThreadView onMotion={() => show("motion")} />
  ) : (
    <MotionView onThread={() => show("thread")} />
  );
}
createRoot(document.getElementById("root")!).render(<Demo />);
