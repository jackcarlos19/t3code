import type {
  OrchestratorMcpFailure,
  OrchestrationV2ThreadShell,
  OrchestrationProjectShell,
  ProjectId,
  ThreadId,
  EnvironmentId,
  ThreadPullRequestKey,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";

import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

interface Access {
  readonly environmentId: EnvironmentId;
  readonly ownsThread: (id: ThreadId) => Effect.Effect<boolean, OrchestratorMcpFailure>;
  readonly projectId: ProjectId;
  readonly checkout: (
    key: ThreadPullRequestKey,
  ) => Effect.Effect<OrchestrationProjectShell | undefined>;
  readonly checkThread: (id: ThreadId) => Effect.Effect<void, OrchestratorMcpFailure>;
  readonly refuse: Effect.Effect<never, OrchestratorMcpFailure>;
}

/** Bound by the tool dispatcher for both target resolution and handler execution. */
export const WalledAgent = Context.Reference<Access | undefined>("t3/mcp/WalledAgent", {
  defaultValue: () => undefined,
});

type Links = Pick<OrchestrationV2ThreadShell, "linkedPullRequest" | "pullRequests">;

export const visibleLinks = Effect.fn("WalledAgent.visibleLinks")(function* <T extends Links>(
  thread: T,
) {
  const agent = yield* WalledAgent;
  if (!agent) return thread;
  const visible = (key: ThreadPullRequestKey, url: string) => {
    const parsed = sourceControlDefinitions.parseChangeRequestUrl(url)?.link;
    return parsed && threadPullRequestKeysEqual(key, parsed)
      ? agent.checkout(key).pipe(Effect.map((project) => project !== undefined))
      : Effect.succeed(false);
  };
  const legacy = thread.linkedPullRequest;
  const linkedPullRequest =
    legacy?.projectId === agent.projectId &&
    (yield* visible(legacyThreadPullRequestKey(legacy), legacy.url))
      ? legacy
      : null;
  const links = thread.pullRequests ?? threadPullRequestsOf({ linkedPullRequest });
  const pullRequests = yield* Effect.filter(links, (link) => visible(link, link.url));
  return { ...thread, linkedPullRequest, pullRequests };
});

export const visibleShell = Effect.fn("WalledAgent.visibleShell")(function* (
  shell: OrchestrationV2ThreadShell,
) {
  const agent = yield* WalledAgent;
  if (!agent) return shell;
  const thread = yield* visibleLinks(shell);
  const parent = thread.lineage.parentThreadId;
  const lineage =
    parent && !(yield* agent.ownsThread(parent))
      ? { ...thread.lineage, parentThreadId: null, relationshipToParent: null }
      : thread.lineage;
  const { delegatedFrom, ...rest } = thread;
  const pendingBackgroundTasks = yield* Effect.filter(thread.pendingBackgroundTasks ?? [], (task) =>
    task.kind === "subagent" && task.childThreadId !== undefined
      ? agent.ownsThread(task.childThreadId)
      : Effect.succeed(true),
  );
  return {
    ...rest,
    lineage,
    pendingBackgroundTasks,
    ...(delegatedFrom &&
    delegatedFrom.environmentId === agent.environmentId &&
    (yield* agent.ownsThread(delegatedFrom.threadId))
      ? { delegatedFrom }
      : {}),
  };
});
