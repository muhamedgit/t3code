import { ProjectId, type BoardState } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BoardCommentService from "./BoardCommentService.ts";
import * as BoardHub from "./BoardHub.ts";
import * as BoardService from "./BoardService.ts";

const PROJECT_ID = ProjectId.make("project-1");

const layer = Layer.mergeAll(BoardService.layer, BoardCommentService.layer, BoardHub.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

describe("ticket comment counts on board state", () => {
  it.effect("counts live comments per ticket and leaves tickets without any bare", () =>
    Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      const comments = yield* BoardCommentService.BoardCommentService;
      const { id: boardId } = yield* boards.ensureBoard({ projectId: PROJECT_ID });
      const busy = yield* boards.createTicket({ boardId, title: "Busy" });
      const quiet = yield* boards.createTicket({ boardId, title: "Quiet" });
      const once = yield* boards.createTicket({ boardId, title: "Once" });
      const say = (ticketId: typeof busy.id, body: string) =>
        comments.addComment({ ticketId, body, authorKind: "user", authorLabel: "User" });

      const first = yield* say(busy.id, "one");
      yield* say(busy.id, "two");
      yield* say(busy.id, "three");
      yield* say(once.id, "only");
      yield* comments.deleteComment({ commentId: first.id });

      const state = Option.getOrThrow(yield* boards.getState(boardId));
      const byId = new Map(state.tickets.map((ticket) => [ticket.id, ticket]));
      expect(byId.get(busy.id)?.commentCount).toBe(2);
      expect(byId.get(once.id)?.commentCount).toBe(1);
      expect(byId.get(quiet.id)).not.toHaveProperty("commentCount");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("drops the count once every comment on a ticket is deleted", () =>
    Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      const comments = yield* BoardCommentService.BoardCommentService;
      const { id: boardId } = yield* boards.ensureBoard({ projectId: PROJECT_ID });
      const ticket = yield* boards.createTicket({ boardId, title: "Ticket" });
      const added = yield* comments.addComment({
        ticketId: ticket.id,
        body: "gone soon",
        authorKind: "user",
        authorLabel: "User",
      });
      yield* comments.deleteComment({ commentId: added.id });

      const state = Option.getOrThrow(yield* boards.getState(boardId));
      expect(state.tickets[0]).not.toHaveProperty("commentCount");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("tells a watching board when a comment is added or deleted", () =>
    Effect.gen(function* () {
      const hub = yield* BoardHub.BoardHub;
      const comments = yield* BoardCommentService.BoardCommentService;
      const boards = yield* BoardService.BoardService;
      const { id: boardId } = yield* boards.ensureBoard({ projectId: PROJECT_ID });
      const ticket = yield* boards.createTicket({ boardId, title: "Ticket" });

      const counts = hub.watch(PROJECT_ID).pipe(
        // The first state is the board as it stands; the next two follow the comment changes.
        Stream.take(3),
        Stream.map((state) => state.tickets[0]?.commentCount),
        Stream.runCollect,
        Effect.map((chunk) => [...chunk]),
      );
      const watcher = yield* Effect.forkChild(counts);
      yield* Effect.yieldNow;

      const added = yield* comments.addComment({
        ticketId: ticket.id,
        body: "hello",
        authorKind: "agent",
        authorLabel: "Critic",
      });
      yield* hub.ticketChanged(ticket.id);
      const removedFrom = yield* comments.deleteComment({ commentId: added.id });
      yield* hub.ticketChanged(removedFrom);

      expect(yield* Fiber.join(watcher)).toEqual([undefined, 1, undefined]);
    }).pipe(Effect.provide(layer)),
  );

  // Wire budget: a board of 200 tickets, one in eight with a few comments, must not grow by 2 KB.
  it.effect(
    "adds under 2 KB to a 200-ticket board, and nothing while no ticket has a comment",
    () =>
      Effect.gen(function* () {
        const boards = yield* BoardService.BoardService;
        const comments = yield* BoardCommentService.BoardCommentService;
        const { id: boardId } = yield* boards.ensureBoard({ projectId: PROJECT_ID });
        const tickets = yield* Effect.forEach(
          Array.from({ length: 200 }, (_, index) => index),
          (index) => boards.createTicket({ boardId, title: `Ticket ${index}` }),
        );
        const stripped = (state: BoardState) =>
          JSON.stringify({
            ...state,
            tickets: state.tickets.map(({ commentCount: _count, ...ticket }) => ticket),
          });

        const quiet = Option.getOrThrow(yield* boards.getState(boardId));
        expect(JSON.stringify(quiet)).toBe(stripped(quiet));

        for (const [index, ticket] of tickets.entries()) {
          if (index % 8 !== 0) continue;
          for (let n = 0; n <= index % 3; n++) {
            yield* comments.addComment({
              ticketId: ticket.id,
              body: "note",
              authorKind: "user",
              authorLabel: "User",
            });
          }
        }
        const busy = Option.getOrThrow(yield* boards.getState(boardId));
        expect(busy.tickets.filter((ticket) => ticket.commentCount !== undefined)).toHaveLength(25);
        const added = JSON.stringify(busy).length - stripped(busy).length;
        expect(added).toBeGreaterThan(0);
        expect(added).toBeLessThan(2048);
      }).pipe(Effect.provide(layer)),
  );
});
