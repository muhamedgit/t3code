import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BoardHub from "./BoardHub.ts";
import * as BoardService from "./BoardService.ts";
import * as BoardStore from "./BoardStore.ts";
import { makeBoardThreadLinkPruner } from "./BoardThreadLinkPruner.ts";

const PROJECT_ID = ProjectId.make("project-1");
const DELETED = ThreadId.make("thread-deleted");
const KEPT = ThreadId.make("thread-kept");

const layer = Layer.mergeAll(BoardStore.layer, BoardService.layer, BoardHub.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const threadEvent = (
  type: "thread.deleted" | "thread.archived",
  threadId: ThreadId,
  projectId: ProjectId,
): OrchestrationV2DomainEvent => {
  const now = DateTime.makeUnsafe(0);
  const instanceId = ProviderInstanceId.make("codex");
  const thread: OrchestrationV2AppThread = {
    id: threadId,
    projectId,
    title: "Thread",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: type === "thread.deleted" ? now : null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
  };
  return {
    id: EventId.make(`${type}-${threadId}`),
    type,
    threadId,
    occurredAt: now,
    payload: thread,
  };
};

// Counts the pruner's store reads, so "runs no query" is a number, not a hope.
const countingPruner = Effect.gen(function* () {
  const store = yield* BoardStore.BoardStore;
  const calls = { boards: 0, tickets: 0 };
  const counting = BoardStore.BoardStore.of({
    ...store,
    getBoardByProject: (projectId) => {
      calls.boards += 1;
      return store.getBoardByProject(projectId);
    },
    listTicketIdsLinkingThread: (boardId, threadId) => {
      calls.tickets += 1;
      return store.listTicketIdsLinkingThread(boardId, threadId);
    },
  });
  const pruner = yield* makeBoardThreadLinkPruner.pipe(
    Effect.provideService(BoardStore.BoardStore, counting),
  );
  return { pruner, calls };
});

describe("BoardThreadLinkPruner", () => {
  it.effect("unlinks a deleted thread from every ticket that links it", () =>
    Effect.gen(function* () {
      const service = yield* BoardService.BoardService;
      const { pruner, calls } = yield* countingPruner;
      const board = yield* service.ensureBoard({ projectId: PROJECT_ID });
      const blocker = yield* service.createTicket({ boardId: board.id, title: "Blocker" });
      const pullRequest = { host: "github.com", repository: "acme/app", number: 7 };
      const first = yield* service.createTicket({ boardId: board.id, title: "First" });
      const second = yield* service.createTicket({ boardId: board.id, title: "Second" });
      const archived = yield* service.createTicket({ boardId: board.id, title: "Archived" });
      const untouched = yield* service.createTicket({ boardId: board.id, title: "Untouched" });
      yield* service.linkTicket({
        ticketId: first.id,
        addThreads: [DELETED, KEPT],
        addPullRequests: [pullRequest],
        addBlockedBy: [blocker.id],
      });
      yield* service.linkTicket({ ticketId: second.id, addThreads: [DELETED] });
      yield* service.linkTicket({ ticketId: archived.id, addThreads: [DELETED] });
      yield* service.archiveTicket({ ticketId: archived.id, archived: true });
      yield* service.linkTicket({ ticketId: untouched.id, addThreads: [KEPT] });

      yield* pruner.handle(threadEvent("thread.deleted", DELETED, PROJECT_ID));

      const state = Option.getOrThrow(yield* service.getState(board.id, { includeArchived: true }));
      const links = (id: string) => state.tickets.find((ticket) => ticket.id === id)?.links;
      expect(links(first.id)).toMatchObject({
        threads: [KEPT],
        pullRequests: [pullRequest],
        blockedBy: [blocker.id],
      });
      expect(links(second.id)?.threads).toEqual([]);
      expect(links(archived.id)?.threads).toEqual([]);
      expect(links(untouched.id)?.threads).toEqual([KEPT]);
      expect(calls).toEqual({ boards: 1, tickets: 1 });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("runs no ticket query for a project without a board", () =>
    Effect.gen(function* () {
      const { pruner, calls } = yield* countingPruner;
      yield* pruner.handle(threadEvent("thread.deleted", DELETED, ProjectId.make("no-board")));
      expect(calls).toEqual({ boards: 1, tickets: 0 });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("runs no query for events other than a thread deletion", () =>
    Effect.gen(function* () {
      const service = yield* BoardService.BoardService;
      const { pruner, calls } = yield* countingPruner;
      const board = yield* service.ensureBoard({ projectId: PROJECT_ID });
      const ticket = yield* service.createTicket({ boardId: board.id, title: "Linked" });
      yield* service.linkTicket({ ticketId: ticket.id, addThreads: [DELETED] });

      yield* pruner.handle(threadEvent("thread.archived", DELETED, PROJECT_ID));

      expect(calls).toEqual({ boards: 0, tickets: 0 });
      const state = Option.getOrThrow(yield* service.getState(board.id));
      expect(state.tickets[0]?.links.threads).toEqual([DELETED]);
    }).pipe(Effect.provide(layer)),
  );
});
