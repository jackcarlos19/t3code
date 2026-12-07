import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  workflowResultLines,
  type WorkflowQuestionChoice,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, WorkflowStep } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon, PanelsTopLeftIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn, isMacPlatform } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import type { NeedsYouWorkflowQuestionItem } from "./needsYou.logic";
import type { NeedsYouDetailHandle } from "./needsYouDetailHandle";

const workflowReasonsAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlyMap<string, string>>(new Map()).pipe(Atom.keepAlive),
);

function failureText(result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}): string {
  const failure = squashAtomCommandFailure(result);
  if (failure !== null && typeof failure === "object") {
    const { problem, message } = failure as { problem?: unknown; message?: unknown };
    if (typeof problem === "string" && problem !== "") return problem;
    if (typeof message === "string" && message !== "") return message;
  }
  return String(failure);
}

function setInMap<V>(map: ReadonlyMap<string, V>, key: string, value: V | undefined) {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
}

function WorkflowStepEvidence({ steps: all }: { readonly steps: ReadonlyArray<WorkflowStep> }) {
  const steps = all.filter((step) => step.kind !== "ask");
  if (steps.length === 0) return null;
  return (
    <section className="mt-4 border-t pt-3">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>What the run did</T>
      </h4>
      <ul className="mt-1.5 space-y-1 text-xs">
        {steps.map((step) => (
          <li key={step.name} className="flex min-w-0 gap-2">
            <span
              className={cn(
                "w-24 shrink-0 truncate font-medium",
                step.status === "failed" && "text-destructive-foreground",
              )}
            >
              {step.name}
            </span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {(step.said ??
                workflowResultLines(step.result)
                  .map((line) =>
                    line.label === null ? line.value : `${line.label}: ${line.value}`,
                  )
                  .join(", ")) ||
                step.status}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WorkflowQuestionDetail({
  item,
  showEnvironment,
  narrow,
  keysHere,
  onBack,
  onOpenRun,
  onResolved,
  actionsRef,
  focusList,
}: {
  readonly item: NeedsYouWorkflowQuestionItem;
  readonly showEnvironment: boolean;
  readonly narrow: boolean;
  readonly keysHere: boolean;
  readonly onBack: () => void;
  readonly onOpenRun: () => void;
  readonly onResolved: (key: string) => void;
  readonly actionsRef: RefObject<NeedsYouDetailHandle | null>;
  readonly focusList: () => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(item.environmentId),
  );
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "workflow answer",
    reportFailure: false,
  });
  const detail = useEnvironmentQuery(
    item.availability === "offline" || item.availability === "off"
      ? null
      : serverEnvironment.workflowRun({
          environmentId: item.environmentId,
          input: { runId: item.ask.question.runId },
        }),
  );

  const [reasons, setReasons] = useAtom(workflowReasonsAtom(item.environmentId));
  const [armed, setArmed] = useState<string | null>(null);
  const [reasonFocused, setReasonFocused] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);

  const { ask, run } = item;
  const { view } = ask;
  const reason = reasons.get(ask.key) ?? "";
  const armedChoice = view.choices.find((choice) => choice.value === armed) ?? null;
  const needsReason = armedChoice?.requireReason === true && reason.trim() === "";
  const canDecide = canAnswer && item.availability === "live" && submitting === null;

  const submitChoice = async (choice: WorkflowQuestionChoice) => {
    if (!canDecide || inFlightRef.current) return;
    const trimmedReason = reason.trim();
    if (choice.requireReason && trimmedReason === "") {
      setArmed(choice.value);
      reasonRef.current?.focus();
      return;
    }
    inFlightRef.current = true;
    setArmed(null);
    setError(null);
    setSubmitting(choice.value);
    const result = await answer({
      environmentId: item.environmentId,
      input: {
        runId: ask.question.runId,
        name: ask.question.name,
        choice: choice.value,
        ...(trimmedReason === "" ? {} : { reason: trimmedReason }),
      },
    });
    inFlightRef.current = false;
    setSubmitting(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(failureText(result));
      return;
    }
    setReasons((current) => setInMap(current, ask.key, undefined));
    onResolved(item.key);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes current item keyboard actions to the parent inbox keydown handler
  useEffect(() => {
    actionsRef.current = {
      canDecide,
      hasTextInput: canDecide,
      armChoice: (index) => {
        if (!canDecide) return false;
        const choice = view.choices[index];
        if (!choice) return false;
        setArmed(choice.value);
        if (choice.requireReason && reason.trim() === "") {
          reasonRef.current?.focus();
        } else {
          focusList();
        }
        return true;
      },
      confirmArmed: () => {
        if (!armedChoice || !canDecide) return false;
        void submitChoice(armedChoice);
        return true;
      },
      cancelArmed: () => {
        if (armed === null) return false;
        setArmed(null);
        return true;
      },
      focusTextInput: () => {
        if (!canDecide || !reasonRef.current) return false;
        reasonRef.current.focus();
        return true;
      },
      submitFromTextInput: () => {
        if (!armedChoice || !canDecide) return false;
        void submitChoice(armedChoice);
        return true;
      },
    };
    return () => {
      actionsRef.current = null;
    };
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start gap-2 border-b px-4 py-2.5">
        {narrow ? (
          <Button size="icon-sm" variant="ghost" aria-label={gt`Back to the list`} onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm leading-5 font-semibold break-words">
            {run?.title ?? view.title}
          </h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="font-medium text-warning-foreground">{item.kindLabel}</span>
            {run?.workflow ? <span>{run.workflow}</span> : null}
            {showEnvironment ? (
              <Badge size="sm" variant="secondary">
                {item.environmentLabel}
              </Badge>
            ) : null}
            <span>{formatRelativeTimeLabel(item.waitingSince, nowMs)}</span>
          </p>
          {view.links.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {view.links.map((link) => (
                <a
                  key={link.url}
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                >
                  {link.label}
                  <ExternalLinkIcon aria-hidden className="size-3" />
                </a>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="compact" variant="ghost" onClick={onOpenRun}>
            <PanelsTopLeftIcon aria-hidden />
            <T>Open run</T>
            <Kbd>O</Kbd>
          </Button>
        </div>
      </header>

      <ScrollArea className="min-h-0 flex-1" focusRing={false}>
        <div className="max-w-[72ch] px-4 py-3">
          <h3 className="text-sm font-medium">{view.title}</h3>
          {view.body ? (
            <ChatMarkdown text={view.body} cwd={undefined} className="mt-1.5 text-sm" />
          ) : null}
          <WorkflowStepEvidence steps={detail.data?.steps ?? []} />
        </div>
      </ScrollArea>

      <div className="shrink-0 border-t bg-card px-4 py-3">
        {item.availability !== "live" ? (
          <p className="text-xs text-muted-foreground">
            {item.availability === "offline" ? (
              <T>Reconnect to answer this workflow question.</T>
            ) : item.availability === "off" ? (
              <T>Workflows are turned off on this server. Turn them on to answer.</T>
            ) : (
              <T>Waiting for the server's latest list before you can answer.</T>
            )}
          </p>
        ) : (
          <>
            <div className="grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
              {view.choices.map((choice, index) => {
                const isArmed = choice.value === armed;
                const isPending = choice.value === submitting;
                return (
                  <button
                    key={choice.value}
                    type="button"
                    disabled={!canDecide}
                    aria-pressed={isArmed}
                    onClick={() => void submitChoice(choice)}
                    className={cn(
                      "flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:cursor-default disabled:opacity-60",
                      isArmed
                        ? "border-primary bg-primary/8 ring-1 ring-primary"
                        : "hover:border-foreground/25 hover:bg-accent/50",
                    )}
                  >
                    <span className="flex w-full items-center gap-2 text-sm font-medium">
                      <Kbd variant="outline">{index + 1}</Kbd>
                      <span className="min-w-0 flex-1 truncate">{choice.value}</span>
                      {isPending ? <Spinner className="size-3.5" /> : null}
                    </span>
                    {choice.description === null ? null : (
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {choice.description}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <Textarea
              ref={reasonRef}
              size="sm"
              rows={2}
              className="mt-2"
              value={reason}
              disabled={!canDecide}
              aria-label={gt`Reason for ${{ title: view.title }}`}
              placeholder={gt`Reason (r). Goes with whichever answer you pick.`}
              onFocus={() => setReasonFocused(true)}
              onBlur={() => setReasonFocused(false)}
              onChange={(event) =>
                setReasons((current) =>
                  setInMap(
                    current,
                    ask.key,
                    event.currentTarget.value === "" ? undefined : event.currentTarget.value,
                  ),
                )
              }
            />
            <div className="mt-2 flex min-h-5 items-center gap-2 text-xs" aria-live="polite">
              {submitting !== null ? (
                <span className="text-muted-foreground">
                  <T>
                    Sending <Var>{submitting}</Var>…
                  </T>
                </span>
              ) : error !== null ? (
                <span role="alert" className="text-destructive-foreground">
                  <T>
                    Not answered: <Var>{error}</Var>. Nothing changed; try again.
                  </T>
                </span>
              ) : armedChoice !== null ? (
                <>
                  <span>
                    {needsReason ? (
                      <T>
                        <Var>{armedChoice.value}</Var> needs a reason. Write it, then press
                      </T>
                    ) : (
                      <T>
                        Answer <Var>{armedChoice.value}</Var>? Press
                      </T>
                    )}
                  </span>
                  <Kbd>
                    {needsReason || reasonFocused
                      ? isMacPlatform(navigator.platform)
                        ? "⌘ Enter"
                        : "Ctrl Enter"
                      : "Enter"}
                  </Kbd>
                  <Button size="xs" variant="ghost" onClick={() => setArmed(null)}>
                    <T>Cancel</T>
                    <Kbd>Esc</Kbd>
                  </Button>
                </>
              ) : !canAnswer ? (
                <span className="text-muted-foreground">
                  <T>You can read this question but not answer it here.</T>
                </span>
              ) : (
                <span className="text-muted-foreground">
                  {keysHere ? (
                    <T>Pick with a number, then confirm with Enter, or click a choice.</T>
                  ) : (
                    <T>Click a choice, or press Esc and pick with a number.</T>
                  )}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
