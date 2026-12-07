import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as WorkflowUsage from "./WorkflowUsage.ts";

const nativeProvider = (
  overrides: Partial<ServerProvider> & {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  },
): ServerProvider =>
  ({
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [],
    slashCommands: [],
    capabilities: {},
    ...overrides,
  }) as unknown as ServerProvider;

it.effect(
  "WorkflowUsage.layer reads known provider, hub, and HTTP quota limits without refreshing",
  () =>
    Effect.gen(function* () {
      let refreshed = 0;
      const codexInstanceId = ProviderInstanceId.make("codex");
      const providers: ReadonlyArray<ServerProvider> = [
        nativeProvider({
          instanceId: codexInstanceId,
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex",
          auth: {
            status: "authenticated",
            email: "alice@example.com",
            label: "ChatGPT Plus Subscription",
          },
          usageLimits: {
            checkedAt: "2026-05-01T10:00:00.000Z",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "5h",
                usedPercent: 40,
                resetsAt: "2026-05-01T15:00:00.000Z",
                windowDurationMins: 300,
              },
              {
                id: "secondary",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 25,
                resetsAt: "2026-05-08T00:00:00.000Z",
                windowDurationMins: 10080,
              },
            ],
          },
        }),
        nativeProvider({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude",
          auth: { status: "authenticated", email: "bob@example.com" },
          usageLimits: {
            checkedAt: "2026-05-01T10:00:00.000Z",
            windows: [],
            unavailable: { reason: "probeFailed", message: "offline" },
          },
        }),
      ];

      const sources: ReadonlyArray<UsageLimitSourceSnapshot> = [
        {
          id: UsageLimitSourceId.make("hub-1"),
          kind: "cliproxy",
          label: "Team Hub",
          checkedAt: "2026-05-01T10:05:00.000Z",
          accounts: [
            {
              // Same account as native Codex above, but fresher: deduplicates and keeps fresher reading.
              id: "codex-alice.json",
              driver: ProviderDriverKind.make("codex"),
              email: "alice@example.com",
              usageLimits: {
                checkedAt: "2026-05-01T10:05:00.000Z",
                windows: [
                  {
                    id: "secondary",
                    kind: "weekly",
                    label: "Weekly",
                    usedPercent: 30,
                    resetsAt: "2026-05-08T00:00:00.000Z",
                    windowDurationMins: 10080,
                  },
                ],
              },
            },
            {
              id: "claude-team.json",
              driver: ProviderDriverKind.make("claudeAgent"),
              email: "team@example.com",
              plan: "Max",
              usageLimits: {
                checkedAt: "2026-05-01T10:05:00.000Z",
                windows: [
                  {
                    id: "seven_day",
                    kind: "weekly",
                    label: "7d",
                    usedPercent: 18,
                    resetsAt: "2026-05-07T00:00:00.000Z",
                    windowDurationMins: 10080,
                  },
                ],
              },
            },
          ],
        },
        {
          id: UsageLimitSourceId.make("http-1"),
          kind: "http",
          label: "Internal Quota",
          checkedAt: "2026-05-01T10:06:00.000Z",
          accounts: [],
          quotaAccounts: [
            {
              id: "pool-a",
              label: "Shared Pool",
              providerInstanceId: codexInstanceId,
              windows: [
                {
                  id: "monthly",
                  kind: "monthly",
                  label: "Monthly",
                  usedPercent: 12,
                  resetsAt: "2026-06-01T00:00:00.000Z",
                },
              ],
            },
          ],
        },
      ];

      const layer = WorkflowUsage.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providers),
            }),
            Layer.mock(UsageLimitSources.UsageLimitSources)({
              current: Effect.succeed(sources),
              refresh: Effect.sync(() => {
                refreshed += 1;
              }),
            }),
          ),
        ),
      );

      const accounts = yield* Effect.flatMap(
        WorkflowUsage.WorkflowUsage,
        (service) => service.limits,
      ).pipe(Effect.provide(layer));

      assert.equal(refreshed, 0);
      assert.deepStrictEqual(accounts, [
        {
          provider: "codex",
          account: "alice@example.com",
          plan: "ChatGPT Plus Subscription",
          source: null,
          checkedAt: "2026-05-01T10:05:00.000Z",
          windows: [
            {
              id: "secondary",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 30,
              resetsAt: "2026-05-08T00:00:00.000Z",
              windowDurationMins: 10080,
            },
          ],
        },
        {
          provider: "claudeAgent",
          account: "team@example.com",
          plan: "Max",
          source: "Team Hub",
          checkedAt: "2026-05-01T10:05:00.000Z",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "7d",
              usedPercent: 18,
              resetsAt: "2026-05-07T00:00:00.000Z",
              windowDurationMins: 10080,
            },
          ],
        },
        {
          provider: "codex",
          account: "Shared Pool",
          plan: null,
          source: "Internal Quota",
          checkedAt: "2026-05-01T10:06:00.000Z",
          windows: [
            {
              id: "monthly",
              kind: "monthly",
              label: "Monthly",
              usedPercent: 12,
              resetsAt: "2026-06-01T00:00:00.000Z",
              windowDurationMins: null,
            },
          ],
        },
      ]);
    }),
);
