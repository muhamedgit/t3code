import { ProjectId, TicketCommentId, TicketId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BoardCommentService from "./BoardCommentService.ts";
import * as BoardService from "./BoardService.ts";

const PROJECT_ID = ProjectId.make("project-1");

const layer = Layer.mergeAll(BoardService.layer, BoardCommentService.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const makeTicket = Effect.gen(function* () {
  const board = yield* BoardService.BoardService;
  const { id: boardId } = yield* board.ensureBoard({ projectId: PROJECT_ID });
  return yield* board.createTicket({ boardId, title: "Ticket" });
});

const bodies = (comments: ReadonlyArray<{ readonly body: string }>) =>
  comments.map((comment) => comment.body);

describe("BoardCommentService", () => {
  it.effect("adds a comment and lists it", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const ticket = yield* makeTicket;

      const added = yield* comments.addComment({
        ticketId: ticket.id,
        body: "First thoughts",
        authorKind: "agent",
        authorLabel: "Critic · round 1",
        consensus: { verdict: "refine", round: 1, of: 3, mustCount: 2 },
      });

      expect(added).toMatchObject({
        ticketId: ticket.id,
        body: "First thoughts",
        authorKind: "agent",
        authorLabel: "Critic · round 1",
        consensus: { verdict: "refine", round: 1, of: 3, mustCount: 2 },
      });
      const page = yield* comments.listComments({ ticketId: ticket.id });
      expect(page).toEqual({ comments: [added], nextCursor: null });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("stores no consensus when none is given", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const ticket = yield* makeTicket;
      const added = yield* comments.addComment({
        ticketId: ticket.id,
        body: "Just a note",
        authorKind: "user",
        authorLabel: "User",
      });
      expect(added.consensus).toBeNull();
      expect(
        (yield* comments.listComments({ ticketId: ticket.id })).comments[0]?.consensus,
      ).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("pages newest first, with no repeats and no gaps", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const ticket = yield* makeTicket;
      for (const body of ["one", "two", "three", "four", "five"]) {
        yield* comments.addComment({
          ticketId: ticket.id,
          body,
          authorKind: "user",
          authorLabel: "User",
        });
        yield* TestClock.adjust("1 second");
      }

      const first = yield* comments.listComments({ ticketId: ticket.id, limit: 2 });
      expect(bodies(first.comments)).toEqual(["five", "four"]);
      expect(first.nextCursor).not.toBeNull();

      const second = yield* comments.listComments({
        ticketId: ticket.id,
        limit: 2,
        cursor: first.nextCursor!,
      });
      expect(bodies(second.comments)).toEqual(["three", "two"]);

      const last = yield* comments.listComments({
        ticketId: ticket.id,
        limit: 2,
        cursor: second.nextCursor!,
      });
      expect(bodies(last.comments)).toEqual(["one"]);
      expect(last.nextCursor).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps paging stable when comments share a timestamp", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const ticket = yield* makeTicket;
      for (const body of ["a", "b", "c", "d"]) {
        yield* comments.addComment({
          ticketId: ticket.id,
          body,
          authorKind: "user",
          authorLabel: "User",
        });
      }
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = yield* comments.listComments({
          ticketId: ticket.id,
          limit: 1,
          ...(cursor === undefined ? {} : { cursor }),
        });
        seen.push(...bodies(page.comments));
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      expect(seen.toSorted()).toEqual(["a", "b", "c", "d"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("lists only the asked ticket's comments", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const board = yield* BoardService.BoardService;
      const ticket = yield* makeTicket;
      const { boardId } = ticket;
      const other = yield* board.createTicket({ boardId, title: "Other" });
      yield* comments.addComment({
        ticketId: other.id,
        body: "elsewhere",
        authorKind: "user",
        authorLabel: "User",
      });
      expect((yield* comments.listComments({ ticketId: ticket.id })).comments).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("soft-deletes: hidden from the list, row kept", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const sql = yield* SqlClient.SqlClient;
      const ticket = yield* makeTicket;
      const keep = yield* comments.addComment({
        ticketId: ticket.id,
        body: "keep",
        authorKind: "user",
        authorLabel: "User",
      });
      yield* TestClock.adjust("1 second");
      const drop = yield* comments.addComment({
        ticketId: ticket.id,
        body: "drop",
        authorKind: "agent",
        authorLabel: "Agent",
      });

      yield* comments.deleteComment({ commentId: drop.id });

      const page = yield* comments.listComments({ ticketId: ticket.id });
      expect(page.comments).toEqual([keep]);
      const rows = yield* sql<{ readonly body: string; readonly deletedAt: string | null }>`
        SELECT body, deleted_at AS "deletedAt" FROM board_ticket_comments ORDER BY body
      `;
      expect(rows.map((row) => [row.body, row.deletedAt !== null])).toEqual([
        ["drop", true],
        ["keep", false],
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never counts a deleted comment toward a page, and deleting twice is harmless", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const ticket = yield* makeTicket;
      const added = [];
      for (const body of ["one", "two", "three"]) {
        added.push(
          yield* comments.addComment({
            ticketId: ticket.id,
            body,
            authorKind: "user",
            authorLabel: "User",
          }),
        );
        yield* TestClock.adjust("1 second");
      }
      yield* comments.deleteComment({ commentId: added[2]!.id });
      yield* comments.deleteComment({ commentId: added[2]!.id });

      // The deleted newest comment must not eat into the page, nor leave a cursor behind it.
      const page = yield* comments.listComments({ ticketId: ticket.id, limit: 2 });
      expect(bodies(page.comments)).toEqual(["two", "one"]);
      expect(page.nextCursor).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses unknown tickets and comments, and a malformed cursor", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const ticket = yield* makeTicket;

      const noTicket = yield* comments
        .addComment({
          ticketId: TicketId.make("ticket_missing"),
          body: "x",
          authorKind: "user",
          authorLabel: "User",
        })
        .pipe(Effect.flip);
      expect(noTicket._tag).toBe("TicketNotFoundError");

      const noList = yield* comments
        .listComments({ ticketId: TicketId.make("ticket_missing") })
        .pipe(Effect.flip);
      expect(noList._tag).toBe("TicketNotFoundError");

      const noComment = yield* comments
        .deleteComment({ commentId: TicketCommentId.make("comment_missing") })
        .pipe(Effect.flip);
      expect(noComment._tag).toBe("TicketCommentNotFoundError");

      const badCursor = yield* comments
        .listComments({ ticketId: ticket.id, cursor: "not-a-cursor" })
        .pipe(Effect.flip);
      expect(badCursor._tag).toBe("TicketCommentCursorError");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("finds a ticket by key on the project's board, archived or not", () =>
    Effect.gen(function* () {
      const comments = yield* BoardCommentService.BoardCommentService;
      const board = yield* BoardService.BoardService;
      const ticket = yield* makeTicket;

      const found = yield* comments.findTicketByKey({
        projectId: PROJECT_ID,
        ticketKey: ticket.key,
      });
      expect(found.id).toBe(ticket.id);

      yield* board.archiveTicket({ ticketId: ticket.id, archived: true });
      expect(
        (yield* comments.findTicketByKey({ projectId: PROJECT_ID, ticketKey: ticket.key })).id,
      ).toBe(ticket.id);

      const missing = yield* comments
        .findTicketByKey({ projectId: PROJECT_ID, ticketKey: "SENT-99" })
        .pipe(Effect.flip);
      expect(missing._tag).toBe("TicketKeyNotFoundError");
      const noBoard = yield* comments
        .findTicketByKey({
          projectId: ProjectId.make("project-without-board"),
          ticketKey: "SENT-1",
        })
        .pipe(Effect.flip);
      expect(noBoard._tag).toBe("TicketKeyNotFoundError");
    }).pipe(Effect.provide(layer)),
  );
});
