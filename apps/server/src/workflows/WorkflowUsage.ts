// Subscription usage limits for workflows: the windows the server already knows from its
// providers and configured usage limit sources, with no new scraping or refresh.
import { EnvironmentId } from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  type LimitPresentations,
  sortUsageWindows,
} from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";

export class WorkflowUsageError extends Schema.TaggedError<WorkflowUsageError>()(
  "WorkflowUsageError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export const UsageLimitWindow = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["session", "weekly", "monthly", "other"]),
  label: Schema.String,
  usedPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.String),
  windowDurationMins: Schema.NullOr(Schema.Number),
});
export type UsageLimitWindow = typeof UsageLimitWindow.Type;

export const UsageLimitAccount = Schema.Struct({
  provider: Schema.String,
  account: Schema.String,
  plan: Schema.NullOr(Schema.String),
  source: Schema.NullOr(Schema.String),
  checkedAt: Schema.String,
  windows: Schema.Array(UsageLimitWindow),
});
export type UsageLimitAccount = typeof UsageLimitAccount.Type;

export class WorkflowUsage extends Context.Service<
  WorkflowUsage,
  {
    readonly limits: Effect.Effect<ReadonlyArray<UsageLimitAccount>, WorkflowUsageError>;
  }
>()("t3/workflows/WorkflowUsage") {}

export const unavailable = WorkflowUsage.of({
  limits: Effect.fail(
    new WorkflowUsageError({
      reason: "Usage limits are not available to workflows on this server.",
    }),
  ),
});

// collectLimitAccounts keys its input by environment; workflows read this server only.
const LOCAL_ENVIRONMENT_ID = EnvironmentId.make("local");

const make = Effect.gen(function* () {
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;

  const limits = Effect.fn("WorkflowUsage.limits")(function* () {
    const currentProviders = yield* providers.getProviders;
    const currentSources = yield* usageLimitSources.current;
    const presentations: LimitPresentations = new Map([
      [
        LOCAL_ENVIRONMENT_ID,
        {
          entry: { target: { label: "local" } },
          serverConfig: {
            providers: currentProviders,
            usageLimitSources: currentSources,
          },
        },
      ],
    ]);

    const accounts: Array<UsageLimitAccount> = collectLimitAccounts(presentations).map(
      (account) => ({
        provider: account.driver,
        account: account.email ?? account.displayName ?? account.key,
        plan: account.plan ?? null,
        source: account.sourceLabel,
        checkedAt: account.limits.checkedAt,
        windows: sortUsageWindows(account.driver, account.limits.windows).map((window) => ({
          id: window.id,
          kind: window.kind,
          label: window.label,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt ?? null,
          windowDurationMins: window.windowDurationMins ?? null,
        })),
      }),
    );

    const providerByInstanceId = new Map(
      currentProviders.map((provider) => [provider.instanceId, provider] as const),
    );
    for (const source of collectHttpQuotaSources(presentations)) {
      for (const quotaAccount of source.quotaAccounts ?? []) {
        if (quotaAccount.windows.length === 0) continue;
        const linked =
          quotaAccount.providerInstanceId === undefined
            ? undefined
            : providerByInstanceId.get(quotaAccount.providerInstanceId);
        accounts.push({
          provider: linked?.driver ?? source.label,
          account: quotaAccount.label,
          plan: null,
          source: source.label,
          checkedAt: source.checkedAt,
          windows: quotaAccount.windows.map((window) => ({
            id: window.id,
            kind: window.kind,
            label: window.label,
            usedPercent: window.usedPercent,
            resetsAt: window.resetsAt ?? null,
            windowDurationMins: null,
          })),
        });
      }
    }

    return accounts;
  });

  return WorkflowUsage.of({ limits: limits() });
});

export const layer = Layer.effect(WorkflowUsage, make);
