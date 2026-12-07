import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, WorkflowRunsSnapshot } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import {
  threadShellNeedsYouItem,
  workflowSnapshotNeedsYouItems,
  type NeedsYouItem,
} from "./needsYou.logic";

const EMPTY_WORKFLOW_LIVE: ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly result: AsyncResult.AsyncResult<WorkflowRunsSnapshot, unknown>;
}> = [];
const EMPTY_WORKFLOW_LIVE_ATOM = Atom.make(EMPTY_WORKFLOW_LIVE).pipe(
  Atom.withLabel("web-needs-you:empty-workflows"),
);

const COUNT_CONTEXT = { projectName: null, environmentLabel: "" } as const;

const waitingThreadCountAtom = Atom.make((get) => {
  let count = 0;
  for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
    if (threadShellNeedsYouItem(thread, COUNT_CONTEXT) !== null) count += 1;
  }
  return count;
}).pipe(Atom.withLabel("web-needs-you:waiting-thread-count"));

/** Live count of items waiting on the user across threads and (when enabled) workflows. */
export function useNeedsYouCount(): number {
  const threadCount = useAtomValue(waitingThreadCountAtom);
  const workflowEnvironmentIds = useWorkflowEnvironmentIds();
  const workflowLive = useAtomValue(
    workflowEnvironmentIds.length > 0
      ? serverEnvironment.workflowsLiveAcross(JSON.stringify(workflowEnvironmentIds))
      : EMPTY_WORKFLOW_LIVE_ATOM,
  );
  let workflowCount = 0;
  for (const entry of workflowLive) {
    const snapshot = Option.getOrNull(AsyncResult.value(entry.result));
    if (snapshot !== null) workflowCount += snapshot.questions.length;
  }
  return threadCount + workflowCount;
}

export interface DisconnectedEnvironmentNotice {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface NeedsYouSourceState {
  readonly items: ReadonlyArray<NeedsYouItem>;
  readonly isLoading: boolean;
  readonly workflowsEnabled: boolean;
  readonly environmentCount: number;
  readonly disconnectedEnvironments: ReadonlyArray<DisconnectedEnvironmentNotice>;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly threadShellByKey: ReadonlyMap<string, EnvironmentThreadShell>;
}

export function useNeedsYouSource(): NeedsYouSourceState {
  const resolve = useMessages();
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const { environments, isReady } = useEnvironments();
  const shellsBootstrapped = useAllEnvironmentShellsBootstrapped();
  const workflowEnvironmentIds = useWorkflowEnvironmentIds();
  const workflowLive = useAtomValue(
    workflowEnvironmentIds.length > 0
      ? serverEnvironment.workflowsLiveAcross(JSON.stringify(workflowEnvironmentIds))
      : EMPTY_WORKFLOW_LIVE_ATOM,
  );

  const projectNameByKey = new Map<string, string>();
  for (const project of projects) {
    projectNameByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const environmentLabelById = new Map<EnvironmentId, string>();
  const connectedEnvironmentIds = new Set<EnvironmentId>();
  const disconnectedEnvironments: DisconnectedEnvironmentNotice[] = [];
  for (const environment of environments) {
    environmentLabelById.set(environment.environmentId, environment.label);
    if (environment.connection.phase === "connected") {
      connectedEnvironmentIds.add(environment.environmentId);
    } else if (environment.entry.enabled) {
      disconnectedEnvironments.push({
        environmentId: environment.environmentId,
        label: environment.label,
      });
    }
  }

  const threadShellByKey = new Map<string, EnvironmentThreadShell>();
  const items: NeedsYouItem[] = [];
  for (const thread of threads) {
    threadShellByKey.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread);
    const item = threadShellNeedsYouItem(thread, {
      projectName: projectNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
      environmentLabel: environmentLabelById.get(thread.environmentId) ?? thread.environmentId,
    });
    if (item !== null) items.push(item);
  }

  let workflowsLoading = false;
  for (const entry of workflowLive) {
    const snapshot = Option.getOrNull(AsyncResult.value(entry.result));
    if (snapshot === null) {
      if (entry.result._tag === "Initial") workflowsLoading = true;
      continue;
    }
    const label = environmentLabelById.get(entry.environmentId) ?? entry.environmentId;
    const disconnected = !connectedEnvironmentIds.has(entry.environmentId);
    items.push(
      ...workflowSnapshotNeedsYouItems({
        environmentId: entry.environmentId,
        environmentLabel: label,
        snapshot,
        disconnected,
        resolve,
      }),
    );
  }

  const isLoading = !isReady || !shellsBootstrapped || (workflowsLoading && items.length === 0);

  return {
    items,
    isLoading,
    workflowsEnabled: workflowEnvironmentIds.length > 0,
    environmentCount: environments.length,
    disconnectedEnvironments,
    connectedEnvironmentIds,
    threadShellByKey,
  };
}
