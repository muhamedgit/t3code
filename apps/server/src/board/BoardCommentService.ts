import {
  BoardRpcError,
  type ProjectId,
  TICKET_COMMENT_PAGE_DEFAULT,
  type Ticket,
  TicketComment,
  TicketCommentAuthorKind,
  TicketCommentConsensus,
  type TicketCommentAddInput,
  type TicketCommentDeleteInput,
  TicketCommentId,
  type TicketCommentListInput,
  type TicketCommentPage,
  TicketId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as BoardStoreMod from "./BoardStore.ts";
import { TicketNotFoundError } from "./BoardService.ts";

export class TicketCommentNotFoundError extends Schema.TaggedError<TicketCommentNotFoundError>()(
  "TicketCommentNotFoundError",
  { commentId: TicketCommentId },
) {
  override get message(): string {
    return `No comment ${this.commentId}.`;
  }
}

export class TicketCommentCursorError extends Schema.TaggedError<TicketCommentCursorError>()(
  "TicketCommentCursorError",
  {},
) {
  override get message(): string {
    return "The comment cursor is not one this server returned. Omit it to start from the newest.";
  }
}

export class TicketKeyNotFoundError extends Schema.TaggedError<TicketKeyNotFoundError>()(
  "TicketKeyNotFoundError",
  { ticketKey: Schema.String },
) {
  override get message(): string {
    return `No ticket ${this.ticketKey} on this project's board.`;
  }
}

export interface TicketContext {
  readonly ticket: Ticket;
  /** Every ticket named in `ticket.links.blockedBy`, archived ones included. */
  readonly blockers: ReadonlyArray<Ticket>;
  readonly commentCount: number;
}

export type BoardCommentServiceError =
  | BoardStoreMod.BoardStoreError
  | TicketNotFoundError
  | TicketCommentNotFoundError
  | TicketCommentCursorError
  | TicketKeyNotFoundError;

/** The wire error clients and agents see for a comment failure. */
export const toBoardCommentRpcError = (error: BoardCommentServiceError): BoardRpcError =>
  new BoardRpcError({
    kind:
      error._tag === "BoardStoreError"
        ? "failed"
        : error._tag === "TicketCommentCursorError"
          ? "failed"
          : "not_found",
    reason: error.message,
  });

/** Who writes a comment is set by the caller's transport, so it is not part of the wire input. */
export interface AddCommentInput extends TicketCommentAddInput {
  readonly authorKind: TicketCommentAuthorKind;
  readonly authorLabel: string;
}

export class BoardCommentService extends Context.Service<
  BoardCommentService,
  {
    readonly addComment: (
      input: AddCommentInput,
    ) => Effect.Effect<TicketComment, BoardCommentServiceError>;
    /**
     * Soft delete: the row stays, the comment is never listed again. Deleting twice is a no-op.
     * Returns the ticket the comment was on, so a caller can refresh what shows its count.
     */
    readonly deleteComment: (
      input: TicketCommentDeleteInput,
    ) => Effect.Effect<TicketId, BoardCommentServiceError>;
    /** Newest first. Deleted comments are neither returned nor counted toward the page. */
    readonly listComments: (
      input: TicketCommentListInput,
    ) => Effect.Effect<TicketCommentPage, BoardCommentServiceError>;
    /** A ticket by its key on a project's board, archived or not. Never creates a board. */
    readonly findTicketByKey: (input: {
      readonly projectId: ProjectId;
      readonly ticketKey: string;
    }) => Effect.Effect<Ticket, BoardCommentServiceError>;
    /** A ticket by key with what presenting it needs: its blockers and its live comment count. */
    readonly findTicketContext: (input: {
      readonly projectId: ProjectId;
      readonly ticketKey: string;
    }) => Effect.Effect<TicketContext, BoardCommentServiceError>;
  }
>()("t3/board/BoardCommentService") {}

const CommentDbRow = Schema.Struct({
  ...TicketComment.fields,
  consensus: Schema.NullOr(Schema.fromJsonString(TicketCommentConsensus)),
});

/** A cursor is the last comment returned: its timestamp, then its id to break ties. */
const encodeCursor = (comment: TicketComment) => `${comment.createdAt}|${comment.id}`;

const decodeCursor = (cursor: string) => {
  const split = cursor.indexOf("|");
  if (split <= 0 || split === cursor.length - 1) return Option.none();
  return Option.some({ createdAt: cursor.slice(0, split), commentId: cursor.slice(split + 1) });
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BoardStoreMod.BoardStore;
  const encodeConsensus = Schema.encodeEffect(Schema.fromJsonString(TicketCommentConsensus));

  const mapError =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) => new BoardStoreMod.BoardStoreError({ operation, cause })),
      );

  const selectComments = SqlSchema.findAll({
    Request: Schema.Struct({
      ticketId: TicketId,
      before: Schema.optional(
        Schema.Struct({ createdAt: Schema.String, commentId: Schema.String }),
      ),
      limit: Schema.Int,
    }),
    Result: CommentDbRow,
    execute: (request) => sql`
      SELECT
        comment_id AS "id",
        ticket_id AS "ticketId",
        author_kind AS "authorKind",
        author_label AS "authorLabel",
        body,
        consensus_json AS "consensus",
        created_at AS "createdAt"
      FROM board_ticket_comments
      WHERE ${sql.and([
        sql`ticket_id = ${request.ticketId}`,
        sql`deleted_at IS NULL`,
        ...(request.before === undefined
          ? []
          : [
              sql`(created_at < ${request.before.createdAt}
                OR (created_at = ${request.before.createdAt} AND comment_id < ${request.before.commentId}))`,
            ]),
      ])}
      ORDER BY created_at DESC, comment_id DESC
      LIMIT ${request.limit}
    `,
  });

  const requireTicket = (ticketId: TicketId) =>
    store.getTicket(ticketId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new TicketNotFoundError({ ticketId })),
          onSome: Effect.succeed,
        }),
      ),
    );

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const addComment = Effect.fn("BoardCommentService.addComment")(function* (
    input: AddCommentInput,
  ) {
    yield* requireTicket(input.ticketId);
    const token = yield* Effect.map(
      Effect.all(
        Array.from({ length: 16 }, () => Random.nextIntBetween(0, 256, { halfOpen: true })),
      ),
      (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    );
    const comment: TicketComment = {
      id: TicketCommentId.make(`comment_${token}`),
      ticketId: input.ticketId,
      authorKind: input.authorKind,
      authorLabel: TrimmedNonEmptyString.make(input.authorLabel),
      body: input.body,
      consensus: input.consensus ?? null,
      createdAt: yield* nowIso,
    };
    const consensusJson =
      comment.consensus === null
        ? null
        : yield* encodeConsensus(comment.consensus).pipe(mapError("addComment"));
    // A structured verdict also becomes the ticket's current consensus; both land or neither does.
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO board_ticket_comments (
              comment_id, ticket_id, author_kind, author_label, body, consensus_json, created_at
            )
            VALUES (
              ${comment.id}, ${comment.ticketId}, ${comment.authorKind}, ${comment.authorLabel},
              ${comment.body}, ${consensusJson}, ${comment.createdAt}
            )
          `;
          if (consensusJson !== null) {
            yield* sql`
              UPDATE scrum_tickets SET consensus_json = ${consensusJson}
              WHERE ticket_id = ${comment.ticketId}
            `;
          }
        }),
      )
      .pipe(mapError("addComment"));
    return comment;
  });

  const deleteComment = Effect.fn("BoardCommentService.deleteComment")(function* (
    input: TicketCommentDeleteInput,
  ) {
    const rows = yield* sql<{ readonly ticketId: TicketId }>`
      SELECT ticket_id AS "ticketId" FROM board_ticket_comments
      WHERE comment_id = ${input.commentId}
    `.pipe(NodeSqliteClient.readOnly, mapError("deleteComment"));
    const found = rows[0];
    if (found === undefined)
      return yield* new TicketCommentNotFoundError({ commentId: input.commentId });
    const now = yield* nowIso;
    yield* sql`
      UPDATE board_ticket_comments SET deleted_at = ${now}
      WHERE comment_id = ${input.commentId} AND deleted_at IS NULL
    `.pipe(mapError("deleteComment"));
    return found.ticketId;
  });

  const listComments = Effect.fn("BoardCommentService.listComments")(function* (
    input: TicketCommentListInput,
  ) {
    yield* requireTicket(input.ticketId);
    const before = input.cursor === undefined ? Option.none() : decodeCursor(input.cursor);
    if (input.cursor !== undefined && Option.isNone(before)) {
      return yield* new TicketCommentCursorError();
    }
    const limit = input.limit ?? TICKET_COMMENT_PAGE_DEFAULT;
    // One extra row says whether another page exists, so a last page carries no cursor.
    const rows = yield* selectComments({
      ticketId: input.ticketId,
      ...(Option.isSome(before) ? { before: before.value } : {}),
      limit: limit + 1,
    }).pipe(NodeSqliteClient.readOnly, mapError("listComments"));
    const comments = rows.slice(0, limit);
    const last = comments.at(-1);
    return {
      comments,
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last) : null,
    } satisfies TicketCommentPage;
  });

  const findInBoard = Effect.fn("BoardCommentService.findInBoard")(function* (input: {
    readonly projectId: ProjectId;
    readonly ticketKey: string;
  }) {
    const board = yield* store.getBoardByProject(input.projectId);
    if (Option.isNone(board))
      return yield* new TicketKeyNotFoundError({ ticketKey: input.ticketKey });
    const tickets = yield* store.listTickets(board.value.id, { includeArchived: true });
    const wanted = input.ticketKey.trim().toLowerCase();
    // An exact key wins; a differently cased one still finds its ticket.
    const found =
      tickets.find((ticket) => ticket.key === input.ticketKey) ??
      tickets.find((ticket) => ticket.key.toLowerCase() === wanted);
    if (found === undefined)
      return yield* new TicketKeyNotFoundError({ ticketKey: input.ticketKey });
    return { boardId: board.value.id, tickets, found };
  });

  const findTicketByKey = Effect.fn("BoardCommentService.findTicketByKey")(function* (input: {
    readonly projectId: ProjectId;
    readonly ticketKey: string;
  }) {
    return (yield* findInBoard(input)).found;
  });

  const findTicketContext = Effect.fn("BoardCommentService.findTicketContext")(function* (input: {
    readonly projectId: ProjectId;
    readonly ticketKey: string;
  }) {
    const { boardId, tickets, found } = yield* findInBoard(input);
    const blockerIds = new Set(found.links.blockedBy ?? []);
    const counts = yield* store.countComments(boardId);
    return {
      ticket: found,
      blockers: tickets.filter((ticket) => blockerIds.has(ticket.id)),
      commentCount: counts.get(found.id) ?? 0,
    } satisfies TicketContext;
  });

  return BoardCommentService.of({
    addComment,
    deleteComment,
    listComments,
    findTicketByKey,
    findTicketContext,
  });
});

export const layer = Layer.effect(BoardCommentService, make).pipe(
  Layer.provide(BoardStoreMod.layer),
);
