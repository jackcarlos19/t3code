import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type WorkflowQuestion,
  type WorkflowRun,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "../../questionAttachments";
import { workflowInboxRows } from "../workflows/workflowInbox.logic";
import type { NeedsYouItem } from "./needsYou.logic";
import { NeedsYouInbox } from "./NeedsYouInbox";
import type { NeedsYouSourceState } from "./needsYouState";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("proj-alpha");
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();

const state = vi.hoisted(() => ({
  source: {
    items: [],
    isLoading: false,
    workflowsEnabled: false,
    environmentCount: 1,
    disconnectedEnvironments: [],
    connectedEnvironmentIds: new Set<EnvironmentId>(),
    threadShellByKey: new Map<string, EnvironmentThreadShell>(),
  } as NeedsYouSourceState,
  pendingByThreadKey: {} as Record<string, PendingThreadRequests | null>,
  approvals: [] as Array<unknown>,
  userInputs: [] as Array<unknown>,
  workflowAnswers: [] as Array<unknown>,
  failMessage: null as string | null,
  navigated: [] as Array<unknown>,
}));

const canOperate = Atom.make(true);

vi.mock(import("./needsYouState"), () => ({
  useNeedsYouCount: () => state.source.items.length,
  useNeedsYouSource: () => state.source,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      pendingRequestsAtom: (ref: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
      }) => Atom.make(state.pendingByThreadKey[scopedThreadKey(ref)] ?? null),
    },
  };
});

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadStatus: () => "live" as const,
  useThreadError: () => null,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("../../state/use-orchestration-command"), () => ({
  useOrchestrationCommand: ((command: unknown) => async (payload: { readonly input: unknown }) => {
    const label = String((command as { readonly label?: string })?.label ?? "");
    if (label.includes("approval") || "decision" in (payload.input as Record<string, unknown>)) {
      state.approvals.push(payload.input);
    } else {
      state.userInputs.push(payload.input);
    }
    return state.failMessage === null
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error(state.failMessage)));
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async (payload: { readonly input: unknown }) => {
    state.workflowAnswers.push(payload.input);
    return state.failMessage === null
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error(state.failMessage)));
  }) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowRun: ((target: unknown) => target) as never,
      answerWorkflowQuestion: {
        ...actual.serverEnvironment.answerWorkflowQuestion,
        permissionAtom: () => canOperate,
      },
    },
  };
});

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { steps: [], references: [] },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

async function desktop() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  await browserPage.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => browserPage.viewport(width, height) };
}

function setup() {
  usePendingUserInputAnswers.setState({});
  usePendingUserInputQuestionIndex.setState({});
  state.pendingByThreadKey = {};
  state.approvals = [];
  state.userInputs = [];
  state.workflowAnswers = [];
  state.failMessage = null;
  state.navigated = [];
  state.source = {
    items: [],
    isLoading: false,
    workflowsEnabled: false,
    environmentCount: 1,
    disconnectedEnvironments: [],
    connectedEnvironmentIds: new Set([environmentId]),
    threadShellByKey: new Map(),
  };
}

function makeQuestionItem(
  threadId: string,
  requestId: string,
  title: string,
  minute: number,
): NeedsYouItem {
  return {
    kind: "thread-user-input",
    key: `thread-input:${JSON.stringify([environmentId, threadId, requestId])}`,
    environmentId,
    environmentLabel: "Laptop",
    threadId: ThreadId.make(threadId),
    projectId,
    projectName: "Sample App",
    threadTitle: title,
    branch: "feat/inbox",
    requestId: RuntimeRequestId.make(requestId),
    waitingSince: at(minute),
    disconnected: false,
  };
}

function makeApprovalItem(
  threadId: string,
  requestId: string,
  title: string,
  minute: number,
): NeedsYouItem {
  return {
    kind: "thread-approval",
    key: `thread-approval:${JSON.stringify([environmentId, threadId, requestId])}`,
    environmentId,
    environmentLabel: "Laptop",
    threadId: ThreadId.make(threadId),
    projectId,
    projectName: "Sample App",
    threadTitle: title,
    branch: "main",
    requestId: RuntimeRequestId.make(requestId),
    requestKind: "command",
    waitingSince: at(minute),
    disconnected: false,
  };
}

function makeWorkflowItem(runId: string, title: string, minute: number): NeedsYouItem {
  const run: WorkflowRun = {
    runId,
    workflow: "release",
    version: 1,
    title,
    status: "waiting",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: at(0),
    updatedAt: at(minute),
    endedAt: null,
  };
  const question: WorkflowQuestion = {
    runId,
    name: "ship",
    request: { title: "Ship release now?", choices: ["Ship", "Hold"] },
    askedAt: at(minute),
    thread: null,
  };
  const [row] = workflowInboxRows({ workflows: [], runs: [run], questions: [question] });
  return {
    kind: "workflow-question",
    key: `workflow:${JSON.stringify([environmentId, row!.ask!.key])}`,
    environmentId,
    environmentLabel: "Laptop",
    runId,
    run,
    ask: row!.ask!,
    item: row!.item,
    kindLabel: "Release",
    waitingSince: at(minute),
    disconnected: false,
  };
}

describe("NeedsYouInbox", () => {
  it("answers a pending thread question in place via keyboard and free text, removing answered rows", async () => {
    setup();
    await using _ = await desktop();
    const q1 = makeQuestionItem("t-1", "req-q1", "Pick test runner", 1);
    const q2 = makeQuestionItem("t-2", "req-q2", "Naming preference", 2);
    state.source = { ...state.source, items: [q1, q2] };
    state.pendingByThreadKey[scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("t-1")))] =
      {
        approvals: [],
        userInputs: [
          {
            requestId: RuntimeRequestId.make("req-q1"),
            createdAt: at(1),
            responseCapability: "live",
            dismissible: false,
            questions: [
              {
                id: "runner",
                header: "Test runner",
                question: "Which test runner should we configure?",
                multiSelect: false,
                options: [
                  { label: "Vitest", description: "Fast ESM runner" },
                  { label: "Node test", description: "Built-in runner" },
                ],
              },
            ],
          },
        ],
      };
    state.pendingByThreadKey[scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("t-2")))] =
      {
        approvals: [],
        userInputs: [
          {
            requestId: RuntimeRequestId.make("req-q2"),
            createdAt: at(2),
            responseCapability: "live",
            dismissible: false,
            questions: [
              {
                id: "name",
                header: "Label",
                question: "What should the CLI command be named?",
                multiSelect: false,
                options: [{ label: "check", description: "Short name" }],
              },
            ],
          },
        ],
      };

    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("Which test runner should we configure?")).toBeVisible();

    // Press 1 to arm Vitest: nothing sent until Enter confirms.
    await userEvent.keyboard("1");
    expect(state.userInputs).toEqual([]);
    await expect.element(screen.getByText("Answer Vitest? Press", { exact: false })).toBeVisible();

    await userEvent.keyboard("{Enter}");
    expect(state.userInputs).toEqual([
      {
        threadId: ThreadId.make("t-1"),
        requestId: RuntimeRequestId.make("req-q1"),
        answers: { runner: "Vitest" },
      },
    ]);

    // First row left the list; second question is now active.
    await expect.element(screen.getByText("What should the CLI command be named?")).toBeVisible();
    expect(document.querySelectorAll("[role=option]").length).toBe(1);

    // Answer the second question with custom free text.
    const textarea = screen.getByLabelText("Custom answer");
    await userEvent.click(textarea);
    await userEvent.type(textarea, "verify-all");
    await screen.getByRole("button", { name: "Submit answer" }).click();

    expect(state.userInputs).toEqual([
      {
        threadId: ThreadId.make("t-1"),
        requestId: RuntimeRequestId.make("req-q1"),
        answers: { runner: "Vitest" },
      },
      {
        threadId: ThreadId.make("t-2"),
        requestId: RuntimeRequestId.make("req-q2"),
        answers: { name: "verify-all" },
      },
    ]);
    await expect.element(screen.getByText("Queue clear.")).toBeVisible();
  });

  it("handles thread approvals and workflow questions in one list", async () => {
    setup();
    await using _ = await desktop();
    const approval = makeApprovalItem("t-a", "req-a1", "Install packages", 1);
    const workflow = makeWorkflowItem("run-1", "v1.4.0 Release", 2);
    state.source = {
      ...state.source,
      workflowsEnabled: true,
      items: [approval, workflow],
    };
    state.pendingByThreadKey[scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("t-a")))] =
      {
        approvals: [
          {
            requestId: RuntimeRequestId.make("req-a1"),
            requestKind: "command",
            createdAt: at(1),
            detail: "pnpm install",
            responseCapability: "live",
          },
        ],
        userInputs: [],
      };

    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("pnpm install")).toBeVisible();

    await screen.getByRole("button", { name: /Approve/ }).click();
    expect(state.approvals).toEqual([
      {
        threadId: ThreadId.make("t-a"),
        requestId: RuntimeRequestId.make("req-a1"),
        decision: "accept",
      },
    ]);

    // Advances to workflow question next.
    await expect.element(screen.getByText("Ship release now?")).toBeVisible();
    await screen.getByRole("button", { name: /Ship/ }).click();
    expect(state.workflowAnswers).toEqual([{ runId: "run-1", name: "ship", choice: "Ship" }]);
    await expect.element(screen.getByText("Queue clear.")).toBeVisible();
  });

  it("renders empty, disconnected, answered-elsewhere, and archived states clearly", async () => {
    setup();
    await using _ = await desktop();
    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("Nothing waits on you.").first()).toBeVisible();

    // Disconnected server notice.
    state.source = {
      ...state.source,
      disconnectedEnvironments: [{ environmentId, label: "Laptop" }],
      connectedEnvironmentIds: new Set(),
    };
    await screen.rerender(<NeedsYouInbox />);
    await expect
      .element(screen.getByText("Server disconnected (Laptop).", { exact: false }))
      .toBeVisible();

    // Item open, then resolved elsewhere while open.
    const approval = makeApprovalItem("t-ext", "req-ext", "Run migration", 1);
    const threadKey = scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("t-ext")));
    state.source = {
      ...state.source,
      items: [approval],
      disconnectedEnvironments: [],
      connectedEnvironmentIds: new Set([environmentId]),
      threadShellByKey: new Map([
        [threadKey, { archivedAt: null, deletedAt: null } as EnvironmentThreadShell],
      ]),
    };
    state.pendingByThreadKey[threadKey] = {
      approvals: [
        {
          requestId: RuntimeRequestId.make("req-ext"),
          requestKind: "command",
          createdAt: at(1),
          detail: "db migrate",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    };
    await screen.rerender(<NeedsYouInbox />);
    await expect.element(screen.getByText("db migrate")).toBeVisible();

    // Answered elsewhere: leaves open items while thread remains active.
    state.source = { ...state.source, items: [] };
    await screen.rerender(<NeedsYouInbox />);
    await expect.element(screen.getByText("Already answered elsewhere.")).toBeVisible();

    // Thread archived while open.
    state.source = {
      ...state.source,
      threadShellByKey: new Map([
        [threadKey, { archivedAt: at(5), deletedAt: null } as EnvironmentThreadShell],
      ]),
    };
    await screen.rerender(<NeedsYouInbox />);
    await expect.element(screen.getByText("This thread was archived.")).toBeVisible();
  });
});
