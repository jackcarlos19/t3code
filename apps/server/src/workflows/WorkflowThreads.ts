// Existing threads for workflows: list active threads and queue idempotent user messages on them.
import {
  CommandId,
  MessageId,
  OrchestrationV2ShellThreadStatus,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
  WorkflowReferenceKind,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Digest from "effect/crypto/Digest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { noteReference } from "./runReferences.ts";
import { isProjectPath } from "./WorkflowAgents.ts";

export class WorkflowThreadsError extends Schema.TaggedError<WorkflowThreadsError>()(
  "WorkflowThreadsError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export const ThreadStatus = OrchestrationV2ShellThreadStatus;
export type ThreadStatus = typeof ThreadStatus.Type;

export const ThreadSummary = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  title: Schema.String,
  status: ThreadStatus,
  lastActivityAt: Schema.String,
});
export type ThreadSummary = typeof ThreadSummary.Type;

export const ThreadSendResult = Schema.Struct({
  threadId: Schema.String,
  messageId: Schema.String,
  runId: Schema.String,
  delivery: Schema.Literals(["started", "queued"]),
});
export type ThreadSendResult = typeof ThreadSendResult.Type;

export interface ThreadListQuery {
  readonly project?: string | undefined;
  readonly status?: ThreadStatus | ReadonlyArray<ThreadStatus> | undefined;
  readonly titleContains?: string | undefined;
  readonly limit?: number | undefined;
}

export type ThreadAddress = string | Pick<ThreadSummary, "id">;

export interface ThreadSendInput {
  readonly thread: ThreadAddress;
  readonly text: string;
  readonly key: string;
  readonly project?: string | undefined;
}

export class WorkflowThreads extends Context.Service<
  WorkflowThreads,
  {
    readonly list: (
      query?: ThreadListQuery,
    ) => Effect.Effect<ReadonlyArray<ThreadSummary>, WorkflowThreadsError>;
    readonly send: (
      input: ThreadSendInput,
    ) => Effect.Effect<ThreadSendResult, WorkflowThreadsError>;
  }
>()("t3/workflows/WorkflowThreads") {}

const missing = () =>
  Effect.fail(
    new WorkflowThreadsError({
      reason: "Threads are not available to workflows on this server.",
    }),
  );

export const unavailable = WorkflowThreads.of({
  list: missing,
  send: missing,
});

const DEFAULT_THREAD_LIST_LIMIT = 50;
const MAX_THREAD_LIST_LIMIT = 500;
const isThreadStatus = Schema.is(ThreadStatus);
const VALID_THREAD_STATUSES = [
  "idle",
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
] as const;
const LIVE_THREAD_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isArchivedError = Schema.is(ThreadManagement.ThreadManagementThreadArchivedError);

// Awaited background work keeps a thread live after its turn ends, matching sidebar and MCP status.
function threadStatus(shell: OrchestrationV2ThreadShell): ThreadStatus {
  if (shell.activityRunStatus != null) return shell.activityRunStatus;
  if (shell.status === "failed") return shell.status;
  return backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
    ? "waiting"
    : shell.status;
}

function toThreadSummary(shell: OrchestrationV2ThreadShell): ThreadSummary {
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    status: threadStatus(shell),
    lastActivityAt: DateTime.formatIso(shell.updatedAt),
  };
}

function parseStatusFilter(
  status: ThreadListQuery["status"],
): Effect.Effect<ReadonlySet<ThreadStatus> | null, WorkflowThreadsError> {
  if (status === undefined) return Effect.succeed(null);
  const values = Array.isArray(status) ? status : [status];
  if (values.length === 0) return Effect.succeed(null);
  const valid = new Set<ThreadStatus>();
  for (const value of values) {
    if (!isThreadStatus(value)) {
      return Effect.fail(
        new WorkflowThreadsError({
          reason: `Unknown thread status ${JSON.stringify(value)}. Expected one of: ${VALID_THREAD_STATUSES.join(", ")}.`,
        }),
      );
    }
    valid.add(value);
  }
  return Effect.succeed(valid);
}

function parseLimit(limit: number | undefined): Effect.Effect<number, WorkflowThreadsError> {
  if (limit === undefined) return Effect.succeed(DEFAULT_THREAD_LIST_LIMIT);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
    return Effect.fail(
      new WorkflowThreadsError({
        reason: "`limit` must be a positive integer.",
      }),
    );
  }
  return Effect.succeed(Math.min(limit, MAX_THREAD_LIST_LIMIT));
}

function resolveThreadId(thread: ThreadAddress): Effect.Effect<ThreadId, WorkflowThreadsError> {
  const raw =
    typeof thread === "string"
      ? thread
      : typeof thread === "object" && thread !== null && "id" in thread
        ? thread.id
        : undefined;
  if (typeof raw !== "string" || raw.trim() === "") {
    return Effect.fail(
      new WorkflowThreadsError({
        reason: "`thread` must be a thread id or a thread from `threads.list`.",
      }),
    );
  }
  return Effect.succeed(ThreadId.make(raw));
}

const make = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const digest = yield* Digest.Digest;

  const projectIdOf = Effect.fn("WorkflowThreads.projectIdOf")(function* (project: string) {
    if (typeof project !== "string" || project.trim() === "") {
      return yield* new WorkflowThreadsError({
        reason: "`project` must be a non-empty project id or folder path.",
      });
    }
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(
        Effect.mapError(
          (cause) => new WorkflowThreadsError({ reason: "Could not read the project", cause }),
        ),
      );
    if (Option.isNone(found)) {
      return yield* new WorkflowThreadsError({
        reason: `No project is registered at ${project}.`,
      });
    }
    return found.value.id;
  });

  const sendIdOf = Effect.fn("WorkflowThreads.sendIdOf")(function* (
    threadId: ThreadId,
    key: string,
  ) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(`${threadId}\0${key}`))
      .pipe(
        Effect.mapError(
          (cause) =>
            new WorkflowThreadsError({ reason: "Could not derive the message's id", cause }),
        ),
      );
    return `workflow:thread-send:${Hex.encode(hash)}`;
  });

  const list = Effect.fn("WorkflowThreads.list")(function* (query?: ThreadListQuery) {
    const statuses = yield* parseStatusFilter(query?.status);
    const limit = yield* parseLimit(query?.limit);
    const projectId = query?.project === undefined ? undefined : yield* projectIdOf(query.project);
    if (query?.titleContains !== undefined && typeof query.titleContains !== "string") {
      return yield* new WorkflowThreadsError({
        reason: "`titleContains` must be a string.",
      });
    }
    const listFailure = (cause: unknown) =>
      new WorkflowThreadsError({ reason: "Could not list threads", cause });
    const projectThreads = yield* threadManagement
      .listProjectThreads({ projectId, includeSubagents: false })
      .pipe(Effect.mapError(listFailure));

    const titleContains = query?.titleContains?.normalize("NFC").toLocaleLowerCase();
    const mayBeLiveIds =
      statuses !== null && [...statuses].every((status) => LIVE_THREAD_STATUSES.has(status))
        ? new Set(
            (yield* threadManagement.listActiveShellIndex().pipe(Effect.mapError(listFailure)))
              .filter((entry) => entry.mayBeLive)
              .map((entry) => entry.id),
          )
        : null;

    const candidates = projectThreads
      .filter((thread) => mayBeLiveIds === null || mayBeLiveIds.has(thread.id))
      .filter(
        (thread) =>
          titleContains === undefined ||
          thread.title.normalize("NFC").toLocaleLowerCase().includes(titleContains),
      );

    const shellsOf = (entries: ReadonlyArray<{ readonly id: ThreadId }>) =>
      entries.length === 0
        ? Effect.succeed<ReadonlyArray<OrchestrationV2ThreadShell>>([])
        : threadManagement
            .getShellSnapshot({ location: "active", threadIds: entries.map(({ id }) => id) })
            .pipe(
              Effect.map((snapshot) => {
                const byId = new Map(snapshot.threads.map((shell) => [shell.id, shell] as const));
                return entries.flatMap(({ id }) => byId.get(id) ?? []);
              }),
              Effect.mapError(listFailure),
            );

    const shells =
      statuses === null
        ? yield* shellsOf(candidates.slice(0, limit))
        : (yield* shellsOf(candidates))
            .filter((shell) => statuses.has(threadStatus(shell)))
            .slice(0, limit);

    return shells.map(toThreadSummary);
  });

  const send = Effect.fn("WorkflowThreads.send")(function* (input: ThreadSendInput) {
    const threadId = yield* resolveThreadId(input.thread);
    if (typeof input.text !== "string" || input.text.trim() === "") {
      return yield* new WorkflowThreadsError({
        reason: "`text` must be a non-empty string.",
      });
    }
    if (typeof input.key !== "string" || input.key.trim() === "") {
      return yield* new WorkflowThreadsError({
        reason: "`key` must be a non-empty string.",
      });
    }

    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new WorkflowThreadsError({ reason: `Could not read thread ${threadId}`, cause }),
        ),
      );
    if (shell === null || shell.deletedAt !== null) {
      return yield* new WorkflowThreadsError({
        reason: `Thread ${threadId} was not found.`,
      });
    }
    if (shell.archivedAt !== null) {
      return yield* new WorkflowThreadsError({
        reason: `Thread ${threadId} is archived and cannot receive messages.`,
      });
    }
    if (input.project !== undefined) {
      const expectedProjectId = yield* projectIdOf(input.project);
      if (shell.projectId !== expectedProjectId) {
        return yield* new WorkflowThreadsError({
          reason: `Thread ${threadId} does not belong to project ${input.project}.`,
        });
      }
    }

    const id = yield* sendIdOf(threadId, input.key);
    const commandId = CommandId.make(id);
    const messageId = MessageId.make(id);
    const sent = yield* threadManagement
      .sendToThread({
        projectId: shell.projectId,
        commandId,
        threadId,
        messageId,
        text: input.text,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError((cause) => {
          if (isArchivedError(cause)) {
            return new WorkflowThreadsError({
              reason: `Thread ${threadId} is archived and cannot receive messages.`,
            });
          }
          if (isRejected(cause) && typeof cause.cause === "string") {
            return new WorkflowThreadsError({
              reason: `Could not send to thread ${threadId}: ${cause.cause}`,
            });
          }
          return new WorkflowThreadsError({
            reason: `Could not send to thread ${threadId}`,
            cause,
          });
        }),
      );

    yield* noteReference({
      kind: WorkflowReferenceKind.thread,
      key: threadId,
      address: { threadId },
      title: shell.title,
    });

    return {
      threadId,
      messageId,
      runId: sent.run.id,
      delivery: sent.delivery === "started" ? ("started" as const) : ("queued" as const),
    } satisfies ThreadSendResult;
  });

  return WorkflowThreads.of({ list, send });
});

export const layer = Layer.effect(WorkflowThreads, make);
