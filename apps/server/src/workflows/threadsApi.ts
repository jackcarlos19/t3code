// Existing threads as a workflow file sees them: listing and queueing user messages inside
// `step` or `onEnd` only.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { checkOptions } from "./options.ts";
import { StepThreads } from "./stepServices.ts";
import type { ThreadListQuery, ThreadSendInput, WorkflowThreads } from "./WorkflowThreads.ts";

const inStepThreads = <A, E>(
  what: string,
  use: (service: WorkflowThreads["Service"]) => Effect.Effect<A, E>,
): Effect.Effect<A, E, StepThreads> =>
  Effect.serviceOption(StepThreads).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.die(new Error(`${what} can only be called inside \`step\` or \`onEnd\`.`)),
        onSome: use,
      }),
    ),
  );

/**
 * Existing threads on this server: list them by project, status, or title, and queue an
 * idempotent user message onto one. Inside `step` or `onEnd` only.
 */
export const threads = {
  list: (query?: ThreadListQuery) => {
    if (
      query !== undefined &&
      (query === null || typeof query !== "object" || Array.isArray(query))
    ) {
      throw new Error("threads.list expects an options object.");
    }
    checkOptions("threads.list", query, ["project", "status", "titleContains", "limit"]);
    return inStepThreads("threads.list", (service) => service.list(query));
  },
  send: (input: ThreadSendInput) => {
    if (
      input === undefined ||
      input === null ||
      typeof input !== "object" ||
      Array.isArray(input)
    ) {
      throw new Error("threads.send expects an object with `thread`, `text`, and `key`.");
    }
    checkOptions("threads.send", input, ["thread", "text", "key", "project"]);
    return inStepThreads("threads.send", (service) => service.send(input));
  },
};
