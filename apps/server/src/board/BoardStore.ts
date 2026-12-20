import {
  Board,
  BoardId,
  IsoDateTime,
  ProjectId,
  Sprint,
  SprintId,
  Ticket,
  TicketCommentConsensus,
  TicketId,
  TicketLabel,
  TicketLinks,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

export class BoardStoreError extends Schema.TaggedError<BoardStoreError>()("BoardStoreError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Board store operation '${this.operation}' failed.`;
  }
}

export const BoardRow = Schema.Struct({
  ...Board.fields,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type BoardRow = typeof BoardRow.Type;

export const SprintRow = Schema.Struct({
  ...Sprint.fields,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type SprintRow = typeof SprintRow.Type;

// A ticket row is exactly a contract Ticket (it already carries `archivedAt`).
export const TicketRow = Schema.Struct({ ...Ticket.fields });
export type TicketRow = typeof TicketRow.Type;

const BoardDbRow = Schema.Struct({ ...BoardRow.fields });
const SprintDbRow = Schema.Struct({ ...SprintRow.fields });
// consensus_json is not part of a write: only a structured comment or an explicit clear changes it,
// so a move or edit that read the ticket earlier cannot overwrite a verdict that landed since.
const TicketWriteRow = Schema.Struct({
  ...TicketRow.fields,
  labels: Schema.fromJsonString(Schema.Array(TicketLabel)),
  links: Schema.fromJsonString(TicketLinks),
});
const TicketDbRow = Schema.Struct({
  ...TicketWriteRow.fields,
  consensus: Schema.NullOr(Schema.fromJsonString(TicketCommentConsensus)),
});

function toTicketRow(row: typeof TicketDbRow.Type): TicketRow {
  const { consensus, ...ticket } = row;
  return consensus === null ? ticket : { ...ticket, consensus };
}

function toBoard(row: BoardRow): Board {
  const { deletedAt, ...board } = row;
  void deletedAt;
  return board;
}

function toSprint(row: SprintRow): Sprint {
  const { deletedAt, ...sprint } = row;
  void deletedAt;
  return sprint;
}

export class BoardStore extends Context.Service<
  BoardStore,
  {
    readonly getBoard: (
      boardId: BoardId,
    ) => Effect.Effect<Option.Option<BoardRow>, BoardStoreError>;
    readonly getBoardByProject: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<BoardRow>, BoardStoreError>;
    readonly upsertBoard: (row: BoardRow) => Effect.Effect<void, BoardStoreError>;
    readonly toBoard: (row: BoardRow) => Board;
    readonly getSprint: (
      sprintId: SprintId,
    ) => Effect.Effect<Option.Option<SprintRow>, BoardStoreError>;
    readonly listSprints: (
      boardId: BoardId,
    ) => Effect.Effect<ReadonlyArray<SprintRow>, BoardStoreError>;
    readonly upsertSprint: (row: SprintRow) => Effect.Effect<void, BoardStoreError>;
    readonly toSprint: (row: SprintRow) => Sprint;
    readonly getTicket: (
      ticketId: TicketId,
    ) => Effect.Effect<Option.Option<TicketRow>, BoardStoreError>;
    readonly listTickets: (
      boardId: BoardId,
      options?: { readonly includeArchived?: boolean },
    ) => Effect.Effect<ReadonlyArray<TicketRow>, BoardStoreError>;
    /** Writes every field but the consensus state, which only `clearTicketConsensus` changes here. */
    readonly upsertTicket: (row: TicketRow) => Effect.Effect<void, BoardStoreError>;
    /** Every ticket on the board, archived ones too, that links this thread. */
    readonly listTicketIdsLinkingThread: (
      boardId: BoardId,
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<TicketId>, BoardStoreError>;
    readonly clearTicketConsensus: (ticketId: TicketId) => Effect.Effect<void, BoardStoreError>;
    /** Live (not deleted) comments per ticket, in one query. Tickets without any are absent. */
    readonly countComments: (
      boardId: BoardId,
    ) => Effect.Effect<ReadonlyMap<TicketId, number>, BoardStoreError>;
    /** Which of these threads still exist, and whether each is archived. Missing ids are purged. */
    readonly listThreadStates: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ReadonlyArray<ThreadStateRow>, BoardStoreError>;
  }
>()("t3/board/BoardStore") {}

export const ThreadStateRow = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  archivedAt: Schema.NullOr(IsoDateTime),
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type ThreadStateRow = typeof ThreadStateRow.Type;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const encodeTicket = Schema.encodeEffect(TicketWriteRow);

  const mapError =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.mapError((cause) => new BoardStoreError({ operation, cause })));

  const selectBoards = SqlSchema.findAll({
    Request: Schema.Struct({
      boardId: Schema.optional(BoardId),
      projectId: Schema.optional(ProjectId),
    }),
    Result: BoardDbRow,
    execute: (request) => sql`
      SELECT
        board_id AS "id",
        project_id AS "projectId",
        name,
        key_prefix AS "keyPrefix",
        next_key_seq AS "nextKeySeq",
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        deleted_at AS "deletedAt"
      FROM scrum_boards
      WHERE ${sql.and([
        sql`deleted_at IS NULL`,
        ...(request.boardId === undefined ? [] : [sql`board_id = ${request.boardId}`]),
        ...(request.projectId === undefined ? [] : [sql`project_id = ${request.projectId}`]),
      ])}
      ORDER BY created_at ASC, board_id ASC
    `,
  });

  const upsertBoardRow = (row: BoardRow) => sql`
    INSERT INTO scrum_boards (
      board_id, project_id, name, key_prefix, next_key_seq, created_at, updated_at, deleted_at
    )
    VALUES (
      ${row.id}, ${row.projectId}, ${row.name}, ${row.keyPrefix}, ${row.nextKeySeq},
      ${row.createdAt}, ${row.updatedAt}, ${row.deletedAt}
    )
    ON CONFLICT (board_id) DO UPDATE SET
      name = excluded.name,
      key_prefix = excluded.key_prefix,
      next_key_seq = excluded.next_key_seq,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
  `;

  const getBoard = (boardId: BoardId) =>
    selectBoards({ boardId }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => Option.fromUndefinedOr(rows[0])),
      mapError("getBoard"),
    );

  const getBoardByProject = (projectId: ProjectId) =>
    selectBoards({ projectId }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => Option.fromUndefinedOr(rows[0])),
      mapError("getBoardByProject"),
    );

  const selectSprints = SqlSchema.findAll({
    Request: Schema.Struct({
      boardId: Schema.optional(BoardId),
      sprintId: Schema.optional(SprintId),
      includeDeleted: Schema.Boolean,
    }),
    Result: SprintDbRow,
    execute: (request) => sql`
      SELECT
        sprint_id AS "id",
        board_id AS "boardId",
        name,
        goal,
        state,
        starts_at AS "startsAt",
        ends_at AS "endsAt",
        sort_order AS "order",
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        deleted_at AS "deletedAt"
      FROM scrum_sprints
      WHERE ${sql.and([
        ...(request.includeDeleted ? [] : [sql`deleted_at IS NULL`]),
        ...(request.boardId === undefined ? [] : [sql`board_id = ${request.boardId}`]),
        ...(request.sprintId === undefined ? [] : [sql`sprint_id = ${request.sprintId}`]),
      ])}
      ORDER BY sort_order ASC, created_at ASC
    `,
  });

  const upsertSprintRow = (row: SprintRow) => sql`
    INSERT INTO scrum_sprints (
      sprint_id, board_id, name, goal, state, starts_at, ends_at, sort_order,
      created_at, updated_at, deleted_at
    )
    VALUES (
      ${row.id}, ${row.boardId}, ${row.name}, ${row.goal}, ${row.state},
      ${row.startsAt}, ${row.endsAt}, ${row.order}, ${row.createdAt}, ${row.updatedAt},
      ${row.deletedAt}
    )
    ON CONFLICT (sprint_id) DO UPDATE SET
      name = excluded.name,
      goal = excluded.goal,
      state = excluded.state,
      starts_at = excluded.starts_at,
      ends_at = excluded.ends_at,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
  `;

  const getSprint = (sprintId: SprintId) =>
    selectSprints({ sprintId, includeDeleted: true }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => Option.fromUndefinedOr(rows[0])),
      mapError("getSprint"),
    );

  const listSprints = (boardId: BoardId) =>
    selectSprints({ boardId, includeDeleted: false }).pipe(
      NodeSqliteClient.readOnly,
      mapError("listSprints"),
    );

  const selectTickets = SqlSchema.findAll({
    Request: Schema.Struct({
      boardId: Schema.optional(BoardId),
      ticketId: Schema.optional(TicketId),
      includeArchived: Schema.Boolean,
    }),
    Result: TicketDbRow,
    execute: (request) => sql`
      SELECT
        ticket_id AS "id",
        board_id AS "boardId",
        ticket_key AS "key",
        title,
        description,
        status,
        priority,
        labels_json AS "labels",
        sprint_id AS "sprintId",
        sort_order AS "order",
        links_json AS "links",
        created_at AS "createdAt",
        updated_at AS "updatedAt",
        archived_at AS "archivedAt",
        consensus_json AS "consensus"
      FROM scrum_tickets
      WHERE ${sql.and([
        ...(request.includeArchived ? [] : [sql`archived_at IS NULL`]),
        ...(request.boardId === undefined ? [] : [sql`board_id = ${request.boardId}`]),
        ...(request.ticketId === undefined ? [] : [sql`ticket_id = ${request.ticketId}`]),
      ])}
      ORDER BY sort_order ASC, created_at ASC
    `,
  });

  const upsertTicketRow = (row: TicketRow) =>
    encodeTicket(row).pipe(
      Effect.flatMap(
        (encoded) => sql`
          INSERT INTO scrum_tickets (
            ticket_id, board_id, ticket_key, title, description, status, priority,
            labels_json, sprint_id, sort_order, links_json, created_at, updated_at, archived_at
          )
          VALUES (
            ${encoded.id}, ${encoded.boardId}, ${encoded.key}, ${encoded.title},
            ${encoded.description}, ${encoded.status}, ${encoded.priority}, ${encoded.labels},
            ${encoded.sprintId}, ${encoded.order}, ${encoded.links}, ${encoded.createdAt},
            ${encoded.updatedAt}, ${encoded.archivedAt}
          )
          ON CONFLICT (ticket_id) DO UPDATE SET
            ticket_key = excluded.ticket_key,
            title = excluded.title,
            description = excluded.description,
            status = excluded.status,
            priority = excluded.priority,
            labels_json = excluded.labels_json,
            sprint_id = excluded.sprint_id,
            sort_order = excluded.sort_order,
            links_json = excluded.links_json,
            updated_at = excluded.updated_at,
            archived_at = excluded.archived_at
        `,
      ),
      mapError("upsertTicket"),
    );

  const getTicket = (ticketId: TicketId) =>
    selectTickets({ ticketId, includeArchived: true }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => Option.fromUndefinedOr(rows[0]).pipe(Option.map(toTicketRow))),
      mapError("getTicket"),
    );

  const listTickets = (boardId: BoardId, options?: { readonly includeArchived?: boolean }) =>
    selectTickets({ boardId, includeArchived: options?.includeArchived === true }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows.map(toTicketRow)),
      mapError("listTickets"),
    );

  const selectThreadStates = SqlSchema.findAll({
    Request: Schema.Array(ThreadId),
    Result: ThreadStateRow,
    execute: (threadIds) => sql`
      SELECT
        thread_id AS "threadId",
        title,
        archived_at AS "archivedAt",
        deleted_at AS "deletedAt"
      FROM orchestration_v2_projection_threads
      WHERE thread_id IN ${sql.in(threadIds)}
    `,
  });

  const listThreadStates = (threadIds: ReadonlyArray<ThreadId>) =>
    threadIds.length === 0
      ? Effect.succeed([])
      : selectThreadStates(threadIds).pipe(NodeSqliteClient.readOnly, mapError("listThreadStates"));

  const selectTicketIdsLinkingThread = SqlSchema.findAll({
    Request: Schema.Struct({ boardId: BoardId, threadId: ThreadId }),
    Result: Schema.Struct({ ticketId: TicketId }),
    execute: ({ boardId, threadId }) => sql`
      SELECT ticket_id AS "ticketId"
      FROM scrum_tickets, json_each(links_json, '$.threads') AS j
      WHERE board_id = ${boardId} AND j.value = ${threadId}
    `,
  });

  const listTicketIdsLinkingThread = (boardId: BoardId, threadId: ThreadId) =>
    selectTicketIdsLinkingThread({ boardId, threadId }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows.map((row) => row.ticketId)),
      mapError("listTicketIdsLinkingThread"),
    );

  const selectCommentCounts = SqlSchema.findAll({
    Request: BoardId,
    Result: Schema.Struct({ ticketId: TicketId, count: Schema.Int }),
    execute: (boardId) => sql`
      SELECT comment.ticket_id AS "ticketId", COUNT(*) AS "count"
      FROM board_ticket_comments AS comment
      JOIN scrum_tickets AS ticket ON ticket.ticket_id = comment.ticket_id
      WHERE ticket.board_id = ${boardId} AND comment.deleted_at IS NULL
      GROUP BY comment.ticket_id
    `,
  });

  const countComments = (boardId: BoardId) =>
    selectCommentCounts(boardId).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => new Map(rows.map((row) => [row.ticketId, row.count]))),
      mapError("countComments"),
    );

  return BoardStore.of({
    countComments,
    listTicketIdsLinkingThread,
    listThreadStates,
    getBoard,
    getBoardByProject,
    upsertBoard: Effect.fn("BoardStore.upsertBoard")(function* (row: BoardRow) {
      yield* upsertBoardRow(row).pipe(mapError("upsertBoard"));
    }),
    toBoard,
    getSprint,
    listSprints,
    upsertSprint: Effect.fn("BoardStore.upsertSprint")(function* (row: SprintRow) {
      yield* upsertSprintRow(row).pipe(mapError("upsertSprint"));
    }),
    toSprint,
    getTicket,
    listTickets,
    upsertTicket: Effect.fn("BoardStore.upsertTicket")(function* (row: TicketRow) {
      yield* upsertTicketRow(row);
    }),
    clearTicketConsensus: Effect.fn("BoardStore.clearTicketConsensus")(function* (
      ticketId: TicketId,
    ) {
      yield* sql`UPDATE scrum_tickets SET consensus_json = NULL WHERE ticket_id = ${ticketId}`.pipe(
        mapError("clearTicketConsensus"),
      );
    }),
  });
});

export const layer = Layer.effect(BoardStore, make);
