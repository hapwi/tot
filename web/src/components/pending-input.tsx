import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  LoaderCircleIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { getJson, post, type PendingInput } from "@/lib/api";
import {
  buildAnswers,
  resolveAnswer,
  selectOption,
  type QuestionDrafts,
} from "@/lib/pending-input";
import { useUiState } from "@/state/ui-store";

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

export function PendingInputPanel({
  requests,
  onChanged,
}: {
  requests: PendingInput[];
  onChanged: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const acknowledged = useRef(new Set<string>());
  const signature = requests.map((request) => request.key).join("\0");
  const [seen, setSeen] = useState<{ signature: string; requests: PendingInput[] }>({
    signature,
    requests,
  });
  if (signature !== seen.signature) {
    const message = resolvedDraftNotice(seen.requests, requests, acknowledged.current);
    setSeen({ signature, requests });
    if (message) setNotice(message);
  }
  const open = requests.filter((request) => request.requestId);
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
      className="pointer-events-auto flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-background shadow-sm"
    >
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{notice}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="min-h-11 min-w-11 md:min-h-8 md:min-w-8"
            aria-label="Dismiss answer status"
            onClick={() => setNotice(null)}
          >
            <XIcon />
          </Button>
        </div>
      )}
      {current && open.length > 1 && (
        <div className="flex items-center gap-1 border-b px-2 py-1">
          <Button
            variant="ghost"
            size="icon-sm"
            className="min-h-11 min-w-11 md:min-h-8 md:min-w-8"
            aria-label="Previous question"
            disabled={position <= 0}
            onClick={() => setSelected(open[position - 1].key)}
          >
            <ChevronLeftIcon />
          </Button>
          <p className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground">
            {position + 1} of {open.length}
            {current.projectTitle ? ` · ${current.projectTitle}` : ""}
          </p>
          <Button
            variant="ghost"
            size="icon-sm"
            className="min-h-11 min-w-11 md:min-h-8 md:min-w-8"
            aria-label="Next question"
            disabled={position >= open.length - 1}
            onClick={() => setSelected(open[position + 1].key)}
          >
            <ChevronRightIcon />
          </Button>
        </div>
      )}
      {current && (
        <QuestionCard
          key={`${current.key}:${current.schemaHash}`}
          request={current}
          onChanged={onChanged}
          onAnswered={(status) => {
            acknowledged.current.add(current.key);
            setNotice(
              status === "answered"
                ? null
                : "This question has already been resolved. Your draft is saved on this device.",
            );
          }}
        />
      )}
    </section>
  );
}

function QuestionCard({
  request,
  onChanged,
  onAnswered,
}: {
  request: PendingInput;
  onChanged: () => Promise<void>;
  onAnswered: (status: string) => void;
}) {
  const [drafts, setDrafts] = useState<QuestionDrafts>(() => loadDraft(request));
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const question = request.questions[Math.min(index, request.questions.length - 1)];
  const answer = question && drafts[question.id];
  const complete = buildAnswers(request.questions, drafts);
  const blocked = submitting || checking || request.status !== "pending";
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
  };
  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      await getJson("/api/pending-input");
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check this question.");
    } finally {
      setChecking(false);
    }
  };
  const submit = async () => {
    if (!complete || blocked || !request.schemaHash) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await post<{ status: string }>("/api/pending-input/answer", {
        key: request.key,
        schemaHash: request.schemaHash,
        answers: complete,
      });
      onAnswered(result.status);
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Answer not confirmed. Your draft is kept.");
    } finally {
      setSubmitting(false);
    }
  };
  // The card is bounded by the visible viewport (keyboard included): header and actions stay put and
  // only the question body scrolls, so Send answer is never pushed out of view.
  return (
    <div
      data-question-card
      role="group"
      tabIndex={-1}
      aria-label={`Question: ${request.title}`}
      className="flex max-h-[min(32rem,calc(var(--tot-viewport-height,100dvh)*0.65))] min-h-0 flex-col outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset md:max-h-[min(28rem,calc(var(--tot-viewport-height,100dvh)*0.5))]"
    >
      <QuestionHeader
        request={request}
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
          submitting={submitting}
          complete={complete}
          onCheck={() => void check()}
          onChange={change}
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
  index,
  collapsed,
  onToggle,
}: {
  request: PendingInput;
  index: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-2 px-3 py-2">
      <div className="min-w-0 flex-1 text-xs text-muted-foreground">
        <p className="line-clamp-2 wrap-anywhere text-sm font-medium text-foreground md:truncate md:text-xs">
          {request.title}
        </p>
        <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1">
          {request.projectTitle && (
            <p className="min-w-0 flex-1 truncate">{request.projectTitle}</p>
          )}
          {request.questions.length > 1 && (
            <span className="shrink-0">
              Question {index + 1} of {request.questions.length}
            </span>
          )}
        </div>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="min-h-11 min-w-11 md:min-h-10 md:min-w-10"
        aria-label={collapsed ? "Show question" : "Minimize question"}
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        {collapsed ? <ChevronDownIcon /> : <ChevronUpIcon />}
      </Button>
    </div>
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
  request,
  question,
  answer,
  index,
  blocked,
  submitting,
  complete,
  notices,
  onChange,
  onBack,
  onAdvance,
}: {
  request: PendingInput;
  question: PendingInput["questions"][number];
  answer: QuestionDrafts[string] | undefined;
  index: number;
  blocked: boolean;
  submitting: boolean;
  complete: boolean;
  notices: ReactNode;
  onChange: (value: NonNullable<QuestionDrafts[string]>) => void;
  onBack: () => void;
  onAdvance: () => void;
}) {
  const last = index >= request.questions.length - 1;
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
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 [scroll-padding-block:0.5rem]"
      >
        {notices}
        <fieldset disabled={blocked} className="flex min-w-0 flex-col gap-2 md:gap-1.5">
          <legend
            ref={heading}
            tabIndex={-1}
            className="mb-3 w-full wrap-anywhere text-base leading-snug font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60 md:mb-2 md:text-sm"
          >
            {question.question}
          </legend>
          <QuestionOptions
            request={request}
            question={question}
            answer={answer}
            onChange={onChange}
          />
        </fieldset>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 px-3 py-2">
        {request.questions.length > 1 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 px-4 md:min-h-10"
            disabled={!index || submitting}
            onClick={onBack}
          >
            Back
          </Button>
        )}
        {last ? (
          <Button
            type="submit"
            size="sm"
            className="min-h-11 flex-1 md:ml-auto md:min-h-10 md:flex-none"
            disabled={blocked || !complete}
          >
            {submitting && <LoaderCircleIcon className="animate-spin" />}
            {submitting ? "Sending answer…" : "Send answer"}
          </Button>
        ) : (
          <Button
            type="submit"
            size="sm"
            className="min-h-11 flex-1 md:ml-auto md:min-h-10 md:flex-none"
            disabled={
              blocked || (resolveAnswer(question, answer) === null && question.required !== false)
            }
          >
            Continue
          </Button>
        )}
      </div>
    </form>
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
  const customLimit = Math.max(
    0,
    24000 -
      (answer?.combineWithSelection && selected.size ? [...selected].join("\n").length + 2 : 0),
  );
  return (
    <>
      {question.options.map((option, optionIndex) => {
        const value = option.value ?? option.label;
        return (
          <label
            key={`${optionIndex}:${value}`}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border/70 px-3 py-3 hover:bg-muted/60 focus-within:ring-2 focus-within:ring-ring/60 has-checked:border-primary/60 has-checked:bg-muted has-disabled:cursor-default has-disabled:opacity-60 md:gap-2 md:border-transparent md:px-2 md:py-2"
          >
            <input
              type={question.multiSelect ? "checkbox" : "radio"}
              name={`${request.key}:${question.id}`}
              value={value}
              checked={selected.has(value)}
              onChange={() => onChange(selectOption(question, answer, value))}
              className="mt-0.5 size-5 shrink-0 accent-primary md:size-4"
            />
            <span className="min-w-0 wrap-anywhere text-base leading-snug md:text-sm">
              <span>{option.label}</span>
              {option.description && option.description.trim() !== option.label.trim() && (
                <span className="mt-1 block text-sm leading-relaxed text-muted-foreground md:mt-0.5 md:text-xs">
                  {option.description}
                </span>
              )}
            </span>
          </label>
        );
      })}
      {question.allowCustomAnswer !== false && (
        <div className="mt-1 flex flex-col gap-2 text-sm text-muted-foreground md:text-xs">
          {question.options.length > 0 && (
            <label className="flex min-h-10 cursor-pointer items-center gap-2 text-foreground">
              <input
                type="checkbox"
                checked={answer?.combineWithSelection ?? false}
                onChange={(event) =>
                  onChange({ ...answer, combineWithSelection: event.target.checked })
                }
                className="size-5 accent-primary"
              />
              Add explanation to selected choices
            </label>
          )}
          <span>
            {answer?.combineWithSelection
              ? "Explanation"
              : question.options.length
                ? "Your own answer instead"
                : "Your answer"}
          </span>
          {answer?.combineWithSelection && (
            <p className="text-xs">
              Selected choices and your explanation will be sent together as text.
            </p>
          )}
          {(answer?.customAnswer?.length ?? 0) > customLimit && (
            <p role="alert" className="text-destructive">
              Shorten your answer to {customLimit.toLocaleString()} characters before continuing.
            </p>
          )}
          <Textarea
            aria-label={
              answer?.combineWithSelection
                ? "Explanation"
                : question.options.length
                  ? "Your own answer instead"
                  : "Your answer"
            }
            value={answer?.customAnswer ?? ""}
            maxLength={customLimit}
            onChange={(event) =>
              onChange({
                ...answer,
                customAnswer: event.target.value,
                selectedOptionValues: answer?.combineWithSelection
                  ? answer.selectedOptionValues
                  : question.initialAnswer !== undefined || event.target.value.trim()
                    ? []
                    : answer?.selectedOptionValues,
              })
            }
            className="max-h-[min(9rem,var(--question-body-height,9rem))] min-h-[min(5rem,var(--question-body-height,5rem))] resize-none text-foreground md:max-h-32 md:min-h-16 md:resize-y"
          />
        </div>
      )}
    </>
  );
}
