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
import { useComposerDraftStore } from "../../composerDraftStore";
import { useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import {
  questionAttachmentDraftId,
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
  projections: {} as Record<string, unknown>,
  turnItems: [] as Array<unknown>,
  navigated: [] as Array<unknown>,
}));

const canOperate = Atom.make(true);
const serverConfig = Atom.make({});

vi.mock(import("../../lib/attachmentUploadQueue"), async (original) => ({
  ...(await original()),
  refreshExpiredAttachmentUploads: async () => {},
}));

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
      quietThreadAtom: (ref: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
      }) => Atom.make({ projection: state.projections[scopedThreadKey(ref)] }) as never,
      visibleTurnItemsAtom: () => Atom.make(state.turnItems) as never,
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
      configValueAtom: (() => serverConfig) as never,
      answerFeedbackRequest: {
        ...actual.serverEnvironment.answerFeedbackRequest,
        permissionAtom: () => canOperate,
      },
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
  state.projections = {};
  state.turnItems = [];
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
    userOnly: false,
    card: null,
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
    availability: "live",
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
        [
          threadKey,
          {
            archivedAt: null,
            deletedAt: null,
            source: { pendingRuntimeRequest: null },
          } as EnvironmentThreadShell,
        ],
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

    // Answered elsewhere: the server's record of this request says so.
    state.projections[threadKey] = {
      runtimeRequests: [{ id: "req-ext", status: "resolved" }],
      turnItems: [],
    };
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

  const waitingQuestion = (threadId: string, requestId: string) => {
    const item = makeQuestionItem(threadId, requestId, "Review the design", 1);
    const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
    state.source = { ...state.source, items: [item] };
    state.pendingByThreadKey[scopedThreadKey(ref)] = {
      approvals: [],
      userInputs: [
        {
          requestId: RuntimeRequestId.make(requestId),
          createdAt: at(1),
          responseCapability: "live",
          dismissible: false,
          questions: [
            {
              id: "layout",
              header: "Layout",
              question: "Which layout should we keep?",
              multiSelect: false,
              options: [{ label: "Compact", description: "Dense rows" }],
            },
          ],
        },
      ],
    };
    return ref;
  };

  it("sends the files attached to a question along with the answer", async () => {
    setup();
    await using _ = await desktop();
    const ref = waitingQuestion("t-files", "req-files");
    const draft = questionAttachmentDraftId(
      environmentId,
      ref.threadId,
      RuntimeRequestId.make("req-files"),
      "layout",
    );
    useComposerDraftStore.getState().addImages(draft, [
      {
        type: "image",
        id: "sketch",
        name: "sketch.png",
        mimeType: "image/png",
        sizeBytes: 3,
        previewUrl: "data:image/png;base64,AAAA",
        file: new File(["abc"], "sketch.png", { type: "image/png" }),
      },
    ]);
    useAttachmentUploadStore.setState({
      uploadsByImageId: {
        sketch: { status: "ready", environmentId, attachmentId: "uploaded-sketch" },
      },
    });

    await using screen = await render(<NeedsYouInbox />);
    await userEvent.type(screen.getByLabelText("Custom answer"), "Like the sketch");
    await screen.getByRole("button", { name: "Submit answer" }).click();

    await expect
      .poll(() => state.userInputs)
      .toMatchObject([
        {
          answers: { layout: "Like the sketch" },
          attachmentsByQuestionId: { layout: [{ id: "uploaded-sketch", name: "sketch.png" }] },
        },
      ]);
  });

  it("keeps text typed before picking an option in the thread's draft", async () => {
    setup();
    await using _ = await desktop();
    const ref = waitingQuestion("t-typed", "req-typed");

    await using screen = await render(<NeedsYouInbox />);
    await userEvent.type(screen.getByLabelText("Custom answer"), "Maybe a wider gutter");
    await screen.getByRole("button", { name: /Compact/ }).click();

    await expect.poll(() => state.userInputs).toMatchObject([{ answers: { layout: "Compact" } }]);
    expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(
      "Maybe a wider gutter",
    );
  });

  it("shows a lost connection, not an answer, when a server drops with its question open", async () => {
    setup();
    await using _ = await desktop();
    state.source = {
      ...state.source,
      workflowsEnabled: true,
      items: [makeWorkflowItem("run-2", "Nightly build", 1)],
    };
    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("Ship release now?")).toBeVisible();

    state.source = {
      ...state.source,
      items: [],
      disconnectedEnvironments: [{ environmentId, label: "Laptop" }],
      connectedEnvironmentIds: new Set(),
    };
    await screen.rerender(<NeedsYouInbox />);

    await expect
      .element(screen.getByText("Reconnect to see whether it still waits.", { exact: false }))
      .toBeVisible();
    expect(screen.getByText("Already answered elsewhere.").query()).toBeNull();
  });

  it("sends a password or link card to its thread instead of offering an answer", async () => {
    setup();
    await using _ = await desktop();
    const card = makeQuestionItem("t-secret", "card-1", "Deploy preview", 1);
    state.source = { ...state.source, items: [{ ...card, userOnly: true } as NeedsYouItem] };

    await using screen = await render(<NeedsYouInbox />);

    await expect
      .element(screen.getByText("that only you can give", { exact: false }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Open thread/ }).last()).toBeVisible();
    expect(screen.getByLabelText("Custom answer").query()).toBeNull();
  });

  it("never answers another request of the thread when the row's request is gone", async () => {
    setup();
    await using _ = await desktop();
    const approval = makeApprovalItem("t-stale", "req-a", "Install packages", 1);
    state.source = { ...state.source, items: [approval] };
    state.pendingByThreadKey[
      scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make("t-stale")))
    ] = {
      approvals: [
        {
          requestId: RuntimeRequestId.make("req-b"),
          requestKind: "command",
          createdAt: at(2),
          detail: "rm -rf build",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    };

    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("This approval is no longer pending.")).toBeVisible();
    await userEvent.keyboard("1{Enter}");

    expect(state.approvals).toEqual([]);
    expect(screen.getByText("rm -rf build").query()).toBeNull();
  });

  it("does not offer another question of the thread when the row's question is gone", async () => {
    setup();
    await using _ = await desktop();
    const ref = waitingQuestion("t-stale-q", "req-other");
    state.source = {
      ...state.source,
      items: [makeQuestionItem(ref.threadId, "req-gone", "Review the design", 1)],
    };

    await using screen = await render(<NeedsYouInbox />);
    await expect
      .element(screen.getByText("This question is no longer waiting for an answer."))
      .toBeVisible();
    await userEvent.keyboard("1{Enter}");

    expect(state.userInputs).toEqual([]);
    expect(screen.getByText("Which layout should we keep?").query()).toBeNull();
  });

  it("does not claim an answer for a workflow question the server never recorded one for", async () => {
    setup();
    await using _ = await desktop();
    const item = makeWorkflowItem("run-3", "Nightly build", 1);
    state.source = { ...state.source, workflowsEnabled: true, items: [item] };
    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("Ship release now?")).toBeVisible();

    state.source = {
      ...state.source,
      items: [{ ...item, availability: "off" } as NeedsYouItem],
    };
    await screen.rerender(<NeedsYouInbox />);
    await expect
      .element(screen.getByText("Workflows are turned off on this server.", { exact: false }))
      .toBeVisible();
    await userEvent.keyboard("1{Enter}");
    expect(state.workflowAnswers).toEqual([]);

    state.source = { ...state.source, items: [] };
    await screen.rerender(<NeedsYouInbox />);
    await expect.element(screen.getByText("Checking what happened…")).toBeVisible();
    expect(screen.getByText("Already answered elsewhere.").query()).toBeNull();
  });

  it("shows a feedback request in the list and sends the answer from there", async () => {
    setup();
    await using _ = await desktop();
    const card = makeQuestionItem("t-card", "card-1", "Report a bug", 1);
    state.source = {
      ...state.source,
      items: [{ ...card, card: "feedback_request" } as NeedsYouItem],
    };
    state.turnItems = [
      {
        visibility: "local",
        item: {
          id: "card-1",
          threadId: "t-card",
          type: "feedback_request",
          status: "waiting",
          feedbackStatus: "pending",
          preview: {
            title: "Sidebar flickers",
            description: "It flickers on resize.",
            category: "bug",
            severity: "low",
            environment: [],
            trace: null,
          },
        },
      },
    ];

    await using screen = await render(<NeedsYouInbox />);
    await expect.element(screen.getByText("Feedback", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Send", exact: true }).click();

    expect(state.workflowAnswers).toEqual([
      { threadId: "t-card", turnItemId: "card-1", answer: "send", includeConversation: false },
    ]);
    await expect.element(screen.getByText("Queue clear.")).toBeVisible();
  });
});
