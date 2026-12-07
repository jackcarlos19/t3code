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
import { isProjectWalled } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as PullRequests from "../pullRequest/PullRequestService.ts";
import { WalledAgent } from "./WalledAgent.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import { candidateThreadIds, readableDelegatedTaskId, unavailable } from "./threadAccess.ts";

/**
 * How far one tool call reaches past its calling thread. Every MCP tool states its reach in its
 * toolkit's walls table (`McpToolAccess.toLayer`), and `McpToolAccess` checks it on every call.
 * Thread and project ids in the call's parameters are checked whatever the reach says. A tool
 * that resolves a URL, repository or retry key checks the resulting owner.
 */
export type Reach =
  /** The calling thread, its own project, or nothing that belongs to a project. */
  | "own"
  /** Queues a plain message: it may also reach the hub project's threads. */
  | "message"
  /** Past any one project: every project, what all projects share, or another machine. */
  | "beyond"
  /** Work the call names but T3 Code cannot place in a project, such as a deleted task. */
  | "unknown"
  /** Threads or projects the parameters do not name, such as a scheduled task's project. */
  | Targets;

export interface Targets {
  readonly projects?: ReadonlyArray<ProjectId>;
  readonly threads?: ReadonlyArray<ThreadId>;
}

/** Work started on another environment, such as a delegated target there, leaves the project. */
export const elsewhere = (
  scope: Pick<McpInvocationContext.McpInvocationScope, "environmentId">,
  environmentIds: ReadonlyArray<EnvironmentId | undefined>,
): Reach =>
  environmentIds.some((id) => id !== undefined && id !== scope.environmentId) ? "beyond" : "own";

/**
 * True while a handler runs a walled agent's message into the hub: it must queue the message
 * behind the hub's work and return nothing about the hub's thread.
 */
export const HubMessage = Context.Reference<boolean>("t3/mcp/McpWall/HubMessage", {
  defaultValue: () => false,
});

/** A scheduled task reaches the project it runs in. `missing` is the reach of a task not there. */
export const scheduledTaskReach = (
  scheduledTasks: Pick<ScheduledTasks.ScheduledTaskService["Service"], "list">,
  scheduledTaskId: ScheduledTaskId,
  missing: Reach = "unknown",
) =>
  scheduledTasks.list().pipe(
    Effect.map(({ tasks }): Reach => {
      const task = tasks.find((candidate) => candidate.id === scheduledTaskId);
      return task === undefined
        ? missing
        : { projects: [task.projectId], threads: task.threadId == null ? [] : [task.threadId] };
    }),
    Effect.mapError(unavailable),
  );

const hasAnyWall = (settings: ServerSettings) =>
  settings.agentWall ||
  Object.values(settings.projectSettingsOverrides).some((entry) => entry.agentWall === true);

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

const reportInstead = (hubProjectId: ProjectId | null) =>
  hubProjectId === null
    ? "No hub project is set, so ask the user to do this."
    : "To reach other work, report to the hub project: send one of its threads a message with `t3_thread_send`.";

type Refusal = "beyond" | "other-project" | "hub-read" | "unknown" | "caller-gone";

const refusalMessage = (tool: string, hubProjectId: ProjectId | null, reason: Refusal) => {
  switch (reason) {
    case "caller-gone":
      return "This thread or its project was deleted, so T3 Code cannot tell which project wall applies. Its agents can no longer use T3 Code's tools.";
    case "hub-read":
      return `This project is walled. \`${tool}\` cannot read or change a thread in the hub project: walled agents may only queue plain messages to the hub's threads, by full thread id, with \`t3_thread_send\` and no \`steer\` or \`restart\` mode, \`freshContext\` or \`outputSchema\`.`;
    case "unknown":
      return `This project is walled: its agents see and act only on its own threads. \`${tool}\` names something T3 Code cannot find in this project, such as a deleted thread or a link. Pass the full id of one of this project's threads. ${reportInstead(hubProjectId)}`;
    default:
      return `This project is walled: its agents see and act only on its own threads. \`${tool}\` reaches ${
        reason === "beyond" ? "past this project" : "another project"
      }. ${reportInstead(hubProjectId)}`;
  }
};

export class McpWall extends Context.Service<
  McpWall,
  {
    /**
     * Refuses a call from an agent in a walled project that reaches past it, and shows the
     * refusal in the calling thread. Unwalled callers and clients outside a thread pass without
     * `reach` running, so a lookup it needs costs nothing outside a wall. Anything the wall
     * cannot place is refused. Walled handlers receive the same project scope as their lookup.
     */
    readonly check: (
      scope: McpInvocationContext.McpInvocationScope,
      tool: string,
      reach: Effect.Effect<Reach, OrchestratorMcpFailure>,
      params: unknown,
    ) => Effect.Effect<
      | { readonly agent: NonNullable<typeof WalledAgent.Service>; readonly toHub: boolean }
      | undefined,
      OrchestratorMcpFailure
    >;
  }
>()("t3/mcp/McpWall") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettingsService.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const pullRequests = yield* PullRequests.PullRequestService;
  const ids = yield* IdAllocator.IdAllocatorV2;

  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));

  /**
   * The live threads an id can name, as the handler finds them: the id itself, or when it names
   * no thread, the threads its handler would suggest for it, such as a link's.
   */
  const placeThread = Effect.fn("McpWall.placeThread")(function* (
    threadId: ThreadId,
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    const readable = readableDelegatedTaskId(threadId);
    for (const id of readable === null ? [threadId] : [threadId, readable]) {
      const shell = yield* shellOf(id);
      if (shell !== null) return { shells: shell.deletedAt === null ? [shell] : [], exact: true };
    }
    const named = yield* Effect.forEach(candidateThreadIds(threadId, scope.environmentId), shellOf);
    return {
      shells: named.filter(
        (shell): shell is NonNullable<typeof shell> => shell !== null && shell.deletedAt === null,
      ),
      exact: false,
    };
  });

  // One notice per refused target in a run: an agent retrying a call updates it rather than adding more.
  const showRefusal = Effect.fn("McpWall.showRefusal")(
    function* (threadId: ThreadId, tool: string, signal: string, message: string) {
      const records = yield* projections.getThreadRecords(threadId, ["runs"]);
      const run = records.runs.findLast(
        (candidate) =>
          (candidate.status === "running" || candidate.status === "waiting") &&
          candidate.providerThreadId !== null,
      );
      if (run === undefined) return;
      const now = yield* DateTime.now;
      const commandId = CommandId.make(`command:project-wall:${run.id}:${signal}`);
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
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal: `project-wall:${signal}` }),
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
    if (scope.thread === undefined) return undefined;
    const callerThreadId = scope.thread.threadId;
    const settings = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
    if (!hasAnyWall(settings)) return undefined;
    const hubProjectId = settings.agentWallHubProjectId;

    const refuse = Effect.fn("McpWall.refuse")(function* (reason: Refusal, target?: ProjectId) {
      const message = refusalMessage(tool, hubProjectId, reason);
      yield* Effect.logInfo("mcp.project-wall.refused", {
        tool,
        reason,
        threadId: callerThreadId,
        ...(target === undefined ? {} : { targetProjectId: target }),
      });
      if (reason !== "caller-gone") {
        yield* showRefusal(callerThreadId, tool, `${tool}:${reason}:${target ?? ""}`, message);
      }
      return yield* new OrchestratorMcpFailure({ code: "capability_denied", message });
    });

    const caller = yield* shellOf(callerThreadId);
    // Deleting a project also clears its wall, so a caller without a live project stays walled in.
    const project =
      caller === null || caller.deletedAt !== null
        ? Option.none()
        : yield* projects.getShell(caller.projectId).pipe(Effect.mapError(unavailable));
    if (caller === null || Option.isNone(project)) return yield* refuse("caller-gone");
    const own = caller.projectId;
    if (!isProjectWalled(settings, own)) return undefined;

    const checkouts = yield* Effect.cached(
      Effect.suspend(() => pullRequests.projectCheckouts(own)).pipe(Effect.option),
    );
    const ownsThread = (id: ThreadId) =>
      id === callerThreadId
        ? Effect.succeed(true)
        : shellOf(id).pipe(
            Effect.map(
              (shell) => shell !== null && shell.deletedAt === null && shell.projectId === own,
            ),
          );
    const agent: NonNullable<typeof WalledAgent.Service> = {
      environmentId: scope.environmentId,
      ownsThread,
      projectId: own,
      refuse: refuse("unknown"),
      checkout: (key) =>
        checkouts.pipe(Effect.map((find) => (Option.isSome(find) ? find.value(key) : undefined))),
      checkThread: (id) =>
        ownsThread(id).pipe(
          Effect.flatMap((allowed) => (allowed ? Effect.void : refuse("unknown"))),
        ),
    };
    const named = namedTargets(params);
    const reach = yield* toolReach.pipe(Effect.provideService(WalledAgent, agent));
    if (reach === "beyond" || reach === "unknown") return yield* refuse(reach);
    const extra = typeof reach === "object" ? reach : {};
    for (const projectId of [...named.projects, ...(extra.projects ?? [])]) {
      if (projectId === own) continue;
      return yield* refuse(projectId === hubProjectId ? "hub-read" : "other-project", projectId);
    }
    let toHub = false;
    for (const threadId of [...named.threads, ...(extra.threads ?? [])]) {
      if (threadId === callerThreadId) continue;
      const { shells, exact } = yield* placeThread(threadId, scope);
      if (shells.length === 0) return yield* refuse("unknown");
      for (const target of shells) {
        if (target.projectId === own) continue;
        const hub = target.projectId === hubProjectId;
        if (hub && exact && reach === "message") {
          toHub = true;
          continue;
        }
        return yield* refuse(hub ? "hub-read" : "other-project", target.projectId);
      }
    }
    return { agent, toHub };
  });

  return McpWall.of({ check });
});

export const layer = Layer.effect(McpWall, make);
