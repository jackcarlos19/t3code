// Subscription usage limits as a workflow file sees them: for inside `step` or `onEnd` only.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { checkOptions } from "./options.ts";
import { StepUsage } from "./stepServices.ts";
import type { WorkflowUsage } from "./WorkflowUsage.ts";

const inStepUsage = <A, E>(
  what: string,
  use: (service: WorkflowUsage["Service"]) => Effect.Effect<A, E>,
): Effect.Effect<A, E, StepUsage> =>
  Effect.serviceOption(StepUsage).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.die(new Error(`${what} can only be called inside \`step\` or \`onEnd\`.`)),
        onSome: use,
      }),
    ),
  );

/**
 * Subscription usage limits the server already knows from its providers and configured usage
 * limit sources. Inside `step` or `onEnd` only: limits change over time.
 */
export const usage = {
  limits: (options?: Record<never, never>) => {
    if (options !== undefined) {
      if (options === null || typeof options !== "object" || Array.isArray(options)) {
        throw new Error("usage.limits takes no options.");
      }
      checkOptions("usage.limits", options, []);
    }
    return inStepUsage("usage.limits", (service) => service.limits);
  },
};
