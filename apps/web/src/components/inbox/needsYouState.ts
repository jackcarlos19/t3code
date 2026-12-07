import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, WorkflowRunsSnapshot } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";

import { environmentCatalog } from "../../connection/catalog";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import {
  threadShellCardItems,
  threadShellNeedsYouItem,
  workflowSnapshotNeedsYouItems,
  type NeedsYouItem,
  type WorkflowAvailability,
} from "./needsYou.logic";

const COUNT_CONTEXT = { projectName: null, environmentLabel: "" } as const;

const waitingThreadCountAtom = Atom.make((get) => {
  let count = 0;
  for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
    if (threadShellNeedsYouItem(thread, COUNT_CONTEXT) !== null) count += 1;
    count += threadShellCardItems(thread, COUNT_CONTEXT).length;
  }
  return count;
}).pipe(Atom.withLabel("web-needs-you:waiting-thread-count"));

interface HeldWorkflowList {
  readonly environmentId: EnvironmentId;
  readonly snapshot: WorkflowRunsSnapshot | null;
  readonly availability: WorkflowAvailability;
  /** The connection dropped, so the held list is not news until the server sends another. */
  readonly awaitingFresh: boolean;
  readonly loading: boolean;
}

/**
 * Each environment's last workflow list, held while its server is away or has workflows off so a
 * question that still waits does not look answered. Lives for this session only.
 */
const heldWorkflowListsAtom = Atom.make((get): ReadonlyArray<HeldWorkflowList> => {
  const previous = Option.getOrElse(get.self<ReadonlyArray<HeldWorkflowList>>(), () => []);
  const connected = new Set(get(environmentSummaries.connectedEnvironmentIdsAtom));
  const configs = get(environmentPresentations.serverConfigsAtom);
  return Array.from(enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom)), (id) => {
    const before = previous.find((entry) => entry.environmentId === id);
    const held = {
      environmentId: id,
      snapshot: before?.snapshot ?? null,
      awaitingFresh: before?.awaitingFresh ?? false,
      loading: false,
    };
    if (!connected.has(id)) return { ...held, availability: "offline", awaitingFresh: true };
    const enabled = configs.get(id)?.settings.workflowsEnabled;
    if (enabled !== true) {
      return { ...held, availability: enabled === false ? "off" : "checking" };
    }
    const result = get(serverEnvironment.workflowsLive({ environmentId: id, input: {} }));
    const snapshot = Option.getOrNull(AsyncResult.value(result));
    // The subscription keeps its value across a reconnect; only a new one is the server's word.
    if (snapshot === null || (held.awaitingFresh && snapshot === held.snapshot)) {
      return { ...held, availability: "checking", loading: result._tag === "Initial" };
    }
    return { ...held, snapshot, availability: "live", awaitingFresh: false };
  });
}).pipe(Atom.keepAlive, Atom.withLabel("web-needs-you:held-workflow-lists"));

/** Live count of items waiting on the user across threads and workflows. */
export function useNeedsYouCount(): number {
  const threadCount = useAtomValue(waitingThreadCountAtom);
  const workflowLists = useAtomValue(heldWorkflowListsAtom);
  return workflowLists.reduce(
    (count, entry) => count + (entry.snapshot?.questions.length ?? 0),
    threadCount,
  );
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
  const workflowLists = useAtomValue(heldWorkflowListsAtom);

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
    const context = {
      projectName: projectNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
      environmentLabel: environmentLabelById.get(thread.environmentId) ?? thread.environmentId,
    };
    const item = threadShellNeedsYouItem(thread, context);
    if (item !== null) items.push(item);
    items.push(...threadShellCardItems(thread, context));
  }

  let workflowsLoading = false;
  for (const { environmentId, snapshot, availability, loading } of workflowLists) {
    if (loading) workflowsLoading = true;
    if (snapshot === null) continue;
    items.push(
      ...workflowSnapshotNeedsYouItems({
        environmentId,
        environmentLabel: environmentLabelById.get(environmentId) ?? environmentId,
        snapshot,
        availability,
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
