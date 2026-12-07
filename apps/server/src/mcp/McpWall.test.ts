import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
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
const projectOf: Record<string, ProjectId> = {
  [agentA]: projectA,
  [otherA]: projectA,
  [coordinatorB]: projectB,
  [hubThread]: hub,
};

const walled = {
  agentWallHubProjectId: hub,
  projectSettingsOverrides: {
    [projectA]: { agentWall: true },
    [projectB]: { agentWall: true },
  },
};

const scopeOf = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:wall"),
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
const makeWorld = (settings: Parameters<typeof ServerSettings.layerTest>[0]) => {
  const reached: Array<string> = [];
  const notices: Array<{ threadId: string; message: string }> = [];
  const reach = (name: string) => () =>
    Effect.sync(() => reached.push(name)).pipe(
      Effect.andThen(
        Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message: "Reached." })),
      ),
    );
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(
        projectOf[threadId] === undefined
          ? null
          : { ...liveThreadShell(threadId), projectId: projectOf[threadId] },
      ),
  });
  const wallLayer = McpWall.layer.pipe(
    Layer.provide(ServerSettings.layerTest(settings)),
    Layer.provide(threads),
    Layer.provide(IdAllocator.layer),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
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
                notices.push({ threadId: event.threadId, message: event.payload.message });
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
          sendToThread: reach("t3_thread_send"),
          interruptThread: reach("t3_thread_interrupt"),
          delegateTask: reach("delegate_task"),
          createThreads: reach("create_threads"),
          scheduleTask: reach("schedule_task"),
          deleteScheduledTask: reach("delete_scheduled_task"),
        }),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [{ id: taskInB, projectId: projectB }] } as never),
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
  return { reached, notices, layer, wallLayer, threads };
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
        { threadId: agentA, message: expect.stringContaining("This project is walled") },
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

it.effect("lets a walled agent message the hub but not read or steer it", () => {
  const world = makeWorld(walled);
  return Effect.gen(function* () {
    yield* call(agentA, "t3_thread_send", { threadId: hubThread, message: "done" });
    const read = yield* call(agentA, "t3_thread_read", { threadId: hubThread });
    const steer = yield* call(agentA, "t3_thread_interrupt", { threadId: hubThread });
    expect(read).toContain("may only send the hub's threads messages");
    expect(steer).toContain("may only send the hub's threads messages");
    expect(world.reached).toEqual(["t3_thread_send"]);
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
      ),
    ),
  );
});
