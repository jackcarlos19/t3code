import * as Context from "effect/Context";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { ProjectId, PullRequestReviewGuide, ThreadPullRequestKey } from "@t3tools/contracts";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type PullRequestReviewGuideRepositoryError,
} from "./Errors.ts";

const GuideRow = Schema.Struct({
  guide: Schema.fromJsonString(PullRequestReviewGuide),
});

export class PullRequestReviewGuideRepository extends Context.Service<
  PullRequestReviewGuideRepository,
  {
    readonly get: (
      key: ThreadPullRequestKey,
      projectId?: ProjectId,
    ) => Effect.Effect<
      Option.Option<PullRequestReviewGuide>,
      PullRequestReviewGuideRepositoryError
    >;
    readonly put: (
      key: ThreadPullRequestKey,
      guide: PullRequestReviewGuide,
      projectId: ProjectId,
    ) => Effect.Effect<void, PullRequestReviewGuideRepositoryError>;
  }
>()("t3/persistence/PullRequestReviewGuides/PullRequestReviewGuideRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const findGuide = SqlSchema.findOneOption({
    Request: Schema.Struct({
      ...ThreadPullRequestKey.fields,
      projectId: Schema.optionalKey(ProjectId),
    }),
    Result: GuideRow,
    execute: ({ host, repository, number, projectId }) =>
      projectId !== undefined
        ? sql`
            SELECT guide_json AS guide FROM project_pull_request_review_guides
            WHERE host = ${host} AND repository = ${repository} AND number = ${number}
              AND project_id = ${projectId}
          `
        : sql`
            SELECT guide_json AS guide FROM (
              SELECT guide_json, project_id FROM project_pull_request_review_guides
              WHERE host = ${host} AND repository = ${repository} AND number = ${number}
              UNION ALL
              SELECT guide_json, NULL AS project_id FROM pull_request_review_guides
              WHERE host = ${host} AND repository = ${repository} AND number = ${number}
            )
            ORDER BY julianday(json_extract(guide_json, '$.generatedAt')) DESC, project_id DESC
            LIMIT 1
          `,
  });
  const encodeGuide = Schema.encodeEffect(Schema.fromJsonString(PullRequestReviewGuide));

  return PullRequestReviewGuideRepository.of({
    get: Effect.fn("PullRequestReviewGuideRepository.get")(function (key, projectId) {
      return findGuide({ ...key, ...(projectId === undefined ? {} : { projectId }) }).pipe(
        NodeSqliteClient.readOnly,
        Effect.map(Option.map((row) => row.guide)),
        Effect.mapError((cause) =>
          Schema.isSchemaError(cause)
            ? PersistenceDecodeError.fromSchemaError("PullRequestReviewGuide", cause)
            : new PersistenceSqlError({ operation: "getPullRequestReviewGuide", cause }),
        ),
      );
    }),
    put: Effect.fn("PullRequestReviewGuideRepository.put")(function (key, guide, projectId) {
      return encodeGuide(guide).pipe(
        Effect.mapError((cause) =>
          PersistenceDecodeError.fromSchemaError("PullRequestReviewGuide", cause),
        ),
        Effect.flatMap((guideJson) =>
          sql`
            INSERT INTO project_pull_request_review_guides (host, repository, number, project_id, guide_json)
            VALUES (${key.host}, ${key.repository}, ${key.number}, ${projectId}, ${guideJson})
            ON CONFLICT (host, repository, number, project_id) DO UPDATE SET guide_json = excluded.guide_json
          `.pipe(
            Effect.mapError(
              (cause) => new PersistenceSqlError({ operation: "putPullRequestReviewGuide", cause }),
            ),
          ),
        ),
        Effect.asVoid,
      );
    }),
  });
});

export const layer = Layer.effect(PullRequestReviewGuideRepository, make);
