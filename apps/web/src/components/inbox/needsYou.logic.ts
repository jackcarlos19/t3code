import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  isProviderNativeSubagentThread,
  RuntimeRequestId,
  type EnvironmentId,
  type OrchestrationV2WaitingCard,
  type ProjectId,
  type ProviderApprovalOption,
  type ProviderRequestKind,
  type ThreadId,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { m, type MessageResolver, type Unresolved } from "../../i18n/messages";
import {
  workflowInboxRows,
  type WorkflowInboxAsk,
  type WorkflowInboxRow,
} from "../workflows/workflowInbox.logic";

export type NeedsYouItemKind = "thread-approval" | "thread-user-input" | "workflow-question";

export type NeedsYouSort = "oldest" | "newest";

export interface NeedsYouFilter {
  readonly text: string;
  /** null for every kind. */
  readonly kind: NeedsYouItemKind | null;
  readonly sort: NeedsYouSort;
}

interface NeedsYouItemBase {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly waitingSince: string;
  readonly disconnected: boolean;
}

export interface NeedsYouThreadApprovalItem extends NeedsYouItemBase {
  readonly kind: "thread-approval";
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectName: string | null;
  readonly threadTitle: string;
  readonly branch: string | null;
  readonly requestId: RuntimeRequestId;
  readonly requestKind: ProviderRequestKind;
}

export interface NeedsYouThreadUserInputItem extends NeedsYouItemBase {
  readonly kind: "thread-user-input";
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectName: string | null;
  readonly threadTitle: string;
  readonly branch: string | null;
  readonly requestId: RuntimeRequestId;
  /** A password or sign-in link card, which only the thread can take. */
  readonly userOnly: boolean;
  /** A feedback or move card, which `requestId` then names by its turn item. */
  readonly card: OrchestrationV2WaitingCard["kind"] | null;
}

export interface NeedsYouWorkflowQuestionItem extends NeedsYouItemBase {
  readonly kind: "workflow-question";
  readonly runId: string;
  readonly run: WorkflowRun | null;
  readonly ask: WorkflowInboxAsk;
  readonly item: WorkflowInboxRow["item"];
  readonly kindLabel: string;
  readonly availability: WorkflowAvailability;
}

/**
 * Whether a held workflow question can be answered: `off` means workflows are turned off on its
 * server, and `checking` that no fresh list has arrived yet.
 */
export type WorkflowAvailability = "live" | "offline" | "off" | "checking";

export type NeedsYouItem =
  | NeedsYouThreadApprovalItem
  | NeedsYouThreadUserInputItem
  | NeedsYouWorkflowQuestionItem;

export type NeedsYouThreadItem = NeedsYouThreadApprovalItem | NeedsYouThreadUserInputItem;

export type NeedsYouClosedReason =
  | "archived"
  | "answered-elsewhere"
  | "closed"
  | "replaced"
  | "checking"
  | "disconnected";

/** What the server's own record says of one request or workflow question. */
export type NeedsYouRecord = "answered" | "closed" | "waiting" | "unknown";

export interface ThreadShellNeedsYouContext {
  readonly projectName: string | null;
  readonly environmentLabel: string;
}

function isApprovalRequestKind(kind: string): kind is ProviderRequestKind {
  return (
    kind === "command" ||
    kind === "file-read" ||
    kind === "file-change" ||
    kind === "mcp-elicitation" ||
    kind === "permission"
  );
}

/**
 * Derives the Needs you item for a thread shell, or null when nothing on the thread waits on
 * the user.
 */
export function threadShellNeedsYouItem(
  thread: EnvironmentThreadShell,
  context: ThreadShellNeedsYouContext,
): NeedsYouThreadItem | null {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return null;
  if (isProviderNativeSubagentThread(thread.source)) return null;
  const pending = thread.source.pendingRuntimeRequest;
  if (pending === null) return null;

  const disconnected = thread.connectionPhase !== "connected";
  const waitingSince = DateTime.formatIso(pending.createdAt);

  if (pending.kind === "user_input") {
    const userOnly = pending.userOnly === true;
    // Coordinator agents answer child questions, but never secret and link cards.
    if (!userOnly && thread.lineage.relationshipToParent === "subagent") return null;
    return {
      kind: "thread-user-input",
      key: `thread-input:${JSON.stringify([thread.environmentId, thread.id, pending.id])}`,
      environmentId: thread.environmentId,
      environmentLabel: context.environmentLabel,
      threadId: thread.id,
      projectId: thread.projectId,
      projectName: context.projectName,
      threadTitle: thread.title,
      branch: thread.branch,
      requestId: pending.id,
      userOnly,
      card: null,
      waitingSince,
      disconnected,
    };
  }

  if (!isApprovalRequestKind(pending.kind)) return null;
  return {
    kind: "thread-approval",
    key: `thread-approval:${JSON.stringify([thread.environmentId, thread.id, pending.id])}`,
    environmentId: thread.environmentId,
    environmentLabel: context.environmentLabel,
    threadId: thread.id,
    projectId: thread.projectId,
    projectName: context.projectName,
    threadTitle: thread.title,
    branch: thread.branch,
    requestId: pending.id,
    requestKind: pending.kind,
    waitingSince,
    disconnected,
  };
}

/** The thread's feedback and move cards, which wait on the user beside its runtime requests. */
export function threadShellCardItems(
  thread: EnvironmentThreadShell,
  context: ThreadShellNeedsYouContext,
): ReadonlyArray<NeedsYouThreadUserInputItem> {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return [];
  if (isProviderNativeSubagentThread(thread.source)) return [];
  return (thread.source.waitingCards ?? []).map((card) => ({
    kind: "thread-user-input",
    key: `thread-card:${JSON.stringify([thread.environmentId, thread.id, card.id])}`,
    environmentId: thread.environmentId,
    environmentLabel: context.environmentLabel,
    threadId: thread.id,
    projectId: thread.projectId,
    projectName: context.projectName,
    threadTitle: thread.title,
    branch: thread.branch,
    requestId: RuntimeRequestId.make(card.id),
    userOnly: false,
    card: card.kind,
    waitingSince: DateTime.formatIso(card.createdAt),
    disconnected: thread.connectionPhase !== "connected",
  }));
}

export function workflowSnapshotNeedsYouItems(input: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly snapshot: WorkflowRunsSnapshot;
  readonly availability: WorkflowAvailability;
  readonly resolve?: MessageResolver;
}): ReadonlyArray<NeedsYouWorkflowQuestionItem> {
  const resolve = input.resolve ?? m;
  const kindLabels = new Map(
    input.snapshot.workflows.flatMap((workflow) =>
      (workflow.asks ?? []).map(({ kind, label }) => [kind, label] as const),
    ),
  );
  const fallbackKind = resolve(msg({ context: "workflow questions that have no kind" })`Other`);
  return workflowInboxRows(input.snapshot).flatMap((row) => {
    if (row.ask === null) return [];
    return [
      {
        kind: "workflow-question" as const,
        key: `workflow:${JSON.stringify([input.environmentId, row.ask.key])}`,
        environmentId: input.environmentId,
        environmentLabel: input.environmentLabel,
        runId: row.runId,
        run: row.run,
        ask: row.ask,
        item: row.item,
        kindLabel: kindLabels.get(row.ask.kind) ?? fallbackKind,
        waitingSince: row.ask.question.askedAt,
        disconnected: input.availability === "offline",
        availability: input.availability,
      },
    ];
  });
}

export function needsYouItemTitle(item: NeedsYouItem): string {
  if (item.kind === "workflow-question") {
    return item.run?.title ?? item.ask.view.title;
  }
  return item.threadTitle;
}

function matchesNeedsYouText(item: NeedsYouItem, text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const fields =
    item.kind === "workflow-question"
      ? [
          item.ask.view.title,
          item.run?.title ?? "",
          item.run?.workflow ?? "",
          item.kindLabel,
          item.environmentLabel,
          ...(item.run?.tags ?? []),
        ]
      : [
          item.threadTitle,
          item.projectName ?? "",
          item.branch ?? "",
          item.environmentLabel,
          item.kind === "thread-approval" ? `approval ${item.requestKind}` : "question input",
        ];
  const haystack = fields.join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * The active queue as shown: open items minus anything already answered this session, filtered
 * and ordered by waiting time.
 */
export function needsYouQueue(
  open: ReadonlyArray<NeedsYouItem>,
  answeredKeys: ReadonlySet<string>,
  filter: NeedsYouFilter,
): ReadonlyArray<NeedsYouItem> {
  const direction = filter.sort === "oldest" ? 1 : -1;
  return open
    .filter(
      (item) =>
        !answeredKeys.has(item.key) &&
        (filter.kind === null || item.kind === filter.kind) &&
        matchesNeedsYouText(item, filter.text),
    )
    .toSorted(
      (left, right) =>
        direction * left.waitingSince.localeCompare(right.waitingSince) ||
        left.key.localeCompare(right.key),
    );
}

/**
 * Where selection moves once `fromKey` leaves the queue: the next item after it, else the nearest
 * before it, else null when the queue is clear.
 */
export function needsYouNext(queue: ReadonlyArray<NeedsYouItem>, fromKey: string): string | null {
  const at = queue.findIndex((item) => item.key === fromKey);
  if (at === -1) return queue[0]?.key ?? null;
  const after = queue[at + 1];
  if (after !== undefined) return after.key;
  return queue[at - 1]?.key ?? null;
}

/** Steps `1` or `-1` from `fromKey`, staying clamped at either end. */
export function needsYouStep(
  queue: ReadonlyArray<NeedsYouItem>,
  fromKey: string | null,
  step: 1 | -1,
): string | null {
  if (queue.length === 0) return null;
  const at = fromKey === null ? -1 : queue.findIndex((item) => item.key === fromKey);
  if (at === -1) return (step === 1 ? queue[0] : queue.at(-1))?.key ?? null;
  const next = Math.min(queue.length - 1, Math.max(0, at + step));
  return queue[next]?.key ?? null;
}

export function threadRequestRecord(
  projection: Pick<ThreadStructure, "runtimeRequests" | "turnItems"> | null,
  requestId: string,
): NeedsYouRecord {
  const request = projection?.runtimeRequests.find((candidate) => candidate.id === requestId);
  if (request !== undefined) {
    if (request.status === "pending") return "waiting";
    return request.status === "resolved" ? "answered" : "closed";
  }
  // Cards are named by their turn item and have no runtime request.
  const item = projection?.turnItems.find((candidate) => candidate.id === requestId);
  if (item === undefined) return "unknown";
  // Declining is an answer, although it cancels the item.
  const declined =
    ("feedbackStatus" in item && item.feedbackStatus === "declined") ||
    ("handoffStatus" in item && item.handoffStatus === "declined") ||
    ("secretStatus" in item && item.secretStatus === "declined");
  if (declined || item.status === "completed") return "answered";
  return item.status === "cancelled" || item.status === "failed" ? "closed" : "waiting";
}

/** Why a picked item left the list. Only the server's record can say it was answered. */
export function resolvePickedClosedReason(
  picked: NeedsYouItem,
  threadShellByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  options: { readonly environmentConnected: boolean; readonly record: NeedsYouRecord },
): NeedsYouClosedReason {
  // A server out of reach cannot say whether anyone answered.
  if (!options.environmentConnected) return "disconnected";
  let nowAsking: string | null = null;
  if (picked.kind !== "workflow-question") {
    const shell = threadShellByKey.get(
      scopedThreadKey(scopeThreadRef(picked.environmentId, picked.threadId)),
    );
    // Active shells omit archived and deleted threads.
    if (shell === undefined || shell.archivedAt !== null || shell.deletedAt !== null) {
      return "archived";
    }
    nowAsking = shell.source.pendingRuntimeRequest?.id ?? null;
  }
  if (options.record === "answered") return "answered-elsewhere";
  if (options.record === "closed") return "closed";
  if (picked.kind !== "workflow-question" && options.record === "waiting") {
    if (nowAsking !== null && nowAsking !== picked.requestId) return "replaced";
  }
  return "checking";
}

const DEFAULT_INBOX_APPROVAL_OPTIONS = [
  {
    decision: "accept",
    label: msg({ context: "verb, response to an approval request" })`Approve`,
  },
  {
    decision: "decline",
    label: msg({ context: "verb, response to an approval request" })`Decline`,
  },
  { decision: "acceptForSession", label: msg("Always allow this session") },
  {
    decision: "cancel",
    label: msg({ context: "verb, response to an approval request" })`Cancel`,
  },
] satisfies ReadonlyArray<Unresolved<ProviderApprovalOption>>;

const APPROVAL_DECISION_ORDER: Readonly<Record<ProviderApprovalOption["decision"], number>> = {
  accept: 0,
  decline: 1,
  acceptForSession: 2,
  acceptAlways: 3,
  cancel: 4,
};

/**
 * Approval options ordered so 1 is Approve and 2 is Decline, followed by session/always/cancel.
 * Provider options keep their server-authored labels; defaults are translated.
 */
export function approvalOptionsForInbox(
  approval: Pick<ThreadPendingApproval, "options">,
  resolve: MessageResolver = m,
): ReadonlyArray<ProviderApprovalOption> {
  if (approval.options === undefined) {
    return DEFAULT_INBOX_APPROVAL_OPTIONS.map((option) => ({
      ...option,
      label: resolve(option.label),
    }));
  }
  return [...approval.options].toSorted(
    (left, right) =>
      APPROVAL_DECISION_ORDER[left.decision] - APPROVAL_DECISION_ORDER[right.decision],
  );
}

export function approvalRequestKindLabel(
  kind: ProviderRequestKind,
  resolve: MessageResolver = m,
): string {
  switch (kind) {
    case "command":
      return resolve(msg("Command approval"));
    case "file-read":
      return resolve(msg("File read approval"));
    case "file-change":
      return resolve(msg("File change approval"));
    case "mcp-elicitation":
      return resolve(msg("MCP approval"));
    case "permission":
      return resolve(msg("Permission approval"));
  }
}
