import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ProviderApprovalDecision } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowLeftIcon, ExternalLinkIcon, ShieldAlertIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { m } from "../../i18n/messages";
import { cn, isMacPlatform } from "../../lib/utils";
import { useThreadError, useThreadStatus } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ApprovalText } from "../chat/ApprovalText";
import { PushHooksApprovalDetails } from "../chat/PushHooksApprovalDetails";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  approvalOptionsForInbox,
  approvalRequestKindLabel,
  type NeedsYouThreadApprovalItem,
} from "./needsYou.logic";
import type { NeedsYouDetailHandle } from "./needsYouDetailHandle";

export function ThreadApprovalDetail({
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
  readonly item: NeedsYouThreadApprovalItem;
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
  const resolve = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const threadRef = scopeThreadRef(item.environmentId, item.threadId);
  const pendingRequests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const detailStatus = useThreadStatus(threadRef);
  const detailError = useThreadError(threadRef);
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });

  const [armed, setArmed] = useState<ProviderApprovalDecision | null>(null);
  const [feedback, setFeedback] = useState("");
  const [feedbackFocused, setFeedbackFocused] = useState(false);
  const [submitting, setSubmitting] = useState<ProviderApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const feedbackRef = useRef<HTMLTextAreaElement | null>(null);

  const approval =
    pendingRequests?.approvals.find((candidate) => candidate.requestId === item.requestId) ??
    pendingRequests?.approvals[0] ??
    null;
  const options = approval ? approvalOptionsForInbox(approval, resolve) : [];
  const isLive = approval?.responseCapability === "live";
  const canDecide =
    approval !== null && isLive && canOperate && !item.disconnected && submitting === null;
  const supportsFeedback = approval?.supportsFeedback === true && isLive && !item.disconnected;
  const armedOption = options.find((option) => option.decision === armed) ?? null;

  const submitDecision = async (decision: ProviderApprovalDecision) => {
    if (!approval || !canDecide || inFlightRef.current) return;
    inFlightRef.current = true;
    setArmed(null);
    setError(null);
    setSubmitting(decision);
    const trimmedFeedback = feedback.trim();
    const result = await respondToApproval({
      environmentId: item.environmentId,
      input: {
        threadId: item.threadId,
        requestId: approval.requestId,
        decision,
        ...(decision === "decline" && trimmedFeedback.length > 0
          ? { feedback: trimmedFeedback }
          : {}),
      },
    });
    inFlightRef.current = false;
    setSubmitting(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      setError(thrownErrorMessage(failure, m) ?? gt`Failed to submit approval decision.`);
      return;
    }
    onResolved(item.key);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes current item keyboard actions to the parent inbox keydown handler
  useEffect(() => {
    actionsRef.current = {
      canDecide,
      hasTextInput: supportsFeedback,
      armChoice: (index) => {
        if (!canDecide) return false;
        const option = options[index];
        if (!option) return false;
        setArmed(option.decision);
        focusList();
        return true;
      },
      confirmArmed: () => {
        if (!armedOption || !canDecide) return false;
        void submitDecision(armedOption.decision);
        return true;
      },
      cancelArmed: () => {
        if (armed === null) return false;
        setArmed(null);
        return true;
      },
      focusTextInput: () => {
        if (!supportsFeedback || !feedbackRef.current) return false;
        feedbackRef.current.focus();
        return true;
      },
      submitFromTextInput: () => {
        if (!supportsFeedback || !canDecide) return false;
        const decision = armedOption?.decision ?? "decline";
        void submitDecision(decision);
        return true;
      },
    };
    return () => {
      actionsRef.current = null;
    };
  });

  const loading = pendingRequests === null && detailError === null && !item.disconnected;
  const kindLabel = approvalRequestKindLabel(item.requestKind, resolve);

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
              <ShieldAlertIcon aria-hidden className="size-3.5" />
              {kindLabel}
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
              <T>Server disconnected. Reconnect to view details and respond.</T>
            </p>
          ) : loading ? (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              <T>Loading approval details…</T>
            </p>
          ) : detailError !== null && approval === null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {detailError}
            </p>
          ) : approval === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              {detailStatus === "deleted" ? (
                <T>This thread was removed.</T>
              ) : (
                <T>This approval is no longer pending.</T>
              )}
            </p>
          ) : (
            <div className="space-y-3">
              {approval.pushHooks ? (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium">{resolve(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
                  <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
                </div>
              ) : (
                <div className="rounded-lg border bg-card/60 p-3 text-xs">
                  <ApprovalText text={approval.detail || kindLabel} />
                </div>
              )}
              {approval.appName ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    App: <Var>{approval.appName}</Var>
                  </T>
                </p>
              ) : null}
              {approval.reason ? (
                <p className="text-xs text-muted-foreground">{approval.reason}</p>
              ) : null}
              {approval.fullAccessOverride ? (
                <p className="text-xs text-muted-foreground">
                  {fullAccessOverrideExplanation(approval.fullAccessOverride, resolve)}
                </p>
              ) : null}
              {!isLive ? (
                <p role="status" className="text-xs text-warning-foreground">
                  <T>
                    The provider process is no longer running. Open the thread to interrupt or
                    restart it.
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
            <T>Reconnect to approve or decline this request.</T>
          </p>
        ) : approval !== null && !isLive ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="default" onClick={onOpenThread}>
              <T>Open thread</T>
              <Kbd>O</Kbd>
            </Button>
          </div>
        ) : approval !== null ? (
          <>
            <div className="grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
              {options.map((option, index) => {
                const isArmed = option.decision === armed;
                const isPending = option.decision === submitting;
                return (
                  <button
                    key={option.decision}
                    type="button"
                    disabled={!canDecide}
                    aria-pressed={isArmed}
                    aria-description={option.warning}
                    onClick={() => void submitDecision(option.decision)}
                    className={cn(
                      "flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:cursor-default disabled:opacity-60",
                      isArmed
                        ? "border-primary bg-primary/8 ring-1 ring-primary"
                        : option.decision === "accept"
                          ? "border-foreground/20 hover:border-primary/60 hover:bg-accent/50"
                          : "hover:border-foreground/25 hover:bg-accent/50",
                    )}
                  >
                    <span className="flex w-full items-center gap-2 text-sm font-medium">
                      <Kbd variant="outline">{index + 1}</Kbd>
                      {option.warning ? (
                        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {isPending ? <Spinner className="size-3.5" /> : null}
                    </span>
                    {option.warning ? (
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {option.warning}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {supportsFeedback ? (
              <Textarea
                ref={feedbackRef}
                size="sm"
                rows={2}
                className="mt-2"
                value={feedback}
                disabled={!canDecide}
                aria-label={gt`Feedback when declining`}
                placeholder={gt`Optional feedback when declining (r).`}
                onFocus={() => setFeedbackFocused(true)}
                onBlur={() => setFeedbackFocused(false)}
                onChange={(event) => setFeedback(event.currentTarget.value)}
              />
            ) : null}
            <div className="mt-2 flex min-h-5 items-center gap-2 text-xs" aria-live="polite">
              {submitting !== null ? (
                <span className="text-muted-foreground">
                  <T>Sending decision…</T>
                </span>
              ) : error !== null ? (
                <span role="alert" className="text-destructive-foreground">
                  <T>
                    Could not submit: <Var>{error}</Var>
                  </T>
                </span>
              ) : armedOption !== null ? (
                <>
                  <span>
                    <T>
                      Confirm <Var>{armedOption.label}</Var>? Press
                    </T>
                  </span>
                  <Kbd>
                    {supportsFeedback && feedbackFocused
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
              ) : !canOperate ? (
                <span className="text-muted-foreground">
                  <T>You can read this request but not respond to it here.</T>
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
        ) : null}
      </div>
    </div>
  );
}
