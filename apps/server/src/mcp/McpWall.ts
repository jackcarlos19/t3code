import {
  CommandId,
  type EnvironmentId,
  OrchestratorMcpFailure,
  type ProjectId,
  type ScheduledTaskId,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { readableDelegatedTaskId, unavailable } from "./threadAccess.ts";

/**
 * How far one tool call reaches past its calling thread. Every MCP tool states its reach in its
 * toolkit's walls table (`McpToolAccess.toLayer`), and `McpToolAccess` checks it on every call.
 * Thread and project ids in the call's parameters are checked whatever the reach says.
 */
export type Reach =
  /** The calling thread, its own project, or nothing that belongs to a project. */
  | "own"
  /** Sends a thread a message: it may also reach the hub project's threads. */
  | "message"
  /** Past any one project: every project, what all projects share, or another machine. */
  | "beyond"
  /** Threads or projects the parameters do not name, such as a scheduled task's project. */
  | Targets;

export interface Targets {
  readonly projects?: ReadonlyArray<ProjectId>;
  readonly threads?: ReadonlyArray<ThreadId>;
}

/** A caller whose project is walled: it reaches only its own project, and messages the hub. */
export interface Confinement {
  readonly projectId: ProjectId;
  readonly hubProjectId: ProjectId | null;
}

/** Work started on another environment, such as a delegated target there, leaves the project. */
export const elsewhere = (
  scope: Pick<McpInvocationContext.McpInvocationScope, "environmentId">,
  environmentIds: ReadonlyArray<EnvironmentId | undefined>,
): Reach =>
  environmentIds.some((id) => id !== undefined && id !== scope.environmentId) ? "beyond" : "own";

/** A scheduled task reaches the project it runs in; an unknown id reaches nothing. */
export const scheduledTaskReach = (
  scheduledTasks: Pick<ScheduledTasks.ScheduledTaskService["Service"], "list">,
  scheduledTaskId: ScheduledTaskId,
) =>
  scheduledTasks.list().pipe(
    Effect.map(({ tasks }): Reach => {
      const task = tasks.find((candidate) => candidate.id === scheduledTaskId);
      return task === undefined ? "own" : { projects: [task.projectId] };
    }),
    Effect.mapError(unavailable),
  );

const hasAnyWall = (settings: ServerSettings) =>
  settings.agentWall ||
  Object.values(settings.projectSettingsOverrides).some((entry) => entry.agentWall === true);

const confinementOf = (settings: ServerSettings, projectId: ProjectId): Confinement | undefined =>
  projectId !== settings.agentWallHubProjectId &&
  resolveProjectSettings(settings, projectId).settings.agentWall
    ? { projectId, hubProjectId: settings.agentWallHubProjectId }
    : undefined;

const THREAD_KEYS = new Set(["threadId", "targetThreadId"]);

/** Every thread and project id a call's parameters name, at any depth. */
const namedTargets = (params: unknown) => {
  const projects: Array<ProjectId> = [];
  const threads: Array<ThreadId> = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!Predicate.isObject(value)) return;
    for (const [key, field] of Object.entries(value)) {
      if (typeof field === "string" && key === "projectId") projects.push(field as ProjectId);
      else if (typeof field === "string" && THREAD_KEYS.has(key)) threads.push(field as ThreadId);
      else visit(field);
    }
  };
  visit(params);
  return { projects, threads };
};

const reportInstead = (confinement: Confinement) =>
  confinement.hubProjectId === null
    ? "No hub project is set, so ask the user to do this."
    : "To reach other work, report to the hub project: send one of its threads a message with `t3_thread_send`.";

const refusalMessage = (
  tool: string,
  confinement: Confinement,
  reason: "beyond" | "other-project" | "hub-read",
) =>
  reason === "hub-read"
    ? `This project is walled. \`${tool}\` cannot read or change a thread in the hub project: walled agents may only send the hub's threads messages, with \`t3_thread_send\`.`
    : `This project is walled: its agents see and act only on its own threads. \`${tool}\` reaches ${
        reason === "beyond" ? "past this project" : "another project"
      }. ${reportInstead(confinement)}`;

export class McpWall extends Context.Service<
  McpWall,
  {
    /**
     * Refuses a call from an agent in a walled project that reaches past it, and shows the
     * refusal in the calling thread. Unwalled callers and clients outside a thread pass without
     * `reach` running, so a lookup it needs costs nothing outside a wall.
     */
    readonly check: (
      scope: McpInvocationContext.McpInvocationScope,
      tool: string,
      reach: Effect.Effect<Reach, OrchestratorMcpFailure>,
      params: unknown,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
  }
>()("t3/mcp/McpWall") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;

  const shellOf = Effect.fn("McpWall.shellOf")(function* (threadId: ThreadId) {
    const exact = yield* threads.getThreadShell(threadId);
    const candidate = exact === null ? readableDelegatedTaskId(threadId) : null;
    const shell = candidate === null ? exact : yield* threads.getThreadShell(candidate);
    return shell === null || shell.deletedAt !== null ? null : shell;
  }, Effect.mapError(unavailable));

  // One notice per tool per run: an agent retrying a refused call updates it rather than adding more.
  const showRefusal = Effect.fn("McpWall.showRefusal")(
    function* (threadId: ThreadId, tool: string, message: string) {
      const records = yield* projections.getThreadRecords(threadId, ["runs"]);
      const run = records.runs.findLast(
        (candidate) =>
          (candidate.status === "running" || candidate.status === "waiting") &&
          candidate.providerThreadId !== null,
      );
      if (run === undefined) return;
      const now = yield* DateTime.now;
      const commandId = CommandId.make(`command:project-wall:${run.id}:${tool}`);
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId, commandId }),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal: `project-wall:${tool}` }),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title: `Project wall stopped ${tool}`,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "warning",
              message,
            },
          },
        ],
      });
    },
    (effect, threadId: ThreadId, tool: string) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("mcp.project-wall.notice-failed", {
            threadId,
            tool,
            cause: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
          }),
        ),
      ),
  );

  const check = Effect.fn("McpWall.check")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    tool: string,
    toolReach: Effect.Effect<Reach, OrchestratorMcpFailure>,
    params: unknown,
  ) {
    if (scope.thread === undefined) return;
    const callerThreadId = scope.thread.threadId;
    const settings = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
    if (!hasAnyWall(settings)) return;
    const caller = yield* shellOf(callerThreadId);
    // The handler refuses a caller whose thread is gone; there is no project to wall it in.
    if (caller === null) return;
    const confinement = confinementOf(settings, caller.projectId);
    if (confinement === undefined) return;

    const refuse = Effect.fn("McpWall.refuse")(function* (
      reason: Parameters<typeof refusalMessage>[2],
      target?: ProjectId,
    ) {
      const message = refusalMessage(tool, confinement, reason);
      yield* Effect.logInfo("mcp.project-wall.refused", {
        tool,
        reason,
        threadId: callerThreadId,
        projectId: confinement.projectId,
        ...(target === undefined ? {} : { targetProjectId: target }),
      });
      yield* showRefusal(callerThreadId, tool, message);
      return yield* new OrchestratorMcpFailure({ code: "capability_denied", message });
    });

    const reach = yield* toolReach;
    if (reach === "beyond") return yield* refuse("beyond");
    const named = namedTargets(params);
    const extra = typeof reach === "object" ? reach : {};
    for (const projectId of [...named.projects, ...(extra.projects ?? [])]) {
      if (projectId === confinement.projectId) continue;
      return yield* refuse(
        projectId === confinement.hubProjectId ? "hub-read" : "other-project",
        projectId,
      );
    }
    for (const threadId of [...named.threads, ...(extra.threads ?? [])]) {
      if (threadId === callerThreadId) continue;
      const target = yield* shellOf(threadId);
      // An unknown id reaches nothing here; the handler answers it as not found.
      if (target === null || target.projectId === confinement.projectId) continue;
      const hub = target.projectId === confinement.hubProjectId;
      if (hub && reach === "message") continue;
      return yield* refuse(hub ? "hub-read" : "other-project", target.projectId);
    }
  });

  return McpWall.of({ check });
});

export const layer = Layer.effect(McpWall, make);
