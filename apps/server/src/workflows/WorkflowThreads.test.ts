import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { type OrchestrationV2ThreadShell, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { StepReferences } from "./runReferences.ts";
import type { ReferenceInput } from "./WorkflowStore.ts";
import * as WorkflowThreads from "./WorkflowThreads.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const makeShell = (input: {
  readonly id: string;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly status: OrchestrationV2ThreadShell["status"];
  readonly activityRunStatus?: OrchestrationV2ThreadShell["activityRunStatus"];
  readonly updatedAt: string;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
}) =>
  ({
    id: ThreadId.make(input.id),
    projectId: input.projectId,
    title: input.title,
    status: input.status,
    activityRunStatus: input.activityRunStatus ?? null,
    pendingBackgroundTasks: [],
    updatedAt: DateTime.makeUnsafe(input.updatedAt),
    archivedAt: input.archivedAt ? DateTime.makeUnsafe(input.archivedAt) : null,
    deletedAt: input.deletedAt ? DateTime.makeUnsafe(input.deletedAt) : null,
  }) as unknown as OrchestrationV2ThreadShell & { readonly deletedAt: DateTime.Utc | null };

const makeHarness = () => {
  const shells = [
    makeShell({
      id: "thread-1",
      projectId: projectA,
      title: "Nightly Lint Sweep",
      status: "idle",
      updatedAt: "2026-05-01T10:00:00.000Z",
    }),
    makeShell({
      id: "thread-2",
      projectId: projectA,
      title: "Release Checklist",
      status: "completed",
      activityRunStatus: "running",
      updatedAt: "2026-05-01T11:00:00.000Z",
    }),
    makeShell({
      id: "thread-3",
      projectId: projectB,
      title: "Lint Followup",
      status: "completed",
      updatedAt: "2026-05-01T12:00:00.000Z",
    }),
    makeShell({
      id: "thread-archived",
      projectId: projectA,
      title: "Old Thread",
      status: "completed",
      updatedAt: "2026-05-01T08:00:00.000Z",
      archivedAt: "2026-05-01T09:00:00.000Z",
    }),
  ];
  const shellById = new Map(shells.map((shell) => [shell.id, shell] as const));
  const sends: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const receipts = new Map<string, ThreadManagement.ThreadManagementSendResult>();

  const layer = WorkflowThreads.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          listProjectThreads: ({ projectId }) =>
            Effect.succeed(
              shells
                .filter((shell) => shell.archivedAt === null && shell.deletedAt === null)
                .filter((shell) => projectId === undefined || shell.projectId === projectId)
                .toSorted(
                  (left, right) =>
                    DateTime.toEpochMillis(right.updatedAt) -
                    DateTime.toEpochMillis(left.updatedAt),
                )
                .map((shell) => ({
                  id: shell.id,
                  projectId: shell.projectId,
                  title: shell.title,
                  updatedAt: shell.updatedAt,
                })) as never,
            ),
          listActiveShellIndex: () =>
            Effect.succeed(
              shells
                .filter((shell) => shell.archivedAt === null)
                .map((shell) => ({
                  id: shell.id,
                  mayBeLive: shell.activityRunStatus != null,
                })) as never,
            ),
          getShellSnapshot: (options) =>
            Effect.succeed({
              threads: (options?.threadIds ?? []).flatMap((id) => {
                const found = shellById.get(id);
                return found === undefined ? [] : [found];
              }),
            } as never),
          getThreadShell: (threadId) => Effect.succeed((shellById.get(threadId) ?? null) as never),
          sendToThread: (input) =>
            Effect.sync(() => {
              const existing = receipts.get(input.commandId);
              if (existing !== undefined) return existing;
              sends.push(input);
              const result = {
                run: { id: RunId.make(`run-${sends.length}`) },
                delivery: "queued",
              } as unknown as ThreadManagement.ThreadManagementSendResult;
              receipts.set(input.commandId, result);
              return result;
            }),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getByWorkspaceRoot: (workspaceRoot) =>
            Effect.succeed(
              workspaceRoot === "/repos/alpha"
                ? Option.some({ id: projectA } as never)
                : Option.none(),
            ),
        }),
        NodeCrypto.layer,
      ),
    ),
  );

  return { layer, sends };
};

it.effect(
  "WorkflowThreads.list filters by project id or path, status, titleContains, and limit",
  () =>
    Effect.gen(function* () {
      const { layer } = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* WorkflowThreads.WorkflowThreads;

        const byPath = yield* threads.list({ project: "/repos/alpha" });
        assert.deepStrictEqual(
          byPath.map((entry) => [entry.id, entry.status]),
          [
            ["thread-2", "running"],
            ["thread-1", "idle"],
          ],
        );

        const byTitle = yield* threads.list({ titleContains: "lint" });
        assert.deepStrictEqual(
          byTitle.map((entry) => entry.id),
          ["thread-3", "thread-1"],
        );

        const byStatus = yield* threads.list({ status: ["idle", "completed"] });
        assert.deepStrictEqual(
          byStatus.map((entry) => [entry.id, entry.projectId, entry.lastActivityAt]),
          [
            ["thread-3", "project-b", "2026-05-01T12:00:00.000Z"],
            ["thread-1", "project-a", "2026-05-01T10:00:00.000Z"],
          ],
        );

        const liveOnly = yield* threads.list({ status: "running", limit: 1 });
        assert.deepStrictEqual(
          liveOnly.map((entry) => entry.id),
          ["thread-2"],
        );

        const missingProject = yield* Effect.exit(threads.list({ project: "/repos/missing" }));
        assert.isTrue(Exit.isFailure(missingProject));
        if (Exit.isFailure(missingProject)) {
          assert.include(
            String(missingProject.cause),
            "No project is registered at /repos/missing.",
          );
        }
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "WorkflowThreads.send derives stable ids per (thread, key), validates target, and notes references",
  () =>
    Effect.gen(function* () {
      const { layer, sends } = makeHarness();
      const noted: Array<ReferenceInput> = [];
      const inStep = Context.make(StepReferences, {
        note: (reference) => Effect.sync(() => void noted.push(reference)),
      });

      yield* Effect.gen(function* () {
        const threads = yield* WorkflowThreads.WorkflowThreads;

        const first = yield* threads.send({
          thread: "thread-1",
          text: "Continue the sweep.",
          key: "wake-2026-05-01",
          project: "/repos/alpha",
        });
        const replay = yield* threads.send({
          thread: { id: "thread-1" },
          text: "Continue the sweep.",
          key: "wake-2026-05-01",
        });
        const otherThreadSameKey = yield* threads.send({
          thread: "thread-3",
          text: "Continue here too.",
          key: "wake-2026-05-01",
        });

        assert.equal(sends.length, 2);
        assert.equal(first.messageId, replay.messageId);
        assert.equal(first.runId, replay.runId);
        assert.notEqual(first.messageId, otherThreadSameKey.messageId);
        assert.equal(sends[0]?.mode, "queue");
        assert.equal(sends[0]?.createdBy, "system");
        assert.equal(sends[0]?.creationSource, "server");
        assert.equal(noted[0]?.kind, "thread");
        assert.equal(noted[0]?.key, "thread-1");

        const missing = yield* Effect.exit(
          threads.send({ thread: "thread-missing", text: "Hi", key: "k1" }),
        );
        assert.isTrue(Exit.isFailure(missing));
        if (Exit.isFailure(missing)) {
          assert.include(String(missing.cause), "Thread thread-missing was not found.");
        }

        const archived = yield* Effect.exit(
          threads.send({ thread: "thread-archived", text: "Hi", key: "k2" }),
        );
        assert.isTrue(Exit.isFailure(archived));
        if (Exit.isFailure(archived)) {
          assert.include(String(archived.cause), "is archived");
        }

        const wrongProject = yield* Effect.exit(
          threads.send({
            thread: "thread-3",
            text: "Wrong project",
            key: "k3",
            project: "/repos/alpha",
          }),
        );
        assert.isTrue(Exit.isFailure(wrongProject));
        if (Exit.isFailure(wrongProject)) {
          assert.include(String(wrongProject.cause), "does not belong to project /repos/alpha");
        }
      }).pipe(Effect.provide(layer), Effect.provideContext(inStep));
    }),
);
