import {
  type Board,
  BoardEnsureInput,
  BoardId,
  type BoardState,
  type ProjectId,
  DEFAULT_TICKET_KEY_PREFIX,
  type Sprint,
  SprintCreateInput,
  SprintId,
  SprintUpdateInput,
  type Ticket,
  TicketArchiveInput,
  TicketCreateInput,
  TicketId,
  TicketKey,
  TicketLinkInput,
  TicketMoveInput,
  type TicketLinks,
  type TicketStatus,
  type TicketThreadStatesResult,
  TicketUpdateInput,
  ThreadId,
  type ThreadPullRequestKey,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import * as BoardStoreMod from "./BoardStore.ts";
import type { BoardRow, TicketRow } from "./BoardStore.ts";

/** 128 bits of randomness as hex, for an id suffix. Uses Effect's Random, not node:crypto. */
const randomToken = Effect.map(
  Effect.all(Array.from({ length: 16 }, () => Random.nextIntBetween(0, 256, { halfOpen: true }))),
  (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(""),
);

export class BoardNotFoundError extends Schema.TaggedError<BoardNotFoundError>()(
  "BoardNotFoundError",
  { boardId: BoardId },
) {
  override get message(): string {
    return `No board ${this.boardId}.`;
  }
}

export class TicketNotFoundError extends Schema.TaggedError<TicketNotFoundError>()(
  "TicketNotFoundError",
  { ticketId: TicketId },
) {
  override get message(): string {
    return `No ticket ${this.ticketId}.`;
  }
}

export class SprintNotFoundError extends Schema.TaggedError<SprintNotFoundError>()(
  "SprintNotFoundError",
  { sprintId: SprintId },
) {
  override get message(): string {
    return `No sprint ${this.sprintId}.`;
  }
}

/** A sprint change the board's rules refuse, such as a second active sprint. */
export class SprintConflictError extends Schema.TaggedError<SprintConflictError>()(
  "SprintConflictError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** A blocker the board's rules refuse: the ticket itself, another board's ticket, or a cycle. */
export class TicketBlockedByError extends Schema.TaggedError<TicketBlockedByError>()(
  "TicketBlockedByError",
  {
    problem: Schema.Literals(["self", "other_board", "cycle"]),
    ticketId: TicketId,
    blockerId: TicketId,
  },
) {
  override get message(): string {
    switch (this.problem) {
      case "self":
        return `Ticket ${this.ticketId} cannot block itself.`;
      case "other_board":
        return `Ticket ${this.blockerId} is on another project's board.`;
      case "cycle":
        return `Ticket ${this.blockerId} is already blocked by ${this.ticketId}, directly or through other tickets.`;
    }
  }
}

export type BoardServiceError =
  | BoardStoreMod.BoardStoreError
  | BoardNotFoundError
  | TicketNotFoundError
  | SprintNotFoundError
  | SprintConflictError
  | TicketBlockedByError;

function samePr(a: ThreadPullRequestKey, b: ThreadPullRequestKey): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeLinks(
  current: TicketLinks,
  input: {
    readonly addThreads?: ReadonlyArray<ThreadId> | undefined;
    readonly removeThreads?: ReadonlyArray<ThreadId> | undefined;
    readonly addPullRequests?: ReadonlyArray<ThreadPullRequestKey> | undefined;
    readonly removePullRequests?: ReadonlyArray<ThreadPullRequestKey> | undefined;
    readonly addBlockedBy?: ReadonlyArray<TicketId> | undefined;
    readonly removeBlockedBy?: ReadonlyArray<TicketId> | undefined;
  },
): TicketLinks {
  const removeThreads = new Set(input.removeThreads ?? []);
  const threads = Array.from(
    new Set([...current.threads.filter((t) => !removeThreads.has(t)), ...(input.addThreads ?? [])]),
  );
  const removePrs = input.removePullRequests ?? [];
  const keptPrs = current.pullRequests.filter((p) => !removePrs.some((r) => samePr(r, p)));
  const pullRequests: ThreadPullRequestKey[] = [...keptPrs];
  for (const pr of input.addPullRequests ?? []) {
    if (!pullRequests.some((p) => samePr(p, pr))) pullRequests.push(pr);
  }
  const removeBlockers = new Set(input.removeBlockedBy ?? []);
  const blockedBy = Array.from(
    new Set([
      ...(current.blockedBy ?? []).filter((id) => !removeBlockers.has(id)),
      ...(input.addBlockedBy ?? []),
    ]),
  );
  return { threads, pullRequests, ...(blockedBy.length > 0 ? { blockedBy } : {}) };
}

/** Whether `target` is reachable from `from` by following blockedBy edges. */
function reachesThroughBlockers(
  edges: ReadonlyMap<TicketId, ReadonlyArray<TicketId>>,
  from: TicketId,
  target: TicketId,
): boolean {
  const seen = new Set<TicketId>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(edges.get(id) ?? []));
  }
  return false;
}

/**
 * A short ticket key prefix from a project's name: initials for three words or more, else the
 * first word's first three letters plus the initials of the rest (`PwnPilot` gives `PWNP`,
 * `sentineldev-scratch` gives `SENS`). Falls back to the default when nothing usable is left.
 */
export function ticketKeyPrefix(projectTitle: string): string {
  const words = projectTitle
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0);
  const [first = "", ...rest] = words;
  const prefix = (
    words.length >= 3
      ? words.map((word) => word[0]).join("")
      : first.slice(0, 3) + rest.map((word) => word[0]).join("")
  )
    .toUpperCase()
    .slice(0, 5);
  return prefix.length >= 2 ? prefix : DEFAULT_TICKET_KEY_PREFIX;
}

/** Column order: position first, then age, so tickets that share a position keep a stable order. */
function byColumnOrder(a: TicketRow, b: TicketRow): number {
  return a.order - b.order || a.createdAt.localeCompare(b.createdAt);
}

/** End-of-column order: one past the current maximum, so a new ticket lands last. */
function nextOrder(rows: ReadonlyArray<{ readonly order: number }>): number {
  return rows.reduce((max, row) => Math.max(max, row.order + 1), 0);
}

export interface BoardStateOptions {
  /** Include archived tickets; the live board leaves them out. */
  readonly includeArchived?: boolean;
}

export class BoardService extends Context.Service<
  BoardService,
  {
    readonly ensureBoard: (input: BoardEnsureInput) => Effect.Effect<Board, BoardServiceError>;
    readonly getState: (
      boardId: BoardId,
      options?: BoardStateOptions,
    ) => Effect.Effect<Option.Option<BoardState>, BoardServiceError>;
    readonly getStateByProject: (
      projectId: BoardEnsureInput["projectId"],
    ) => Effect.Effect<Option.Option<BoardState>, BoardServiceError>;
    readonly projectOf: (
      boardId: BoardId,
    ) => Effect.Effect<Option.Option<ProjectId>, BoardServiceError>;
    /** The project whose board holds this ticket, archived or not. */
    readonly projectOfTicket: (
      ticketId: TicketId,
    ) => Effect.Effect<Option.Option<ProjectId>, BoardServiceError>;
    readonly createTicket: (input: TicketCreateInput) => Effect.Effect<Ticket, BoardServiceError>;
    readonly updateTicket: (input: TicketUpdateInput) => Effect.Effect<Ticket, BoardServiceError>;
    readonly moveTicket: (input: TicketMoveInput) => Effect.Effect<Ticket, BoardServiceError>;
    readonly linkTicket: (input: TicketLinkInput) => Effect.Effect<Ticket, BoardServiceError>;
    readonly archiveTicket: (input: TicketArchiveInput) => Effect.Effect<Ticket, BoardServiceError>;
    readonly ticketThreadStates: (
      ticketId: TicketId,
    ) => Effect.Effect<TicketThreadStatesResult, BoardServiceError>;
    readonly createSprint: (input: SprintCreateInput) => Effect.Effect<Sprint, BoardServiceError>;
    readonly updateSprint: (input: SprintUpdateInput) => Effect.Effect<Sprint, BoardServiceError>;
  }
>()("t3/board/BoardService") {}

const make = Effect.gen(function* () {
  const store = yield* BoardStoreMod.BoardStore;

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const buildState = Effect.fn("BoardService.buildState")(function* (
    boardRow: BoardRow,
    options?: BoardStateOptions,
  ) {
    const sprints = yield* store.listSprints(boardRow.id);
    const tickets = yield* store.listTickets(boardRow.id, {
      includeArchived: options?.includeArchived === true,
    });
    const commentCounts = yield* store.countComments(boardRow.id);
    return {
      board: store.toBoard(boardRow),
      sprints: sprints.map(store.toSprint),
      // A ticket without comments carries no count, so a quiet board adds no bytes.
      tickets: tickets.map((ticket) => {
        const commentCount = commentCounts.get(ticket.id);
        return commentCount === undefined ? ticket : { ...ticket, commentCount };
      }),
    } satisfies BoardState;
  });

  const requireTicket = (ticketId: TicketId) =>
    store.getTicket(ticketId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new TicketNotFoundError({ ticketId })),
          onSome: (row: TicketRow) => Effect.succeed(row),
        }),
      ),
    );

  const requireBoard = (boardId: BoardId) =>
    store.getBoard(boardId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new BoardNotFoundError({ boardId })),
          onSome: (row: BoardRow) => Effect.succeed(row),
        }),
      ),
    );

  /** Marks the board changed, so its `updatedAt` follows every ticket and sprint write. */
  const touchBoard = (boardId: BoardId, now: string) =>
    store.getBoard(boardId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (row: BoardRow) => store.upsertBoard({ ...row, updatedAt: now }),
        }),
      ),
    );

  /** A ticket's sprint must exist on the ticket's own board; null is the backlog. */
  const requireSprintOnBoard = Effect.fn("BoardService.requireSprintOnBoard")(function* (
    boardId: BoardId,
    sprintId: SprintId | null,
  ) {
    if (sprintId === null) return;
    const sprint = yield* store.getSprint(sprintId);
    if (Option.isNone(sprint)) return yield* new SprintNotFoundError({ sprintId });
    if (sprint.value.boardId !== boardId) {
      return yield* new SprintConflictError({
        reason: `Sprint ${sprintId} belongs to another project's board.`,
      });
    }
  });

  const projectOf = (boardId: BoardId) =>
    store.getBoard(boardId).pipe(Effect.map(Option.map((row) => row.projectId)));

  const projectOfTicket = (ticketId: TicketId) =>
    store.getTicket(ticketId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(Option.none<ProjectId>()),
          onSome: (ticket) => projectOf(ticket.boardId),
        }),
      ),
    );

  const ensureBoard = Effect.fn("BoardService.ensureBoard")(function* (input: BoardEnsureInput) {
    const existing = yield* store.getBoardByProject(input.projectId);
    if (Option.isSome(existing)) return store.toBoard(existing.value);
    const now = yield* nowIso;
    const token = yield* randomToken;
    const row: BoardRow = {
      id: BoardId.make(`board_${token}`),
      projectId: input.projectId,
      name: input.name ?? TrimmedNonEmptyString.make("Board"),
      keyPrefix: input.keyPrefix ?? TrimmedNonEmptyString.make(DEFAULT_TICKET_KEY_PREFIX),
      nextKeySeq: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    yield* store.upsertBoard(row);
    return store.toBoard(row);
  });

  const getState = Effect.fn("BoardService.getState")(function* (
    boardId: BoardId,
    options?: BoardStateOptions,
  ) {
    const boardRow = yield* store.getBoard(boardId);
    if (Option.isNone(boardRow)) return Option.none<BoardState>();
    return Option.some(yield* buildState(boardRow.value, options));
  });

  const getStateByProject = Effect.fn("BoardService.getStateByProject")(function* (
    projectId: BoardEnsureInput["projectId"],
  ) {
    const boardRow = yield* store.getBoardByProject(projectId);
    if (Option.isNone(boardRow)) return Option.none<BoardState>();
    return Option.some(yield* buildState(boardRow.value));
  });

  const createTicket = Effect.fn("BoardService.createTicket")(function* (input: TicketCreateInput) {
    const boardRow = yield* requireBoard(input.boardId);
    const now = yield* nowIso;
    const token = yield* randomToken;
    const status = input.status ?? "todo";
    const sprintId = input.sprintId ?? null;
    yield* requireSprintOnBoard(input.boardId, sprintId);
    const column = (yield* store.listTickets(input.boardId)).filter(
      (t) => t.status === status && t.sprintId === sprintId,
    );
    const ticket: TicketRow = {
      id: TicketId.make(`ticket_${token}`),
      boardId: input.boardId,
      key: TicketKey.make(`${boardRow.keyPrefix}-${boardRow.nextKeySeq}`),
      title: input.title,
      description: input.description ?? "",
      status,
      priority: input.priority ?? "none",
      labels: input.labels ?? [],
      sprintId,
      order: nextOrder(column),
      links: { threads: [], pullRequests: [] },
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    yield* store.upsertTicket(ticket);
    yield* store.upsertBoard({ ...boardRow, nextKeySeq: boardRow.nextKeySeq + 1, updatedAt: now });
    return ticket;
  });

  const updateTicket = Effect.fn("BoardService.updateTicket")(function* (input: TicketUpdateInput) {
    const current = yield* requireTicket(input.ticketId);
    const now = yield* nowIso;
    const { consensus: currentConsensus, ...kept } = current;
    const clearsConsensus = input.consensus === null;
    const next: TicketRow = {
      ...kept,
      ...(clearsConsensus || currentConsensus === undefined ? {} : { consensus: currentConsensus }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      ...(input.labels === undefined ? {} : { labels: input.labels }),
      updatedAt: now,
    };
    yield* store.upsertTicket(next);
    if (clearsConsensus) yield* store.clearTicketConsensus(next.id);
    yield* touchBoard(current.boardId, now);
    return next;
  });

  /**
   * A column is one status within one sprint (or the backlog). `order` is the ticket's position in
   * its destination column; that column is renumbered so positions stay dense. A ticket moved to
   * another column without a position lands last.
   */
  const moveTicket = Effect.fn("BoardService.moveTicket")(function* (input: TicketMoveInput) {
    const current = yield* requireTicket(input.ticketId);
    const status = input.status ?? current.status;
    const sprintId = input.sprintId === undefined ? current.sprintId : input.sprintId;
    const changesColumn = status !== current.status || sprintId !== current.sprintId;
    if (input.order === undefined && !changesColumn) return current;
    if (sprintId !== current.sprintId) yield* requireSprintOnBoard(current.boardId, sprintId);
    const now = yield* nowIso;
    const siblings = (yield* store.listTickets(current.boardId))
      .filter((t) => t.id !== current.id && t.status === status && t.sprintId === sprintId)
      .toSorted(byColumnOrder);
    const index = Math.min(input.order ?? siblings.length, siblings.length);
    const moved: TicketRow = { ...current, status, sprintId, order: index, updatedAt: now };
    const column = [...siblings.slice(0, index), moved, ...siblings.slice(index)];
    for (const [order, ticket] of column.entries()) {
      if (ticket === moved || ticket.order !== order)
        yield* store.upsertTicket({ ...ticket, order });
    }
    yield* touchBoard(current.boardId, now);
    return moved;
  });

  /**
   * A new blocker must be another ticket on this board and must not close a loop: following
   * blockers from it, archived tickets included, never leads back to this ticket.
   */
  const requireBlockersAllowed = Effect.fn("BoardService.requireBlockersAllowed")(function* (
    ticket: TicketRow,
    links: TicketLinks,
    added: ReadonlyArray<TicketId>,
  ) {
    for (const blockerId of added) {
      if (blockerId === ticket.id) {
        return yield* new TicketBlockedByError({ problem: "self", ticketId: ticket.id, blockerId });
      }
      const blocker = yield* requireTicket(blockerId);
      if (blocker.boardId !== ticket.boardId) {
        return yield* new TicketBlockedByError({
          problem: "other_board",
          ticketId: ticket.id,
          blockerId,
        });
      }
    }
    const edges = new Map(
      (yield* store.listTickets(ticket.boardId, { includeArchived: true })).map((t) => [
        t.id,
        t.links.blockedBy ?? [],
      ]),
    );
    edges.set(ticket.id, links.blockedBy ?? []);
    for (const blockerId of added) {
      if (reachesThroughBlockers(edges, blockerId, ticket.id)) {
        return yield* new TicketBlockedByError({
          problem: "cycle",
          ticketId: ticket.id,
          blockerId,
        });
      }
    }
  });

  const linkTicket = Effect.fn("BoardService.linkTicket")(function* (input: TicketLinkInput) {
    const current = yield* requireTicket(input.ticketId);
    const links = mergeLinks(current.links, input);
    const known = new Set(current.links.blockedBy ?? []);
    const added = (links.blockedBy ?? []).filter((id) => !known.has(id));
    if (added.length > 0) yield* requireBlockersAllowed(current, links, added);
    const now = yield* nowIso;
    const next: TicketRow = { ...current, links, updatedAt: now };
    yield* store.upsertTicket(next);
    yield* touchBoard(current.boardId, now);
    return next;
  });

  const archiveTicket = Effect.fn("BoardService.archiveTicket")(function* (
    input: TicketArchiveInput,
  ) {
    const current = yield* requireTicket(input.ticketId);
    const now = yield* nowIso;
    const next: TicketRow = {
      ...current,
      archivedAt: input.archived ? now : null,
      updatedAt: now,
    };
    yield* store.upsertTicket(next);
    yield* touchBoard(current.boardId, now);
    return next;
  });

  /** A thread with no projection row was purged, so it is as gone as a soft-deleted one. */
  const ticketThreadStates = Effect.fn("BoardService.ticketThreadStates")(function* (
    ticketId: TicketId,
  ) {
    const ticket = yield* requireTicket(ticketId);
    const rows = new Map(
      (yield* store.listThreadStates(ticket.links.threads)).map((row) => [row.threadId, row]),
    );
    return {
      threads: ticket.links.threads.map((threadId) => {
        const row = rows.get(threadId);
        if (row === undefined || row.deletedAt !== null) {
          return { threadId, state: "deleted" as const, title: null };
        }
        return {
          threadId,
          state: row.archivedAt === null ? ("active" as const) : ("archived" as const),
          title: row.title,
        };
      }),
    } satisfies TicketThreadStatesResult;
  });

  const createSprint = Effect.fn("BoardService.createSprint")(function* (input: SprintCreateInput) {
    yield* requireBoard(input.boardId);
    const now = yield* nowIso;
    const token = yield* randomToken;
    const existing = yield* store.listSprints(input.boardId);
    const sprint = {
      id: SprintId.make(`sprint_${token}`),
      boardId: input.boardId,
      name: input.name,
      goal: input.goal ?? null,
      state: "planned" as const,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      order: nextOrder(existing),
      createdAt: now,
      updatedAt: now,
    };
    yield* store.upsertSprint({ ...sprint, deletedAt: null });
    yield* touchBoard(input.boardId, now);
    return sprint;
  });

  /**
   * Starting a sprint records `startsAt` and is refused while another sprint is active. Closing it
   * records `endsAt` and moves its tickets that are not done to `carryOverTo`, or the backlog,
   * last in their columns there. Reopening a closed sprint keeps its first `startsAt` and clears
   * `endsAt`; tickets moved out at close stay where they went.
   */
  const updateSprint = Effect.fn("BoardService.updateSprint")(function* (input: SprintUpdateInput) {
    const found = yield* store.getSprint(input.sprintId);
    if (Option.isNone(found)) {
      return yield* new SprintNotFoundError({ sprintId: input.sprintId });
    }
    const current = found.value;
    const state = input.state ?? current.state;
    const starting = state === "active" && current.state !== "active";
    const closing = state === "closed" && current.state !== "closed";

    if (starting) {
      const active = (yield* store.listSprints(current.boardId)).find(
        (sprint) => sprint.id !== current.id && sprint.state === "active",
      );
      if (active !== undefined) {
        return yield* new SprintConflictError({
          reason: `Sprint "${active.name}" is already active. Close it before starting "${current.name}".`,
        });
      }
    }
    if (input.carryOverTo !== undefined) {
      if (!closing) {
        return yield* new SprintConflictError({
          reason: "carryOverTo applies only when closing a sprint.",
        });
      }
      const target = yield* store.getSprint(input.carryOverTo);
      if (Option.isNone(target)) {
        return yield* new SprintNotFoundError({ sprintId: input.carryOverTo });
      }
      if (
        target.value.boardId !== current.boardId ||
        target.value.id === current.id ||
        target.value.state === "closed"
      ) {
        return yield* new SprintConflictError({
          reason: "carryOverTo must be another open sprint on the same board.",
        });
      }
    }

    const now = yield* nowIso;
    const reopening = starting && current.state === "closed";
    const next = {
      ...current,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.goal === undefined ? {} : { goal: input.goal }),
      state,
      startsAt:
        input.startsAt !== undefined
          ? input.startsAt
          : starting && (!reopening || current.startsAt === null)
            ? now
            : current.startsAt,
      endsAt:
        input.endsAt !== undefined
          ? input.endsAt
          : closing
            ? now
            : reopening
              ? null
              : current.endsAt,
      ...(input.order === undefined ? {} : { order: input.order }),
      updatedAt: now,
    };
    yield* store.upsertSprint(next);

    if (closing) {
      const destination = input.carryOverTo ?? null;
      const tickets = yield* store.listTickets(current.boardId);
      const nextInColumn = new Map<TicketStatus, number>();
      const unfinished = tickets
        .filter((t) => t.sprintId === current.id && t.status !== "done")
        .toSorted(byColumnOrder);
      for (const ticket of unfinished) {
        const order =
          nextInColumn.get(ticket.status) ??
          nextOrder(
            tickets.filter((t) => t.sprintId === destination && t.status === ticket.status),
          );
        nextInColumn.set(ticket.status, order + 1);
        yield* store.upsertTicket({ ...ticket, sprintId: destination, order, updatedAt: now });
      }
    }

    yield* touchBoard(current.boardId, now);
    return store.toSprint(next);
  });

  return BoardService.of({
    ensureBoard,
    getState,
    getStateByProject,
    projectOf,
    projectOfTicket,
    createTicket,
    updateTicket,
    moveTicket,
    linkTicket,
    archiveTicket,
    ticketThreadStates,
    createSprint,
    updateSprint,
  });
});

export const layer = Layer.effect(BoardService, make).pipe(Layer.provide(BoardStoreMod.layer));
