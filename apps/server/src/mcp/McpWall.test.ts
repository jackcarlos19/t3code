import * as WallPullRequests from "../pullRequest/PullRequestService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  NodeId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as McpWall from "./McpWall.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";

const projectA = ProjectId.make("project:walled-a");
const projectB = ProjectId.make("project:walled-b");
const hub = ProjectId.make("project:hub");
const agentA = ThreadId.make("thread:a-agent");
const otherA = ThreadId.make("thread:a-other");
const coordinatorB = ThreadId.make("thread:b-coordinator");
const hubThread = ThreadId.make("thread:hub");
const taskInB = ScheduledTaskId.make("scheduled:b");
const environmentId = EnvironmentId.make("environment:wall");
// What agent A's earlier `schedule_task` and `create_threads` with this key wrote, since moved to B.
const replayKey = "replayed";
const replayedTaskInB = ScheduledTasks.scheduledTaskIdForCommand(
  CommandId.make(`command:mcp:session%3A${encodeURIComponent(agentA)}:schedule-task:${replayKey}`),
);
const replayedThreadInB = ThreadId.make(
  `thread:mcp:session%3A${encodeURIComponent(agentA)}:${replayKey}:0`,
);
const projectOf: Record<string, ProjectId> = {
  [agentA]: projectA,
  [otherA]: projectA,
  [coordinatorB]: projectB,
  [hubThread]: hub,
  [replayedThreadInB]: projectB,
};

const walled = {
  agentWallHubProjectId: hub,
  projectSettingsOverrides: {
    [projectA]: { agentWall: true },
    [projectB]: { agentWall: true },
  },
};

const scopeOf = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `session:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `session:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "wall-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "wall-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/** Each test's record of which handlers a call reached and which notices the wall wrote. */
const makeWorld = (
  settings: Parameters<typeof ServerSettings.layerTest>[0],
  gone: {
    readonly threads?: ReadonlyArray<ThreadId>;
    readonly projects?: ReadonlyArray<ProjectId>;
  } = {},
) => {
  const reached: Array<string> = [];
  const notices: Array<{ threadId: string; message: string; id: string }> = [];
  const sent: Array<Record<string, unknown>> = [];
  const reach = (name: string) => () =>
    Effect.sync(() => reached.push(name)).pipe(
      Effect.andThen(
        Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message: "Reached." })),
      ),
    );
  // As in the projection store: a deleted thread has no shell but keeps its record.
  const deleted = (threadId: ThreadId) => gone.threads?.includes(threadId) === true;
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(
        projectOf[threadId] === undefined || deleted(threadId)
          ? null
          : { ...liveThreadShell(threadId), projectId: projectOf[threadId] },
      ),
  });
  const projects = Layer.mock(ProjectStore.ProjectStoreV2)({
    getShell: (projectId) =>
      Effect.succeed(
        gone.projects?.includes(projectId)
          ? Option.none()
          : Option.some({ id: projectId } as never),
      ),
  });
  const wallLayer = McpWall.layer.pipe(
    Layer.provide(Layer.mock(WallPullRequests.PullRequestService)({})),
    Layer.provide(ServerSettings.layerTest(settings)),
    Layer.provide(threads),
    Layer.provide(projects),
    Layer.provide(IdAllocator.layer),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: (threadId) =>
          Effect.succeed(
            projectOf[threadId] === undefined
              ? null
              : ({
                  id: threadId,
                  projectId: projectOf[threadId],
                  deletedAt: deleted(threadId)
                    ? DateTime.makeUnsafe("2026-12-07T00:00:00.000Z")
                    : null,
                } as never),
          ),
        getThreadRecords: () =>
          Effect.succeed({
            runs: [
              {
                id: RunId.make("run:wall"),
                status: "running",
                providerThreadId: "provider-thread",
                rootNodeId: null,
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
            ],
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(EventSink.EventSinkV2)({
        write: ({ events }) =>
          Effect.sync(() => {
            for (const event of events) {
              if (event.type === "turn-item.updated" && event.payload.type === "system_notice") {
                notices.push({
                  threadId: event.threadId,
                  message: event.payload.message,
                  id: event.payload.id,
                });
              }
            }
            return [] as never;
          }),
      }),
    ),
  );
  const layer = McpHttpServer.toolkitRegistration(
    OrchestratorToolkit,
    OrchestratorHandlers.layer,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(wallLayer),
    Layer.provide(threads),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
          listThreads: reach("t3_thread_list"),
          readThread: reach("t3_thread_read"),
          sendToThread: (_scope, input) =>
            Effect.sync(() => {
              reached.push("t3_thread_send");
              sent.push({ ...input });
              return {
                threadId: input.threadId,
                link: formatThreadLink({ environmentId, threadId: input.threadId }, "Hub plans"),
                messageId: "message:sent" as never,
                runId: RunId.make("run:sent"),
                taskId: NodeId.make("node:hub-task"),
                status: "queued" as const,
                delivery: "queued" as const,
              };
            }),
          interruptThread: reach("t3_thread_interrupt"),
          delegateTask: reach("delegate_task"),
          createThreads: reach("create_threads"),
          scheduleTask: reach("schedule_task"),
          deleteScheduledTask: reach("delete_scheduled_task"),
        }),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({
          list: () =>
            Effect.succeed({
              tasks: [
                { id: taskInB, projectId: projectB },
                { id: replayedTaskInB, projectId: projectB },
              ],
            } as never),
        }),
        Layer.mock(ThreadMetadataMcpService.ThreadMetadataMcpService)({}),
        Layer.mock(PeerForwarding.PeerForwarding)({}),
        Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
        Layer.mock(PeerLinks.PeerLinks)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ThreadHandoff.ThreadHandoff)({}),
        NodeCrypto.layer,
      ),
    ),
  );
  return { reached, notices, sent, layer, wallLayer, threads, projects };
};

const call = (caller: ThreadId, name: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const text = result.content[0];
    return text?.type === "text" ? String(text.text) : "";
  });

const schedule = { type: "interval", everyMs: 3_600_000 };

it.effect(
  "refuses the 2026-12-07 case: a walled agent messaging another project's coordinator",
  () => {
    const world = makeWorld(walled);
    return Effect.gen(function* () {
      const refused = yield* call(agentA, "t3_thread_send", {
        threadId: coordinatorB,
        message: "status update",
      });
      expect(refused).toContain("This project is walled");
      expect(refused).toContain("report to the hub project");
      expect(world.reached).toEqual([]);
      expect(world.notices).toEqual([
        {
          threadId: agentA,
          message: expect.stringContaining("This project is walled"),
          id: expect.any(String),
        },
      ]);
    }).pipe(Effect.provide(world.layer));
  },
);

it.effect(
  "keeps a walled agent from listing, reading, steering, delegating or scheduling outside",
  () => {
    const world = makeWorld(walled);
    return Effect.gen(function* () {
      const refusals = [
        yield* call(agentA, "t3_thread_list", { allProjects: true }),
        yield* call(agentA, "t3_thread_list", { projectId: projectB }),
        yield* call(agentA, "t3_thread_read", { threadId: coordinatorB }),
        yield* call(agentA, "t3_thread_interrupt", { threadId: coordinatorB }),
        yield* call(agentA, "delegate_task", { task: "work", target: { projectId: projectB } }),
        yield* call(agentA, "create_threads", { threads: [{ target: { projectId: projectB } }] }),
        yield* call(agentA, "schedule_task", { projectId: projectB, prompt: "go", schedule }),
        yield* call(agentA, "delete_scheduled_task", { scheduledTaskId: taskInB }),
      ];
      for (const refusal of refusals) expect(refusal).toContain("This project is walled");
      expect(world.reached).toEqual([]);
    }).pipe(Effect.provide(world.layer));
  },
);

it.effect("lets a walled agent do everything inside its own project", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    yield* call(agentA, "t3_thread_list", {});
    yield* call(agentA, "t3_thread_list", { projectId: projectA });
    yield* call(agentA, "t3_thread_read", { threadId: otherA });
    yield* call(agentA, "t3_thread_send", { threadId: otherA, message: "hi" });
    yield* call(agentA, "t3_thread_interrupt", { threadId: otherA });
    yield* call(agentA, "delegate_task", { task: "work" });
    yield* call(agentA, "schedule_task", { prompt: "go", schedule });
    expect(world.reached).toEqual([
      "t3_thread_list",
      "t3_thread_list",
      "t3_thread_read",
      "t3_thread_send",
      "t3_thread_interrupt",
      "delegate_task",
      "schedule_task",
    ]);
    expect(world.notices).toEqual([]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("lets a walled agent queue a plain message to the hub, and nothing more", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    const sent = yield* call(agentA, "t3_thread_send", { threadId: hubThread, message: "done" });
    const refusals = [
      yield* call(agentA, "t3_thread_read", { threadId: hubThread }),
      yield* call(agentA, "t3_thread_interrupt", { threadId: hubThread }),
      yield* call(agentA, "t3_thread_send", { threadId: hubThread, message: "now", mode: "steer" }),
      yield* call(agentA, "t3_thread_send", {
        threadId: hubThread,
        message: "again",
        mode: "restart",
      }),
      yield* call(agentA, "t3_thread_send", {
        threadId: hubThread,
        message: "forget",
        freshContext: true,
      }),
      yield* call(agentA, "t3_thread_send", {
        threadId: hubThread,
        message: "answer",
        outputSchema: { type: "object" },
      }),
      yield* call(agentA, "t3_thread_send", {
        threadId: formatThreadLink({ environmentId, threadId: hubThread }),
        message: "by link",
      }),
    ];
    expect(world.reached).toEqual(["t3_thread_send"]);
    expect(world.sent).toEqual([expect.objectContaining({ threadId: hubThread, mode: "queue" })]);
    for (const refusal of refusals) expect(refusal).toContain("plain messages to the hub");
    // Nothing about the hub thread comes back: no title, link or task.
    expect(sent).not.toContain("Hub plans");
    expect(sent).not.toContain("t3-thread:");
    expect(sent).not.toContain("node:hub-task");
  }).pipe(Effect.provide(world.layer));
});

it.effect("keeps a walled agent's own sends as they were asked", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    const sent = yield* call(agentA, "t3_thread_send", {
      threadId: otherA,
      message: "now",
      mode: "steer",
    });
    expect(world.sent).toEqual([expect.objectContaining({ threadId: otherA, mode: "steer" })]);
    expect(sent).toContain("Hub plans");
  }).pipe(Effect.provide(world.layer));
});

it.effect("refuses a walled agent whose own thread is deleted or unknown", () => {
  const deleted = makeWorld(walled, { threads: [agentA] });
  const unknown = makeWorld(walled);
  return Effect.gen(function* () {
    const refusals = [
      yield* call(agentA, "t3_thread_read", { threadId: coordinatorB }).pipe(
        Effect.provide(deleted.layer),
      ),
      yield* call(agentA, "t3_thread_list", { allProjects: true }).pipe(
        Effect.provide(deleted.layer),
      ),
      yield* call(ThreadId.make("thread:gone"), "t3_thread_read", {
        threadId: coordinatorB,
      }).pipe(Effect.provide(unknown.layer)),
    ];
    for (const refusal of refusals) expect(refusal).toContain("was deleted");
    expect(deleted.reached).toEqual([]);
    expect(unknown.reached).toEqual([]);
  });
});

it.effect("refuses a walled agent whose project was deleted with its own wall", () => {
  // Deleting project A also cleared its override, so only B is walled now.
  const world = makeWorld(
    { agentWallHubProjectId: hub, projectSettingsOverrides: { [projectB]: { agentWall: true } } },
    { projects: [projectA] },
  );
  return Effect.gen(function* () {
    const refused = yield* call(agentA, "t3_thread_read", { threadId: coordinatorB });
    expect(refused).toContain("was deleted");
    expect(world.reached).toEqual([]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("refuses ids a walled agent cannot place in its project", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    const refusals = [
      yield* call(agentA, "t3_thread_read", { threadId: ThreadId.make("thread:nowhere") }),
      yield* call(agentA, "t3_thread_read", {
        threadId: formatThreadLink({ environmentId, threadId: coordinatorB }),
      }),
      yield* call(agentA, "t3_thread_send", {
        threadId: `thread_${coordinatorB}`,
        message: "hi",
      }),
    ];
    for (const refusal of refusals) expect(refusal).toContain("This project is walled");
    expect(world.reached).toEqual([]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("keeps a deleted thread in the project it was in", () => {
  const world = makeWorld(walled, { threads: [otherA, coordinatorB, hubThread] });
  return Effect.gen(function* () {
    // Its own deleted thread passes the wall: what is left of it is the handler's to answer.
    yield* call(agentA, "t3_thread_read", { threadId: otherA });
    const refused = yield* call(agentA, "t3_thread_read", { threadId: coordinatorB });
    const toDeletedHub = yield* call(agentA, "t3_thread_send", {
      threadId: hubThread,
      message: "done",
    });
    expect(world.reached).toEqual(["t3_thread_read"]);
    expect(world.sent).toEqual([]);
    expect(refused).toContain("reaches another project");
    expect(toDeletedHub).toContain("cannot find in this project");
  }).pipe(Effect.provide(world.layer));
});

it.effect("lets a walled agent name its own threads by link", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    yield* call(agentA, "t3_thread_read", {
      threadId: formatThreadLink({ environmentId, threadId: otherA }),
    });
    yield* call(agentA, "t3_thread_read", { threadId: `thread_${otherA}` });
    expect(world.reached).toEqual(["t3_thread_read", "t3_thread_read"]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("refuses a retry key that names work since moved to another project", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    const refusals = [
      yield* call(agentA, "schedule_task", { clientRequestId: replayKey, prompt: "go", schedule }),
      yield* call(agentA, "create_threads", { clientRequestId: replayKey, threads: [{}] }),
    ];
    for (const refusal of refusals) expect(refusal).toContain("This project is walled");
    yield* call(agentA, "schedule_task", { clientRequestId: "fresh", prompt: "go", schedule });
    yield* call(agentA, "create_threads", { clientRequestId: "fresh", threads: [{}] });
    expect(world.reached).toEqual(["schedule_task", "create_threads"]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("shows each refused target as its own notice, and a retry as the same one", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    yield* call(agentA, "t3_thread_read", { threadId: coordinatorB });
    yield* call(agentA, "t3_thread_read", { threadId: hubThread });
    yield* call(agentA, "t3_thread_read", { threadId: coordinatorB });
    const shown = new Map(world.notices.map((notice) => [notice.id, notice.message]));
    expect([...shown.values()]).toEqual([
      expect.stringContaining("reaches another project"),
      expect.stringContaining("hub project"),
    ]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("lets a hub agent read and message every walled project", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    yield* call(hubThread, "t3_thread_list", { allProjects: true });
    yield* call(hubThread, "t3_thread_read", { threadId: agentA });
    yield* call(hubThread, "t3_thread_read", { threadId: coordinatorB });
    yield* call(hubThread, "t3_thread_send", { threadId: agentA, message: "go" });
    yield* call(hubThread, "t3_thread_send", { threadId: coordinatorB, message: "go" });
    expect(world.reached).toHaveLength(5);
    expect(world.notices).toEqual([]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("changes nothing while no project is walled", () => {
  const world = makeWorld({});
  return Effect.gen(function* () {
    yield* call(agentA, "t3_thread_read", { threadId: coordinatorB });
    yield* call(agentA, "t3_thread_send", { threadId: coordinatorB, message: "hi" });
    yield* call(agentA, "t3_thread_list", { allProjects: true });
    expect(world.reached).toEqual(["t3_thread_read", "t3_thread_send", "t3_thread_list"]);
  }).pipe(Effect.provide(world.layer));
});

it.effect("walls every project from the environment default, except the hub", () => {
  const world = makeWorld({ agentWall: true, agentWallHubProjectId: hub });
  return Effect.gen(function* () {
    const refused = yield* call(agentA, "t3_thread_read", { threadId: coordinatorB });
    yield* call(hubThread, "t3_thread_read", { threadId: coordinatorB });
    expect(refused).toContain("This project is walled");
    expect(world.reached).toEqual(["t3_thread_read"]);
  }).pipe(Effect.provide(world.layer));
});

const Probe = Toolkit.make(
  Tool.make("probe", {
    success: Schema.Struct({ ran: Schema.Boolean }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
);

it.effect("refuses a walled agent any tool registered without a wall", () => {
  const world = makeWorld(walled);
  let ran = 0;
  const unwalled = McpToolAccess.toLayer(
    Probe, // What a cast past the required table would leave.
    {} as McpToolAccess.Walls<typeof Probe.tools>,
    { probe: McpToolAccess.reads(() => Effect.sync(() => ran++).pipe(Effect.as({ ran: true }))) },
  );
  return Effect.gen(function* () {
    const refused = yield* call(agentA, "probe", {});
    expect(refused).toContain("This project is walled");
    expect(ran).toBe(0);
  }).pipe(
    Effect.provide(
      McpHttpServer.toolkitRegistration(Probe, unwalled).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(world.wallLayer),
        Layer.provide(world.threads),
        Layer.provide(world.projects),
      ),
    ),
  );
});
