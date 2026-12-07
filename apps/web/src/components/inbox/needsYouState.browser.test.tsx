import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type WorkflowRunsSnapshot } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useNeedsYouCount } from "./needsYouState";

const environmentId = EnvironmentId.make("laptop");

const snapshot = (names: ReadonlyArray<string>): WorkflowRunsSnapshot => ({
  workflows: [],
  runs: [],
  questions: names.map((name) => ({
    runId: "run-1",
    name,
    request: { title: name, choices: ["Yes"] },
    askedAt: "2026-11-01T00:00:00.000Z",
    thread: null,
  })),
});

const server = vi.hoisted(() => ({}) as Record<string, any>);

vi.mock(import("../../state/presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  server.connected = Atom.make<ReadonlyArray<string>>(["laptop"]).pipe(Atom.keepAlive);
  server.configs = Atom.make(new Map()).pipe(Atom.keepAlive);
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      connectedEnvironmentIdsAtom: server.connected,
    },
    environmentPresentations: {
      ...actual.environmentPresentations,
      serverConfigsAtom: server.configs,
    },
  };
});

vi.mock(import("../../connection/catalog"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: Atom.make({
        isReady: true,
        entries: new Map([["laptop", { enabled: true }]]),
      }) as never,
    },
  };
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { AsyncResult } = await import("effect/reactivity");
  server.live = Atom.make(AsyncResult.initial()).pipe(Atom.keepAlive);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowsLive: (() => server.live) as never,
      workflowsLiveAcross: (() =>
        Atom.make((get) => [{ environmentId: "laptop", result: get(server.live) }])) as never,
    },
  };
});

function Count() {
  return <output>{useNeedsYouCount()} waiting</output>;
}

const set = (atom: Atom.Writable<any, any>, value: unknown) =>
  act(() => appAtomRegistry.set(atom, value));
const workflows = (enabled: boolean) =>
  new Map([[environmentId, { settings: { workflowsEnabled: enabled } }]]);

it("keeps counting a workflow question until a fresh list says it is gone", async () => {
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Count />
    </RegistryContext.Provider>,
  );
  const count = screen.getByRole("status");
  await set(server.configs, workflows(true));
  await set(server.live, AsyncResult.success(snapshot(["ship"])));
  await expect.element(count).toHaveTextContent("1 waiting");

  await set(server.configs, workflows(false));
  await expect.element(count).toHaveTextContent("1 waiting");
  await set(server.configs, workflows(true));

  await set(server.connected, []);
  await expect.element(count).toHaveTextContent("1 waiting");
  // Reconnected, and the list held from before the drop is all there is so far.
  await set(server.connected, [environmentId]);
  await expect.element(count).toHaveTextContent("1 waiting");

  await set(server.live, AsyncResult.success(snapshot([])));
  await expect.element(count).toHaveTextContent("0 waiting");
});
