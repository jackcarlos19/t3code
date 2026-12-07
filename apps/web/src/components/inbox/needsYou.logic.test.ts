import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadShell,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  approvalOptionsForInbox,
  needsYouNext,
  needsYouQueue,
  needsYouStep,
  resolvePickedClosedReason,
  threadShellCardItems,
  threadShellNeedsYouItem,
  workflowSnapshotNeedsYouItems,
  type NeedsYouFilter,
} from "./needsYou.logic";

const envId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("proj-1");
const providerInstanceId = ProviderInstanceId.make("codex-default");
const utc = (iso: string) => DateTime.makeUnsafe(iso);

function makeThreadShell(
  id: string,
  overrides?: {
    readonly title?: string;
    readonly branch?: string | null;
    readonly archivedAt?: string | null;
    readonly deletedAt?: string | null;
    readonly connectionPhase?: EnvironmentThreadShell["connectionPhase"];
    readonly relationshipToParent?: OrchestrationV2ThreadShell["lineage"]["relationshipToParent"];
    readonly creationSource?: OrchestrationV2ThreadShell["creationSource"];
    readonly pendingRuntimeRequest?: OrchestrationV2ThreadShell["pendingRuntimeRequest"];
  },
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const created = utc("2026-12-01T10:00:00.000Z");
  const pending = overrides?.pendingRuntimeRequest ?? null;
  const source = {
    id: threadId,
    projectId,
    title: overrides?.title ?? `Thread ${id}`,
    providerInstanceId,
    modelSelection: { provider: "codex", model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: overrides?.branch ?? null,
    worktreePath: null,
    lineage: {
      rootThreadId: threadId,
      parentThreadId: overrides?.relationshipToParent ? ThreadId.make("parent-1") : null,
      depth: overrides?.relationshipToParent ? 1 : 0,
      relationshipToParent: overrides?.relationshipToParent ?? null,
    },
    forkedFrom: null,
    creationSource: overrides?.creationSource ?? "user",
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "waiting",
    pendingRuntimeRequest: pending,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: created,
    updatedAt: created,
    archivedAt: overrides?.archivedAt ? utc(overrides.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    deletedAt: overrides?.deletedAt ? utc(overrides.deletedAt) : null,
  } as unknown as OrchestrationV2ThreadShell;

  return {
    environmentId: envId,
    connectionPhase: overrides?.connectionPhase ?? "connected",
    id: threadId,
    projectId,
    title: source.title,
    providerInstanceId,
    modelSelection: source.modelSelection,
    runtimeMode: source.runtimeMode,
    interactionMode: source.interactionMode,
    branch: source.branch,
    worktreePath: null,
    lineage: source.lineage,
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals:
      pending !== null && pending.kind !== "user_input" && pending.kind !== "auth_refresh",
    hasPendingUserInput: pending?.kind === "user_input",
    pendingUserInputAt:
      pending?.kind === "user_input" ? DateTime.formatIso(pending.createdAt) : null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: overrides?.archivedAt ?? null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: overrides?.deletedAt ?? null,
    source,
  };
}

const defaultFilter: NeedsYouFilter = { text: "", kind: null, sort: "oldest" };
const context = { projectName: "Alpha", environmentLabel: "Laptop" };

describe("needsYou.logic", () => {
  it("selects only actionable pending approvals and user inputs from thread shells", () => {
    const approvalThread = makeThreadShell("t-approval", {
      title: "Deploy script",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        createdAt: utc("2026-12-01T10:01:00.000Z"),
      },
    });
    const questionThread = makeThreadShell("t-question", {
      title: "Choose database",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-2"),
        kind: "user_input",
        createdAt: utc("2026-12-01T10:02:00.000Z"),
      },
    });
    const archivedThread = makeThreadShell("t-archived", {
      archivedAt: "2026-12-01T10:05:00.000Z",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-3"),
        kind: "command",
        createdAt: utc("2026-12-01T10:03:00.000Z"),
      },
    });
    const secretCardThread = makeThreadShell("t-secret", {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-4"),
        kind: "user_input",
        createdAt: utc("2026-12-01T10:04:00.000Z"),
        userOnly: true,
      },
    });
    const subagentQuestion = makeThreadShell("t-sub-q", {
      relationshipToParent: "subagent",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-5"),
        kind: "user_input",
        createdAt: utc("2026-12-01T10:05:00.000Z"),
      },
    });
    const subagentApproval = makeThreadShell("t-sub-a", {
      relationshipToParent: "subagent",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-6"),
        kind: "file-change",
        createdAt: utc("2026-12-01T10:06:00.000Z"),
      },
    });
    const nativeSubagentApproval = makeThreadShell("t-native-sub", {
      relationshipToParent: "subagent",
      creationSource: "provider",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-7"),
        kind: "command",
        createdAt: utc("2026-12-01T10:07:00.000Z"),
      },
    });
    const authRefresh = makeThreadShell("t-auth", {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-8"),
        kind: "auth_refresh",
        createdAt: utc("2026-12-01T10:08:00.000Z"),
      },
    });

    expect(threadShellNeedsYouItem(approvalThread, context)).toMatchObject({
      kind: "thread-approval",
      threadTitle: "Deploy script",
      requestKind: "command",
      projectName: "Alpha",
      disconnected: false,
    });
    expect(threadShellNeedsYouItem(questionThread, context)).toMatchObject({
      kind: "thread-user-input",
      threadTitle: "Choose database",
      projectName: "Alpha",
    });
    expect(threadShellNeedsYouItem(archivedThread, context)).toBeNull();
    // Password and sign-in link cards wait on the person too, even on a subagent.
    expect(threadShellNeedsYouItem(secretCardThread, context)).toMatchObject({
      kind: "thread-user-input",
      userOnly: true,
    });
    expect(
      threadShellNeedsYouItem(
        makeThreadShell("t-sub-secret", {
          relationshipToParent: "subagent",
          pendingRuntimeRequest: secretCardThread.source.pendingRuntimeRequest!,
        }),
        context,
      ),
    ).toMatchObject({ userOnly: true });
    expect(threadShellNeedsYouItem(subagentQuestion, context)).toBeNull();
    expect(threadShellNeedsYouItem(subagentApproval, context)).toMatchObject({
      kind: "thread-approval",
      requestKind: "file-change",
    });
    expect(threadShellNeedsYouItem(nativeSubagentApproval, context)).toBeNull();
    expect(threadShellNeedsYouItem(authRefresh, context)).toBeNull();
  });

  it("orders oldest/newest across threads and workflows, filters, and removes answered items", () => {
    const approval = threadShellNeedsYouItem(
      makeThreadShell("t-1", {
        title: "Run tests",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "command",
          createdAt: utc("2026-12-01T10:05:00.000Z"),
        },
      }),
      { projectName: "Backend", environmentLabel: "Laptop" },
    )!;
    const question = threadShellNeedsYouItem(
      makeThreadShell("t-2", {
        title: "API shape",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-2"),
          kind: "user_input",
          createdAt: utc("2026-12-01T10:01:00.000Z"),
        },
      }),
      { projectName: "Frontend", environmentLabel: "Laptop" },
    )!;
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [
        {
          name: "release",
          version: 1,
          source: "release.ts",
          asks: [{ kind: "ship", label: "Ship decision" }],
        } as unknown as WorkflowRunsSnapshot["workflows"][number],
      ],
      runs: [
        {
          runId: "run-1",
          workflow: "release",
          version: 1,
          title: "Release v2",
          status: "waiting",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          startedAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:03:00.000Z",
          endedAt: null,
        },
      ],
      questions: [
        {
          runId: "run-1",
          name: "ship",
          kind: "ship",
          request: { title: "Ship v2?", choices: ["Ship", "Hold"] },
          askedAt: "2026-12-01T10:03:00.000Z",
          thread: null,
        },
      ],
    };
    const [workflowItem] = workflowSnapshotNeedsYouItems({
      environmentId: envId,
      environmentLabel: "Laptop",
      snapshot,
      availability: "live",
    });
    const all = [approval, question, workflowItem!];

    const oldest = needsYouQueue(all, new Set(), defaultFilter);
    expect(oldest.map((item) => item.key)).toEqual([question.key, workflowItem!.key, approval.key]);

    const newest = needsYouQueue(all, new Set(), { ...defaultFilter, sort: "newest" });
    expect(newest.map((item) => item.key)).toEqual([approval.key, workflowItem!.key, question.key]);

    // Filter by kind and text.
    expect(
      needsYouQueue(all, new Set(), {
        text: "backend",
        kind: "thread-approval",
        sort: "oldest",
      }).map((item) => item.key),
    ).toEqual([approval.key]);

    // Removal on answer and advancing selection.
    expect(needsYouNext(oldest, question.key)).toBe(workflowItem!.key);
    expect(needsYouNext(oldest, approval.key)).toBe(workflowItem!.key);
    expect(needsYouStep(oldest, question.key, -1)).toBe(question.key);
    expect(needsYouStep(oldest, question.key, 1)).toBe(workflowItem!.key);

    const afterAnswer = needsYouQueue(all, new Set([question.key]), defaultFilter);
    expect(afterAnswer.map((item) => item.key)).toEqual([workflowItem!.key, approval.key]);
  });

  it("says answered elsewhere only when the server's record says the request was answered", () => {
    const thread = makeThreadShell("t-1", {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        createdAt: utc("2026-12-01T10:00:00.000Z"),
      },
    });
    const item = threadShellNeedsYouItem(thread, context)!;
    const key = scopedThreadKey(scopeThreadRef(envId, ThreadId.make("t-1")));
    const idle = new Map([[key, makeThreadShell("t-1")]]);
    const asksAnother = new Map([
      [
        key,
        makeThreadShell("t-1", {
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("req-2"),
            kind: "command",
            createdAt: utc("2026-12-01T10:01:00.000Z"),
          },
        }),
      ],
    ]);
    const reason = (
      shells: ReadonlyMap<string, ReturnType<typeof makeThreadShell>>,
      record: "answered" | "closed" | "waiting" | "unknown",
      environmentConnected = true,
    ) => resolvePickedClosedReason(item, shells, { environmentConnected, record });

    expect(reason(idle, "answered")).toBe("answered-elsewhere");
    expect(reason(idle, "closed")).toBe("closed");
    expect(reason(idle, "unknown")).toBe("checking");
    expect(reason(asksAnother, "waiting")).toBe("replaced");
    expect(reason(idle, "unknown", false)).toBe("disconnected");
    expect(
      reason(
        new Map([[key, makeThreadShell("t-1", { archivedAt: "2026-12-01T10:10:00.000Z" })]]),
        "answered",
      ),
    ).toBe("archived");
    expect(reason(new Map(), "unknown")).toBe("archived");
  });

  it("lists a thread's feedback and move cards beside its runtime requests", () => {
    const thread = makeThreadShell("t-cards", { relationshipToParent: "subagent" });
    const waiting = {
      ...thread,
      source: {
        ...thread.source,
        waitingCards: [
          {
            id: TurnItemId.make("card-feedback"),
            kind: "feedback_request" as const,
            createdAt: utc("2026-12-01T10:00:00.000Z"),
          },
          {
            id: TurnItemId.make("card-move"),
            kind: "handoff_request" as const,
            createdAt: utc("2026-12-01T10:01:00.000Z"),
          },
        ],
      },
    };

    expect(threadShellCardItems(waiting, context)).toMatchObject([
      { card: "feedback_request", requestId: "card-feedback" },
      { card: "handoff_request", requestId: "card-move" },
    ]);
    expect(threadShellCardItems(thread, context)).toEqual([]);
  });

  it("orders approval options with Approve first and Decline second", () => {
    const defaults = approvalOptionsForInbox({});
    expect(defaults.map((option) => option.decision)).toEqual([
      "accept",
      "decline",
      "acceptForSession",
      "cancel",
    ]);

    const provider = approvalOptionsForInbox({
      options: [
        { decision: "cancel", label: "Stop" },
        { decision: "decline", label: "Reject" },
        { decision: "accept", label: "Allow once" },
      ],
    });
    expect(provider.map((option) => option.decision)).toEqual(["accept", "decline", "cancel"]);
  });
});
