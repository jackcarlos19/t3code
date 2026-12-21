import {
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ProviderInteractionMode,
  ProviderInstanceId,
  RunId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { Tool, Toolkit } from "effect/ai";

import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpWall from "./McpWall.ts";

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

export const liveThreadShell = (
  id: ThreadId,
  modes: {
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
    readonly activeRunId?: RunId | null;
  } = {},
): OrchestrationV2ThreadShell => {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id,
    projectId: ProjectId.make("project:mcp-test"),
    title: id,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: modes.runtimeMode ?? "full-access",
    interactionMode: modes.interactionMode ?? "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    latestRunId: null,
    activeRunId: modes.activeRunId === undefined ? RunId.make("run:mcp-test") : modes.activeRunId,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
};

export const liveThreadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
  getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
});

export const idleThreadProjection = (
  shell: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadProjection => {
  const {
    status: _status,
    activeRunId: _activeRunId,
    latestRunId: _latestRunId,
    pendingRuntimeRequest: _pendingRuntimeRequest,
    latestVisibleMessage: _latestVisibleMessage,
    latestUserMessageAt: _latestUserMessageAt,
    hasActionableProposedPlan: _hasActionableProposedPlan,
    itemCount: _itemCount,
    visibleItemCount: _visibleItemCount,
    lastVisitedAt,
    ...thread
  } = shell;
  return {
    thread: { ...thread, lastVisitedAt: lastVisitedAt ?? null },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: shell.updatedAt,
  };
};

/** For toolkit tests that never wall a caller in; `McpWall.test.ts` drives the real wall. */
export const layerNoWalls = Layer.succeed(
  McpWall.McpWall,
  McpWall.McpWall.of({ check: () => Effect.undefined }),
);

/**
 * The real wall, with `projectId` walled and each thread in `threads` placed in its project. A
 * `deleted` thread has no shell but keeps its record, as in the projection store.
 */
export const layerWalled = (
  projectId: ProjectId,
  threads: Readonly<Record<string, ProjectId>>,
  deleted: ReadonlyArray<ThreadId> = [],
) =>
  McpWall.layer.pipe(
    Layer.provide(
      ServerSettings.layerTest({ projectSettingsOverrides: { [projectId]: { agentWall: true } } }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            threads[threadId] === undefined || deleted.includes(threadId)
              ? null
              : { ...liveThreadShell(threadId), projectId: threads[threadId] },
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        getShell: (id) => Effect.succeedSome({ id } as never),
      }),
    ),
    // No run to show a refusal in.
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadRecords: () => Effect.succeed({ runs: [] } as never),
        findThread: (threadId) =>
          Effect.succeed(
            threads[threadId] === undefined
              ? null
              : ({
                  id: threadId,
                  projectId: threads[threadId],
                  deletedAt: deleted.includes(threadId) ? EPOCH : null,
                } as never),
          ),
      }),
    ),
    Layer.provide(Layer.mock(EventSink.EventSinkV2)({})),
    Layer.provide(IdAllocator.layer),
  );

/** What the wall hands a walled caller's handlers, as `McpToolAccess` provides it to them. */
export const walledAgent = (scope: McpInvocationContext.McpInvocationScope) =>
  Effect.gen(function* () {
    const wall = yield* McpWall.McpWall;
    const checked = yield* wall.check(scope, "test", Effect.succeed("own"), {});
    return checked?.agent;
  });

/** `McpToolAccess.toLayer` for a test toolkit whose tools all act only on their caller. */
export const toLayerOwn = <Tools extends Record<string, Tool.Any>, EX = never, RX = never>(
  toolkit: Toolkit.Toolkit<Tools>,
  build: McpToolAccess.Handlers<Tools> | Effect.Effect<McpToolAccess.Handlers<Tools>, EX, RX>,
) =>
  McpToolAccess.toLayer(
    toolkit,
    Object.fromEntries(
      Object.keys(toolkit.tools).map((name) => [name, "own"]),
    ) as McpToolAccess.Walls<Tools>,
    build,
  );
