import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { part, plural, T, useGT, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { m } from "../../i18n/messages";
import { cn, isMacPlatform } from "../../lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { usePendingUserInputQuestionIndex } from "../../questionAttachments";
import { derivePendingUserInputs } from "../../session-logic";
import { serverEnvironment } from "../../state/server";
import { useThreadError, useThreadStatus } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import {
  readPendingUserInputDraft,
  selectPendingUserInputOption,
  submitPendingUserInput,
  usePendingUserInputDraft,
  writePendingUserInputCustomAnswer,
} from "../chat/usePendingThreadRequests";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Kbd } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import type { NeedsYouThreadUserInputItem } from "./needsYou.logic";
import type { NeedsYouDetailHandle } from "./needsYouDetailHandle";

export function ThreadUserInputDetail({
  item,
  showEnvironment,
  narrow,
  keysHere,
  onBack,
  onOpenThread,
  onResolved,
  actionsRef,
  focusList,
}: {
  readonly item: NeedsYouThreadUserInputItem;
  readonly showEnvironment: boolean;
  readonly narrow: boolean;
  readonly keysHere: boolean;
  readonly onBack: () => void;
  readonly onOpenThread: () => void;
  readonly onResolved: (key: string) => void;
  readonly actionsRef: RefObject<NeedsYouDetailHandle | null>;
  readonly focusList: () => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const threadRef = scopeThreadRef(item.environmentId, item.threadId);
  const pendingRequests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const detailStatus = useThreadStatus(threadRef);
  const detailError = useThreadError(threadRef);
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });

  const supportsQuestionAttachments =
    useAtomValue(serverEnvironment.configValueAtom(item.environmentId)) !== null;
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);

  const userInputs = derivePendingUserInputs(pendingRequests?.userInputs ?? []);
  // A secret or link card is not one of the thread's questions.
  const prompt = item.userOnly
    ? null
    : (userInputs.find((candidate) => candidate.requestId === item.requestId) ??
      userInputs[0] ??
      null);
  const requestKey = userInputDraftKey(
    item.environmentId,
    item.threadId,
    prompt?.requestId ?? item.requestId,
  );
  const draftScope = {
    environmentId: item.environmentId,
    activeThreadId: item.threadId,
    activePendingUserInput: prompt,
    supportsQuestionAttachments,
  };
  const { activePendingProgress: progress, activePendingDraftAnswers } =
    usePendingUserInputDraft(draftScope);

  const [armed, setArmed] = useState<{
    readonly questionId: string;
    readonly optionValue: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const customInputRef = useRef<HTMLTextAreaElement | null>(null);

  const activeQuestion = progress?.activeQuestion ?? null;
  const isResumable = prompt !== null && prompt.responseCapability !== "not_resumable";
  const canDecide =
    prompt !== null && isResumable && canOperate && !item.disconnected && !submitting;
  const allowCustom = activeQuestion !== null && activeQuestion.allowCustomAnswer !== false;
  const activeArmed =
    activeQuestion !== null && armed?.questionId === activeQuestion.id ? armed.optionValue : null;
  const activeArmedOption =
    activeQuestion?.options.find((option) => (option.value ?? option.label) === activeArmed) ??
    null;

  const answerTarget = prompt
    ? {
        environmentId: item.environmentId,
        threadId: item.threadId,
        pendingInput: prompt,
        composerDraftTarget: threadRef,
      }
    : null;
  const activeDraft = activeQuestion ? activePendingDraftAnswers[activeQuestion.id] : undefined;
  const attachmentCount = activeDraft?.attachmentCount ?? 0;
  const attachmentsBlocked = activeDraft?.attachmentsBlocked === true;

  const setQuestionIndex = (nextIndex: number) => {
    setArmed(null);
    usePendingUserInputQuestionIndex.setState((existing) => ({
      ...existing,
      [requestKey]: nextIndex,
    }));
  };

  const submitAnswers = async (answers: Record<string, unknown>) => {
    if (!answerTarget || !canDecide || inFlightRef.current) return;
    inFlightRef.current = true;
    setArmed(null);
    setError(null);
    const result = await submitPendingUserInput({
      ...answerTarget,
      answers,
      respond: respondToUserInput,
      onError: setError,
      onSending: setSubmitting,
    });
    inFlightRef.current = false;
    if (result?._tag === "Success") onResolved(item.key);
  };

  const handleDismiss = async () => {
    if (!prompt || !prompt.dismissible || !canOperate || item.disconnected || inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;
    setArmed(null);
    setError(null);
    setSubmitting(true);
    const result = await dismissUserInput({
      environmentId: item.environmentId,
      input: { threadId: item.threadId, requestId: prompt.requestId },
    });
    inFlightRef.current = false;
    setSubmitting(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setError(thrownErrorMessage(failure, m) ?? gt`Failed to dismiss the question.`);
      return;
    }
    onResolved(item.key);
  };

  const commitOption = (optionValue: string, autoSubmitSingleSelect: boolean) => {
    if (!answerTarget || !activeQuestion || !progress || !canDecide) return;
    setArmed(null);
    setError(null);
    const taken = selectPendingUserInputOption({
      ...answerTarget,
      questionId: activeQuestion.id,
      optionValue,
      setComposerDraftPrompt,
      toastThreadRef: null,
    });
    if (!taken || activeQuestion.multiSelect || !autoSubmitSingleSelect) return;
    if (progress.isLastQuestion) {
      const { activePendingResolvedAnswers } = readPendingUserInputDraft(draftScope);
      if (activePendingResolvedAnswers) void submitAnswers(activePendingResolvedAnswers);
      return;
    }
    setQuestionIndex(progress.questionIndex + 1);
  };

  const handleCustomAnswerChange = (value: string) => {
    if (!answerTarget || !activeQuestion || !allowCustom) return;
    setArmed(null);
    setError(null);
    writePendingUserInputCustomAnswer({
      ...answerTarget,
      questionId: activeQuestion.id,
      value,
      setComposerDraftPrompt,
    });
  };

  const advanceOrSubmit = () => {
    if (!prompt || !progress || !canDecide) return false;
    if (activeArmed !== null && activeQuestion && !activeQuestion.multiSelect) {
      commitOption(activeArmed, true);
      return true;
    }
    if (progress.isLastQuestion) {
      const { activePendingResolvedAnswers } = readPendingUserInputDraft(draftScope);
      if (!activePendingResolvedAnswers) return false;
      void submitAnswers(activePendingResolvedAnswers);
      return true;
    }
    if (!progress.canAdvance) return false;
    setQuestionIndex(progress.questionIndex + 1);
    return true;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes current item keyboard actions to the parent inbox keydown handler
  useEffect(() => {
    actionsRef.current = {
      canDecide,
      hasTextInput: allowCustom && canDecide,
      armChoice: (index) => {
        if (!canDecide || !activeQuestion) return false;
        const option = activeQuestion.options[index];
        if (!option) return false;
        const optionValue = option.value ?? option.label;
        if (activeQuestion.multiSelect) {
          commitOption(optionValue, false);
          focusList();
          return true;
        }
        setArmed({ questionId: activeQuestion.id, optionValue });
        focusList();
        return true;
      },
      confirmArmed: () => advanceOrSubmit(),
      cancelArmed: () => {
        if (armed === null) return false;
        setArmed(null);
        return true;
      },
      focusTextInput: () => {
        if (!allowCustom || !canDecide || !customInputRef.current) return false;
        customInputRef.current.focus();
        return true;
      },
      submitFromTextInput: () => advanceOrSubmit(),
      stepQuestion: (delta) => {
        if (!prompt || !progress || prompt.questions.length <= 1) return false;
        const next = Math.max(
          0,
          Math.min(prompt.questions.length - 1, progress.questionIndex + delta),
        );
        if (next === progress.questionIndex) return false;
        setQuestionIndex(next);
        return true;
      },
    };
    return () => {
      actionsRef.current = null;
    };
  });

  const loading =
    !item.userOnly && pendingRequests === null && detailError === null && !item.disconnected;
  const customActive = (progress?.customAnswer.trim().length ?? 0) > 0;
  const canSubmitOrAdvance =
    progress !== null &&
    (progress.isLastQuestion
      ? progress.isComplete || activeArmed !== null
      : progress.canAdvance || activeArmed !== null);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start gap-2 border-b px-4 py-2.5">
        {narrow ? (
          <Button size="icon-sm" variant="ghost" aria-label={gt`Back to the list`} onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm leading-5 font-semibold break-words">{item.threadTitle}</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-warning-foreground">
              <MessageCircleQuestionIcon aria-hidden className="size-3.5" />
              {item.userOnly ? <T>Password or link</T> : <T>Question</T>}
            </span>
            {item.projectName ? <span>{item.projectName}</span> : null}
            {item.branch ? <span className="font-mono">{item.branch}</span> : null}
            {showEnvironment ? (
              <Badge size="sm" variant="secondary">
                {item.environmentLabel}
              </Badge>
            ) : null}
            <span>{formatRelativeTimeLabel(item.waitingSince, nowMs)}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="compact" variant="ghost" onClick={onOpenThread}>
            <ExternalLinkIcon aria-hidden />
            <T>Open thread</T>
            <Kbd>O</Kbd>
          </Button>
        </div>
      </header>

      <ScrollArea className="min-h-0 flex-1" focusRing={false}>
        <div className="max-w-[72ch] px-4 py-3">
          {item.disconnected ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>Server disconnected. Reconnect to view this question and answer it.</T>
            </p>
          ) : item.userOnly ? (
            <p role="status" className="text-sm">
              <T>
                This thread waits for a password or a sign-in link that only you can give. Open the
                thread to provide it.
              </T>
            </p>
          ) : loading ? (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              <T>Loading question…</T>
            </p>
          ) : detailError !== null && prompt === null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {detailError}
            </p>
          ) : prompt === null || activeQuestion === null || progress === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              {detailStatus === "deleted" ? (
                <T>This thread was removed.</T>
              ) : (
                <T>This question is no longer waiting for an answer.</T>
              )}
            </p>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                {activeQuestion.header ? (
                  <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {activeQuestion.header}
                  </h3>
                ) : (
                  <span />
                )}
                {prompt.questions.length > 1 ? (
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={progress.questionIndex === 0}
                      aria-label={gt`Previous question`}
                      onClick={() => setQuestionIndex(Math.max(0, progress.questionIndex - 1))}
                    >
                      <ChevronLeftIcon />
                    </Button>
                    <span className="tabular-nums">
                      {progress.questionIndex + 1}/{prompt.questions.length}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={progress.isLastQuestion}
                      aria-label={gt`Next question`}
                      onClick={() =>
                        setQuestionIndex(
                          Math.min(prompt.questions.length - 1, progress.questionIndex + 1),
                        )
                      }
                    >
                      <ChevronRightIcon />
                    </Button>
                  </div>
                ) : null}
              </div>
              <ChatMarkdown
                text={activeQuestion.question}
                cwd={undefined}
                threadRef={threadRef}
                lineBreaks
                className="text-sm"
              />
              {!isResumable ? (
                <p role="status" className="text-xs text-warning-foreground">
                  <T>
                    The provider process is no longer running. Open the thread to continue the
                    conversation.
                  </T>
                </p>
              ) : null}
            </div>
          )}
        </div>
      </ScrollArea>

      <div className="shrink-0 border-t bg-card px-4 py-3">
        {item.disconnected ? (
          <p className="text-xs text-muted-foreground">
            <T>Reconnect to answer this question.</T>
          </p>
        ) : item.userOnly || (prompt !== null && !isResumable) ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="default" onClick={onOpenThread}>
              <T>Open thread</T>
              <Kbd>O</Kbd>
            </Button>
          </div>
        ) : prompt !== null && activeQuestion !== null && progress !== null ? (
          <>
            {activeQuestion.options.length > 0 ? (
              <div className="grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
                {activeQuestion.options.map((option, index) => {
                  const optionValue = option.value ?? option.label;
                  const isSelected =
                    !customActive && progress.selectedOptionValues.includes(optionValue);
                  const isArmed = !activeQuestion.multiSelect && activeArmed === optionValue;
                  return (
                    <button
                      key={optionValue}
                      type="button"
                      disabled={!canDecide}
                      aria-pressed={isArmed || isSelected}
                      onClick={() => commitOption(optionValue, true)}
                      className={cn(
                        "flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:cursor-default disabled:opacity-60",
                        isArmed || isSelected
                          ? "border-primary bg-primary/8 ring-1 ring-primary"
                          : "hover:border-foreground/25 hover:bg-accent/50",
                      )}
                    >
                      <span className="flex w-full items-center gap-2 text-sm font-medium">
                        {activeQuestion.multiSelect ? (
                          <CheckboxMark checked={isSelected} />
                        ) : (
                          <Kbd variant="outline">{index + 1}</Kbd>
                        )}
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        {activeQuestion.multiSelect && index < 9 ? (
                          <Kbd variant="outline">{index + 1}</Kbd>
                        ) : null}
                      </span>
                      {option.description && option.description.trim() !== option.label.trim() ? (
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {option.description}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {allowCustom ? (
              <Textarea
                ref={customInputRef}
                size="sm"
                rows={2}
                className={activeQuestion.options.length > 0 ? "mt-2" : undefined}
                value={progress.customAnswer}
                disabled={!canDecide}
                aria-label={gt`Custom answer`}
                placeholder={
                  activeQuestion.options.length > 0
                    ? gt`Or type your own answer… (r)`
                    : gt`Type your answer… (r)`
                }
                onChange={(event) => handleCustomAnswerChange(event.currentTarget.value)}
              />
            ) : null}
            {attachmentCount > 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {attachmentsBlocked
                  ? gt`Open the thread to finish or remove this question's attachments.`
                  : gt`${plural(
                      { count: attachmentCount },
                      {
                        one: part`${{ count: attachmentCount }} attachment goes with a typed answer.`,
                        other: part`${{ count: attachmentCount }} attachments go with a typed answer.`,
                      },
                    )}`}
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div
                className="flex min-h-5 min-w-0 flex-1 items-center gap-2 text-xs"
                aria-live="polite"
              >
                {submitting ? (
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Spinner className="size-3.5" />
                    <T>Sending answer…</T>
                  </span>
                ) : error !== null ? (
                  <span role="alert" className="text-destructive-foreground">
                    <T>
                      Could not send answer: <Var>{error}</Var>
                    </T>
                  </span>
                ) : activeArmedOption !== null ? (
                  <>
                    <span>
                      <T>
                        Answer <Var>{activeArmedOption.label}</Var>? Press
                      </T>
                    </span>
                    <Kbd>Enter</Kbd>
                    <Button size="xs" variant="ghost" onClick={() => setArmed(null)}>
                      <T>Cancel</T>
                      <Kbd>Esc</Kbd>
                    </Button>
                  </>
                ) : !canOperate ? (
                  <span className="text-muted-foreground">
                    <T>You can read this question but not answer it here.</T>
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {activeQuestion.multiSelect ? (
                      <T>Toggle choices with numbers or clicks, then press Enter.</T>
                    ) : activeQuestion.options.length === 0 ? (
                      <T>
                        Type an answer and press{" "}
                        <Var>
                          <Kbd>{isMacPlatform(navigator.platform) ? "⌘ Enter" : "Ctrl Enter"}</Kbd>
                        </Var>
                        .
                      </T>
                    ) : keysHere ? (
                      <T>Pick with a number, then confirm with Enter, or click a choice.</T>
                    ) : (
                      <T>Click a choice, or press Esc and pick with a number.</T>
                    )}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {prompt.dismissible ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!canOperate || item.disconnected || submitting}
                    onClick={() => void handleDismiss()}
                  >
                    <T>Dismiss</T>
                  </Button>
                ) : null}
                {allowCustom || activeQuestion.multiSelect || prompt.questions.length > 1 ? (
                  <Button
                    size="sm"
                    variant="default"
                    disabled={!canDecide || !canSubmitOrAdvance}
                    onClick={() => void advanceOrSubmit()}
                  >
                    {progress.isLastQuestion ? <T>Submit answer</T> : <T>Next question</T>}
                  </Button>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
