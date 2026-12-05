import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  LoaderCircleIcon,
  XIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Textarea } from "@/components/ui/textarea";
import { getJson, post, type PendingInput } from "@/lib/api";
import {
  buildAnswers,
  resolveAnswer,
  selectOption,
  type QuestionDrafts,
} from "@/lib/pending-input";
import { useUiState } from "@/state/ui-store";
import { RequestHeading } from "@/components/request-heading";

const draftKey = (request: PendingInput) =>
  `tot:question:${request.key}:${request.schemaHash ?? "unverified"}`;
function loadDraft(request: PendingInput): QuestionDrafts {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey(request)) ?? "null");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
  } catch {
    /* A corrupt question draft cannot affect the chat draft. */
  }
  return Object.fromEntries(
    request.questions
      .filter((q) => q.initialAnswer != null)
      .map((q) => [q.id, { customAnswer: q.initialAnswer ?? undefined }]),
  );
}

function resolvedDraftNotice(
  prior: PendingInput[],
  requests: PendingInput[],
  acknowledged: Set<string>,
) {
  for (const old of prior) {
    if (
      !requests.some((request) => request.key === old.key) &&
      !acknowledged.has(old.key) &&
      localStorage.getItem(draftKey(old))
    ) {
      return "This question was resolved elsewhere. Your unsent answer is saved on this device.";
    }
  }
  return null;
}

type AnswerNotice = { kind: "success" | "warning"; message: string };

export function PendingInputPanel({
  requests,
  onChanged,
}: {
  requests: PendingInput[];
  onChanged: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<AnswerNotice | null>(null);
  const noticeOwner = useRef<AnswerNotice | null>(null);
  const showNotice = (next: AnswerNotice | null) => {
    noticeOwner.current = next;
    setNotice(next);
  };
  useEffect(() => {
    if (notice?.kind !== "success") return;
    const timer = window.setTimeout(
      () => setNotice((current) => (current === notice ? null : current)),
      3000,
    );
    return () => window.clearTimeout(timer);
  }, [notice]);
  const acknowledged = useRef(new Set<string>());
  const signature = requests.map((request) => request.key).join("\0");
  const [seen, setSeen] = useState<{ signature: string; requests: PendingInput[] }>({
    signature,
    requests,
  });
  if (signature !== seen.signature) {
    const message = resolvedDraftNotice(seen.requests, requests, acknowledged.current);
    setSeen({ signature, requests });
    if (message) showNotice({ kind: "warning", message });
  }
  const open = requests.filter(
    (request) => request.requestId && !acknowledged.current.has(request.key),
  );
  const current = open.find((request) => request.key === selected) ?? open[0];
  const position = current ? open.findIndex((request) => request.key === current.key) : -1;

  // The agent bar's attention chip asks for one question by key: select it, then focus its card.
  const section = useRef<HTMLElement>(null);
  const focusRequest = useUiState((state) => state.focusQuestion);
  const handledFocus = useRef(focusRequest?.nonce ?? 0);
  const wantFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === handledFocus.current) return;
    handledFocus.current = focusRequest.nonce;
    if (!requests.some((request) => request.key === focusRequest.key && request.requestId)) return;
    wantFocus.current = focusRequest.key;
    setSelected(focusRequest.key);
  }, [focusRequest, requests]);
  useEffect(() => {
    if (!wantFocus.current || current?.key !== wantFocus.current) return;
    wantFocus.current = null;
    section.current?.querySelector<HTMLElement>("[data-question-card]")?.focus();
  });

  if (!current && !notice) return null;
  return (
    <section
      ref={section}
      aria-label="Questions from your work"
      className="pointer-events-auto flex min-h-0 min-w-0 flex-col"
    >
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{notice.message}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="min-h-11 min-w-11 md:min-h-8 md:min-w-8"
            aria-label="Dismiss answer status"
            onClick={() => showNotice(null)}
          >
            <XIcon />
          </Button>
        </div>
      )}
      {current && (
        <QuestionCard
          key={`${current.key}:${current.schemaHash}`}
          request={current}
          pendingCount={open.length}
          nav={
            open.length > 1 ? (
              <span className="flex shrink-0 items-center text-xs text-muted-foreground tabular-nums">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="min-h-11 min-w-9 md:min-h-7 md:min-w-7"
                  aria-label="Previous question"
                  disabled={position <= 0}
                  onClick={() => setSelected(open[position - 1].key)}
                >
                  <ChevronLeftIcon />
                </Button>
                {position + 1}/{open.length}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="min-h-11 min-w-9 md:min-h-7 md:min-w-7"
                  aria-label="Next question"
                  disabled={position >= open.length - 1}
                  onClick={() => setSelected(open[position + 1].key)}
                >
                  <ChevronRightIcon />
                </Button>
              </span>
            ) : null
          }
          onChanged={onChanged}
          onAnswered={(status) => {
            acknowledged.current.add(current.key);
            const confirmation: AnswerNotice = {
              kind: status === "answered" ? "success" : "warning",
              message:
                status === "answered"
                  ? "Answer recorded."
                  : "This question has already been resolved. Your draft is saved on this device.",
            };
            showNotice(confirmation);
            void onChanged().catch(() => {
              // A late refresh must not replace a newer answer's status or a manual dismissal.
              if (noticeOwner.current !== confirmation) return;
              showNotice({
                kind: "warning",
                message:
                  status === "answered"
                    ? "Answer recorded. Could not refresh other questions."
                    : "This question was resolved. Could not refresh other questions. Your draft is saved.",
              });
            });
          }}
        />
      )}
    </section>
  );
}

export function QuestionCard({
  request,
  nav,
  onChanged,
  onAnswered,
  sendAnswer,
  pendingCount = 1,
}: {
  request: PendingInput;
  pendingCount?: number;
  nav: ReactNode;
  onChanged: () => Promise<void>;
  onAnswered: (status: string) => void;
  sendAnswer?: (answers: Record<string, string | string[]>) => Promise<{ status: string }>;
}) {
  const [drafts, setDrafts] = useState<QuestionDrafts>(() => loadDraft(request));
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const question = request.questions[Math.min(index, request.questions.length - 1)];
  const answer = question && drafts[question.id];
  const complete = buildAnswers(request.questions, drafts);
  const blocked = submitting || checking || request.responding === true || request.status !== "pending";
  const change = (value: NonNullable<typeof answer>) => {
    const next = { ...drafts, [question.id]: value };
    setDrafts(next);
    setError(null);
    try {
      localStorage.setItem(draftKey(request), JSON.stringify(next));
    } catch {
      setError(
        "Your answer could not be saved on this device. Keep this page open until it is sent.",
      );
    }
    return next;
  };
  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      if (!sendAnswer) await getJson("/api/pending-input");
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check this question.");
    } finally {
      setChecking(false);
    }
  };
  const submit = async (values = drafts) => {
    const answers = buildAnswers(request.questions, values);
    if (!answers || blocked || inFlight.current || !request.schemaHash) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = sendAnswer
        ? await sendAnswer(answers)
        : await post<{ status: string }>("/api/pending-input/answer", {
            key: request.key,
            schemaHash: request.schemaHash,
            answers,
          });
      if (result.status !== "answered" && result.status !== "resolved")
        throw new Error("Answer not confirmed. Your draft is kept.");
      onAnswered(result.status);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Answer not confirmed. Your draft is kept.");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };
  const select = (value: NonNullable<typeof answer>) => {
    if (blocked || inFlight.current || !question) return;
    const next = change(value);
    if (question.multiSelect || resolveAnswer(question, value) === null) return;
    if (index < request.questions.length - 1) setIndex(index + 1);
    else void submit(next);
  };
  // The card is bounded by the visible viewport (keyboard included): header and actions stay put and
  // only the question body scrolls, so Send answer is never pushed out of view.
  return (
    <div
      data-question-card
      data-request-count={pendingCount}
      data-question-request={request.requestId}
      data-question-thread={request.threadId}
      data-question-environment={request.environmentId}
      role="group"
      aria-busy={submitting || request.responding}
      tabIndex={-1}
      aria-label={`Question: ${request.title}`}
      className="tot-request flex max-h-[min(32rem,calc(var(--tot-viewport-height,100dvh)*0.65))] min-h-0 flex-col outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset md:max-h-[min(28rem,calc(var(--tot-viewport-height,100dvh)*0.5))]"
    >
      <QuestionHeader
        request={request}
        nav={nav}
        index={index}
        collapsed={collapsed}
        onToggle={() => setCollapsed(!collapsed)}
      />
      {!collapsed && (
        <QuestionBody
          request={request}
          question={question}
          answer={answer}
          error={error}
          index={index}
          blocked={blocked}
          checking={checking}
          submitting={submitting || request.responding === true}
          complete={complete}
          onCheck={() => void check()}
          onChange={change}
          onSelect={select}
          onBack={() => setIndex(index - 1)}
          onAdvance={() => {
            if (index < request.questions.length - 1) setIndex(index + 1);
            else void submit();
          }}
        />
      )}
    </div>
  );
}

function QuestionHeader({
  request,
  nav,
  index,
  collapsed,
  onToggle,
}: {
  request: PendingInput;
  nav: ReactNode;
  index: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <RequestHeading
      kind="question"
      source={[request.projectTitle, request.title].filter(Boolean).join(" · ")}
      label={collapsed ? (request.questions[index]?.question ?? request.title) : undefined}
    >
      {request.questions.length > 1 && (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          Q{index + 1}/{request.questions.length}
        </span>
      )}
      {nav}
      <Button
        variant="ghost"
        size="icon-xs"
        className="min-h-11 min-w-11 rounded-lg text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted md:min-h-7 md:min-w-7"
        aria-label={collapsed ? "Show question" : "Minimize question"}
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        {collapsed ? <ChevronDownIcon /> : <ChevronUpIcon />}
      </Button>
    </RequestHeading>
  );
}

function QuestionBody({
  request,
  question,
  answer,
  error,
  index,
  blocked,
  checking,
  submitting,
  complete,
  onCheck,
  onChange,
  onSelect,
  onBack,
  onAdvance,
}: {
  request: PendingInput;
  question: PendingInput["questions"][number] | undefined;
  answer: QuestionDrafts[string] | undefined;
  error: string | null;
  index: number;
  blocked: boolean;
  checking: boolean;
  submitting: boolean;
  complete: ReturnType<typeof buildAnswers>;
  onCheck: () => void;
  onChange: (value: NonNullable<typeof answer>) => void;
  onSelect: (value: NonNullable<typeof answer>) => void;
  onBack: () => void;
  onAdvance: () => void;
}) {
  const notices = (
    <>
      {(request.error || error) && (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {error ?? request.error}
        </p>
      )}
      {!question && (
        <p className="mb-2 text-sm text-muted-foreground">
          T3 still has this question open. Tot couldn’t read it on the last check.
        </p>
      )}
      {request.status !== "pending" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mb-2 min-h-11 md:min-h-10"
          disabled={checking || submitting}
          onClick={onCheck}
        >
          {checking && <LoaderCircleIcon className="animate-spin" />}Check again
        </Button>
      )}
    </>
  );
  if (!question)
    return <div className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-3">{notices}</div>;
  return (
    <QuestionForm
      request={request}
      question={question}
      answer={answer}
      index={index}
      blocked={blocked}
      submitting={submitting}
      complete={Boolean(complete)}
      notices={notices}
      onChange={onChange}
      onSelect={onSelect}
      retry={Boolean(error)}
      onBack={onBack}
      onAdvance={onAdvance}
    />
  );
}

function revealQuestionControl(scroller: HTMLElement, target: Element) {
  const bounds = scroller.getBoundingClientRect(),
    control = target.getBoundingClientRect();
  if (control.top < bounds.top || control.height > bounds.height)
    scroller.scrollTop += control.top - bounds.top;
  else if (control.bottom > bounds.bottom) scroller.scrollTop += control.bottom - bounds.bottom;
}

function QuestionForm({
  retry,
  request,
  question,
  answer,
  index,
  blocked,
  submitting,
  complete,
  notices,
  onChange,
  onSelect,
  onBack,
  onAdvance,
}: {
  retry: boolean;
  request: PendingInput;
  question: PendingInput["questions"][number];
  answer: QuestionDrafts[string] | undefined;
  index: number;
  blocked: boolean;
  submitting: boolean;
  complete: boolean;
  notices: ReactNode;
  onChange: (value: NonNullable<QuestionDrafts[string]>) => void;
  onSelect: (value: NonNullable<QuestionDrafts[string]>) => void;
  onBack: () => void;
  onAdvance: () => void;
}) {
  const last = index >= request.questions.length - 1;
  const showSubmit = deriveQuestionFormShowSubmit(question, answer, retry);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLLegendElement>(null);
  const previousIndex = useRef(index);
  useEffect(() => {
    if (previousIndex.current === index) return;
    previousIndex.current = index;
    if (body.current) body.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [index]);
  useEffect(() => {
    const scroller = body.current;
    if (!scroller) return;
    let frame = 0;
    // A keyboard resize must reveal the focused control inside this card, without panning chat.
    const resize = new ResizeObserver(() => {
      scroller.style.setProperty("--question-body-height", `${scroller.clientHeight}px`);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = scroller.ownerDocument.activeElement;
        if (!active || !scroller.contains(active)) return;
        revealQuestionControl(scroller, active);
      });
    });
    resize.observe(scroller);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Number keys pick an option, as in a command palette; typing in the note is left alone.
        const target = event.target as HTMLElement;
        if (
          blocked ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          (/^(TEXTAREA|INPUT)$/.test(target.tagName) &&
            (target as HTMLInputElement).type !== "radio" &&
            (target as HTMLInputElement).type !== "checkbox")
        )
          return;
        const option = question.options[Number(event.key) - 1];
        if (!/^[1-9]$/.test(event.key) || !option) return;
        event.preventDefault();
        onSelect(pickOption(question, answer, option.value ?? option.label));
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (
          !blocked &&
          (last
            ? complete
            : resolveAnswer(question, answer) !== null || question.required === false)
        )
          onAdvance();
      }}
    >
      <div
        ref={body}
        data-question-body
        onFocusCapture={(event) => {
          const scroller = event.currentTarget,
            target = event.target;
          requestAnimationFrame(() => revealQuestionControl(scroller, target));
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2 [scroll-padding-block:0.5rem]"
      >
        {notices}
        <fieldset disabled={blocked} className="flex min-w-0 flex-col gap-1.5 md:gap-1">
          <legend
            ref={heading}
            tabIndex={-1}
            className="mb-2 w-full wrap-anywhere text-body leading-snug font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60 md:mb-1.5 md:text-sm"
          >
            {question.question}
          </legend>
          {question.multiSelect && (
            <p className="mb-1 text-xs text-muted-foreground">
              Select all that apply, then {last ? "send" : "continue"}.
            </p>
          )}
          <QuestionOptions
            request={request}
            question={question}
            answer={answer}
            onChange={onSelect}
          />
        </fieldset>
      </div>
      <div className="flex shrink-0 items-end gap-1.5 px-3 pt-1 pb-3">
        {request.questions.length > 1 && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="min-h-11 min-w-11 rounded-lg text-muted-foreground md:min-h-9 md:min-w-9"
            aria-label="Back"
            disabled={!index || submitting}
            onClick={onBack}
          >
            <ChevronLeftIcon />
          </Button>
        )}
        {question.allowCustomAnswer !== false ? (
          <CustomAnswer
            question={question}
            answer={answer}
            disabled={blocked}
            onChange={onChange}
          />
        ) : (
          <span className="flex-1" />
        )}
        {showSubmit ? (
          <QuestionFormButton
            sectionState={{ last, blocked, complete, question, answer, submitting, retry }}
          />
        ) : (
          <span role="status" className="self-center text-xs text-muted-foreground">
            {submitting
              ? "Answer pending"
              : last
                ? "Choose an option to send."
                : "Choose an option to continue."}
          </span>
        )}
      </div>
    </form>
  );
}

/** Picking an option keeps any typed text as a note sent with it. */
function pickOption(
  question: PendingInput["questions"][number],
  answer: QuestionDrafts[string] | undefined,
  value: string,
) {
  const note = question.initialAnswer === undefined && Boolean(answer?.customAnswer?.trim());
  return selectOption(question, note ? { ...answer, combineWithSelection: true } : answer, value);
}

function CustomAnswer({
  question,
  answer,
  disabled,
  onChange,
}: {
  question: PendingInput["questions"][number];
  answer: QuestionDrafts[string] | undefined;
  disabled: boolean;
  onChange: (value: NonNullable<QuestionDrafts[string]>) => void;
}) {
  const selected = answer?.selectedOptionValues ?? [];
  // With a choice made, typed text is a note sent with it; with none, it is the answer itself.
  const note =
    question.options.length > 0 && selected.length > 0 && question.initialAnswer === undefined;
  const customLimit = Math.max(
    0,
    24000 - (note ? [...new Set(selected)].join("\n").length + 2 : 0),
  );
  const label = note
    ? "Add a note (optional)"
    : question.options.length
      ? "Type your own answer"
      : "Your answer";
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      {(answer?.customAnswer?.length ?? 0) > customLimit && (
        <p role="alert" className="text-xs text-destructive">
          Shorten your answer to {customLimit.toLocaleString()} characters before continuing.
        </p>
      )}
      <Textarea
        aria-label={label}
        placeholder={label}
        rows={1}
        disabled={disabled}
        value={answer?.customAnswer ?? ""}
        onKeyDown={(event) => {
          // Enter sends, Shift+Enter adds a line, as in the composer.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        maxLength={customLimit}
        onChange={(event) =>
          onChange({
            ...answer,
            customAnswer: event.target.value,
            combineWithSelection: note,
            selectedOptionValues:
              note || !event.target.value.trim() ? answer?.selectedOptionValues : [],
          })
        }
        className="max-h-32 min-h-11 resize-none rounded-xl border-border/70 bg-muted/30 px-3.5 py-2.5 text-base text-foreground md:min-h-9 md:rounded-xl md:py-[0.45rem] md:text-sm dark:bg-muted/20"
      />
    </div>
  );
}

function QuestionOptions({
  request,
  question,
  answer,
  onChange,
}: {
  request: PendingInput;
  question: PendingInput["questions"][number];
  answer: QuestionDrafts[string] | undefined;
  onChange: (value: NonNullable<QuestionDrafts[string]>) => void;
}) {
  const selected = new Set(answer?.selectedOptionValues ?? []);
  // Choices sit in one inset well; the chosen ones are raised out of it, like a selected channel.
  return (
    <div className="tot-chrome-well flex flex-col gap-px rounded-xl p-1">
      {question.options.map((option, optionIndex) => {
        const value = option.value ?? option.label;
        const checked = selected.has(value);
        return (
          <label
            key={`${optionIndex}:${value}`}
            className={cn(
              "group flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors has-focus-visible:ring-1 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-60 md:min-h-9 md:py-1.5",
              checked ? "tot-channel-selected" : "hover:bg-foreground/5",
            )}
          >
            <input
              type={question.multiSelect ? "checkbox" : "radio"}
              name={`${request.key}:${question.id}`}
              value={value}
              checked={checked}
              onChange={() => onChange(pickOption(question, answer, value))}
              onClick={() => {
                if (!question.multiSelect && checked) onChange(pickOption(question, answer, value));
              }}
              className="sr-only"
            />
            <span
              aria-hidden
              className={`mt-px flex size-4 shrink-0 items-center justify-center border border-muted-foreground/60 group-has-checked:border-foreground group-has-checked:bg-foreground group-has-checked:text-background ${question.multiSelect ? "rounded-sm" : "rounded-full"}`}
            >
              {checked && <CheckIcon className="size-3" />}
            </span>
            <span className="min-w-0 flex-1 wrap-anywhere text-body leading-snug md:text-sm">
              <span>{option.label}</span>
              {option.description && option.description.trim() !== option.label.trim() && (
                <span className="mt-0.5 block text-ui leading-snug text-muted-foreground md:text-xs">
                  {option.description}
                </span>
              )}
            </span>
            {optionIndex < 9 && (
              <span
                aria-hidden
                className="mt-px shrink-0 text-xs text-muted-foreground tabular-nums"
              >
                {optionIndex + 1}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}

function deriveQuestionFormShowSubmit(
  question: import("@/lib/api").InputQuestion,
  answer: import("@/lib/pending-input").QuestionDraft | undefined,
  retry: boolean,
): boolean {
  return (
    question.multiSelect ||
    !question.options.length ||
    Boolean(answer?.customAnswer?.trim()) ||
    question.initialAnswer != null ||
    retry
  );
}

function QuestionFormButton({
  sectionState,
}: {
  sectionState: {
    last: boolean;
    blocked: Parameters<typeof QuestionForm>[0]["blocked"];
    complete: Parameters<typeof QuestionForm>[0]["complete"];
    question: Parameters<typeof QuestionForm>[0]["question"];
    answer: Parameters<typeof QuestionForm>[0]["answer"];
    submitting: Parameters<typeof QuestionForm>[0]["submitting"];
    retry: Parameters<typeof QuestionForm>[0]["retry"];
  };
}) {
  const { last, blocked, complete, question, answer, submitting, retry } = sectionState;
  return (
    <Button
      type="submit"
      size="sm"
      className="min-h-11 shrink-0 rounded-lg px-4 md:min-h-9"
      aria-label={submitting ? "Answer pending" : undefined}
      aria-busy={submitting}
      disabled={
        last
          ? blocked || !complete
          : blocked || (resolveAnswer(question, answer) === null && question.required !== false)
      }
    >
      {last && (
        <LoaderCircleIcon aria-hidden="true" className={submitting ? "animate-spin" : "invisible"} />
      )}
      {last ? (retry ? "Retry" : "Send") : "Continue"}
    </Button>
  );
}
