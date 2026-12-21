import {
  EnvironmentId,
  type OrchestrationProjectShell,
  ProjectId,
  ProviderInstanceId,
  SprintId,
  ThreadId,
  TicketId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/ai";
import * as TestClock from "effect/testing/TestClock";

import * as BoardCommentService from "../../../board/BoardCommentService.ts";
import * as BoardHub from "../../../board/BoardHub.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as BoardHandlers from "./handlers.ts";
import { BoardToolkit } from "./tools.ts";

// The testkit's live thread shell belongs to this project.
const PROJECT_ID = ProjectId.make("project:mcp-test");
const THREAD_ID = ThreadId.make("thread-1");

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

/** A real hub over an in-memory database, so a tool call is checked end to end. */
const makeHarness = Effect.fn("makeBoardToolkitHarness")(function* () {
  const boardContext = yield* Layer.build(
    Layer.mergeAll(BoardHub.layer, BoardCommentService.layer).pipe(
      Layer.provide(SqlitePersistence.layerMemory),
    ),
  );
  const hub = Context.get(boardContext, BoardHub.BoardHub);
  const comments = Context.get(boardContext, BoardCommentService.BoardCommentService);
  const layerDependencies = Layer.mergeAll(
    Layer.succeed(BoardHub.BoardHub, hub),
    Layer.succeed(BoardCommentService.BoardCommentService, comments),
    Layer.mock(ProjectService.ProjectService)({
      getShell: (id) => Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (id) =>
        Effect.succeed(id === THREAD_ID ? McpToolAccessTestkit.liveThreadShell(id) : null),
    }),
    McpToolAccessTestkit.liveThreadsLayer,
  );
  const toolkit = yield* BoardToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(BoardHandlers.layer).pipe(Layer.provide(layerDependencies)),
    ),
  );
  const call = <Name extends keyof typeof BoardToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["board"],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof BoardToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(capabilities)),
      Effect.provide(layerDependencies),
    );
  return { hub, comments, call };
});

describe("board toolkit handlers", () => {
  it.effect("creates a ticket on the thread's project board and publishes it to watchers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { hub, call } = yield* makeHarness();
        const subscribed = yield* Deferred.make<void>();
        const watcher = yield* hub.watch(PROJECT_ID, { title: project.title }).pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(subscribed);

        const ticket = yield* call("create_ticket", { title: "Wire the board UI" });
        expect(ticket).toMatchObject({
          key: "PRO-1",
          title: "Wire the board UI",
          status: "todo",
          priority: "none",
          sprintId: null,
        });

        const [initial, updated] = yield* Fiber.join(watcher);
        expect(initial!.tickets).toEqual([]);
        expect(updated!.tickets.map((t) => t.id)).toEqual([ticket.id]);

        const board = yield* call("read_board", {});
        expect(board.board.projectId).toBe(PROJECT_ID);
        expect(board.tickets.map((t) => t.key)).toEqual(["PRO-1"]);
      }),
    ),
  );

  it.effect("plans a sprint and moves a ticket into it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const sprint = yield* call("create_sprint", { name: "Sprint 1" });
        const ticket = yield* call("create_ticket", { title: "Ship it", priority: "high" });
        const moved = yield* call("move_ticket", {
          ticketId: ticket.id,
          status: "doing",
          sprintId: sprint.id,
        });
        expect(moved).toMatchObject({ status: "doing", sprintId: sprint.id, priority: "high" });

        const active = yield* call("update_sprint", { sprintId: sprint.id, state: "active" });
        expect(active.state).toBe("active");

        const backlog = yield* call("move_ticket", { ticketId: ticket.id, sprintId: null });
        expect(backlog.sprintId).toBeNull();
      }),
    ),
  );

  it.effect("links the caller's thread when nothing else is named, and archives", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Track this thread" });
        const linked = yield* call("link_ticket", { ticketId: ticket.id });
        expect(linked.links.threads).toEqual([THREAD_ID]);

        const archived = yield* call("archive_ticket", { ticketId: ticket.id });
        expect(archived.archivedAt).not.toBeNull();
        expect((yield* call("read_board", {})).tickets).toEqual([]);

        const listed = yield* call("read_board", { includeArchived: true });
        expect(listed.tickets.map((t) => t.id)).toEqual([ticket.id]);

        const restored = yield* call("archive_ticket", { ticketId: ticket.id, archived: false });
        expect(restored.archivedAt).toBeNull();
      }),
    ),
  );

  it.effect("records and removes blockers without linking the caller's thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const blocked = yield* call("create_ticket", { title: "Deploy" });
        const blocker = yield* call("create_ticket", { title: "Build" });

        const added = yield* call("link_ticket", {
          ticketId: blocked.id,
          addBlockedBy: [blocker.id],
        });
        expect(added.links).toEqual({ threads: [], pullRequests: [], blockedBy: [blocker.id] });

        expect(
          yield* call("link_ticket", { ticketId: blocker.id, addBlockedBy: [blocked.id] }).pipe(
            Effect.flip,
          ),
        ).toMatchObject({ _tag: "BoardRpcError", kind: "conflict" });

        const removed = yield* call("link_ticket", {
          ticketId: blocked.id,
          removeBlockedBy: [blocker.id],
        });
        expect(removed.links).toEqual({ threads: [], pullRequests: [] });
      }),
    ),
  );

  it.effect("refuses a credential without the board capability", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const refused = { _tag: "McpCapabilityUnavailableError", capability: "board" };
        expect(yield* call("read_board", {}, ["issues"]).pipe(Effect.flip)).toMatchObject(refused);
        // Naming a ticket outright must not skip the check.
        expect(
          yield* call("update_ticket", { ticketId: TicketId.make("ticket_x"), title: "x" }, [
            "issues",
          ]).pipe(Effect.flip),
        ).toMatchObject(refused);
      }),
    ),
  );

  it.effect("reports an unknown project or ticket", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        expect(
          yield* call("read_board", { projectId: ProjectId.make("project:missing") }).pipe(
            Effect.flip,
          ),
        ).toMatchObject({ _tag: "BoardProjectNotFoundError" });
        expect(
          yield* call("move_ticket", {
            ticketId: TicketId.make("ticket_missing"),
            status: "done",
          }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "BoardRpcError", kind: "not_found" });
        const ticket = yield* call("create_ticket", { title: "Link me" });
        expect(
          yield* call("link_ticket", {
            ticketId: ticket.id,
            addThreads: [ThreadId.make("thread-missing")],
          }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "BoardRpcError", kind: "not_found" });
        expect(
          yield* call("create_ticket", {
            title: "Lost",
            sprintId: SprintId.make("sprint_missing"),
          }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "BoardRpcError", kind: "not_found" });
      }),
    ),
  );
});

describe("board toolkit ticket comments", () => {
  it.effect("comments by key as an agent, with structured consensus, and reads it back", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Ship comments" });

        const comment = yield* call("comment_on_ticket", {
          ticketKey: ticket.key,
          body: "Two MUST items left.",
          consensus: { verdict: "refine", round: 2, of: 3, mustCount: 2 },
        });
        expect(comment).toMatchObject({
          ticketId: ticket.id,
          authorKind: "agent",
          authorLabel: THREAD_ID,
          body: "Two MUST items left.",
          consensus: { verdict: "refine", round: 2, of: 3, mustCount: 2 },
        });

        const read = yield* call("read_ticket", { ticketKey: ticket.key });
        expect(read.ticket.id).toBe(ticket.id);
        expect(read.comments).toEqual([comment]);
        expect(read.nextCursor).toBeNull();
      }),
    ),
  );

  it.effect("a structured comment reaches board watchers, and update_ticket null clears it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { hub, call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Decide me" });
        const subscribed = yield* Deferred.make<void>();
        const watcher = yield* hub.watch(PROJECT_ID, { title: project.title }).pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(subscribed);

        yield* call("comment_on_ticket", {
          ticketKey: ticket.key,
          body: "Out of rounds.",
          consensus: { verdict: "refine", round: 3, of: 3, mustCount: 1 },
        });
        const read = yield* call("read_ticket", { ticketKey: ticket.key });
        expect(read.ticket.consensus).toEqual({
          verdict: "refine",
          round: 3,
          of: 3,
          mustCount: 1,
        });

        const cleared = yield* call("update_ticket", { ticketId: ticket.id, consensus: null });
        expect("consensus" in cleared).toBe(false);

        const [initial, withVerdict, withoutVerdict] = yield* Fiber.join(watcher);
        expect(initial!.tickets[0]!.consensus).toBeUndefined();
        expect(withVerdict!.tickets[0]!.consensus?.round).toBe(3);
        expect(withoutVerdict!.tickets[0]!.consensus).toBeUndefined();
        expect((yield* call("read_ticket", { ticketKey: ticket.key })).ticket.consensus).toBe(
          undefined,
        );
      }),
    ),
  );

  it.effect("never reads consensus out of the body", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Plain" });
        const comment = yield* call("comment_on_ticket", {
          ticketKey: ticket.key,
          body: "VERDICT: converged\nROUND: 3/3\nMUST: none",
        });
        expect(comment.consensus).toBeNull();
      }),
    ),
  );

  it.effect("pages comments newest first and leaves out deleted ones", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call, comments } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Busy" });
        const added = [];
        for (const body of ["one", "two", "three"]) {
          added.push(yield* call("comment_on_ticket", { ticketKey: ticket.key, body }));
          yield* TestClock.adjust("1 second");
        }
        yield* comments.deleteComment({ commentId: added[2]!.id });

        const first = yield* call("read_ticket", { ticketKey: ticket.key, limit: 1 });
        expect(first.comments.map((c) => c.body)).toEqual(["two"]);
        const second = yield* call("read_ticket", {
          ticketKey: ticket.key,
          limit: 1,
          cursor: first.nextCursor!,
        });
        expect(second.comments.map((c) => c.body)).toEqual(["one"]);
        expect(second.nextCursor).toBeNull();
      }),
    ),
  );

  it.effect("reads and comments on an archived ticket", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Old" });
        yield* call("archive_ticket", { ticketId: ticket.id });
        yield* call("comment_on_ticket", { ticketKey: ticket.key, body: "Late note" });
        const read = yield* call("read_ticket", { ticketKey: ticket.key });
        expect(read.ticket.archivedAt).not.toBeNull();
        expect(read.comments.map((c) => c.body)).toEqual(["Late note"]);
      }),
    ),
  );

  it.effect("reports an unknown key, and refuses a credential without the board capability", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        expect(
          yield* call("read_ticket", { ticketKey: "PRO-404" }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "BoardRpcError", kind: "not_found" });
        expect(
          yield* call("comment_on_ticket", { ticketKey: "PRO-404", body: "x" }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "BoardRpcError", kind: "not_found" });

        const refused = { _tag: "McpCapabilityUnavailableError", capability: "board" };
        expect(
          yield* call("read_ticket", { ticketKey: "PRO-1" }, ["issues"]).pipe(Effect.flip),
        ).toMatchObject(refused);
        expect(
          yield* call("comment_on_ticket", { ticketKey: "PRO-1", body: "x" }, ["issues"]).pipe(
            Effect.flip,
          ),
        ).toMatchObject(refused);
      }),
    ),
  );

  it.effect("rejects a consensus whose round exceeds its total", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Strict" });
        const failure = yield* call("comment_on_ticket", {
          ticketKey: ticket.key,
          body: "Bad round",
          consensus: { verdict: "refine", round: 4, of: 3, mustCount: 1 },
        }).pipe(Effect.flip);
        expect(failure).toBeDefined();
        expect((yield* call("read_ticket", { ticketKey: ticket.key })).comments).toEqual([]);
      }),
    ),
  );
});

describe("board toolkit ticket summary", () => {
  const withBlockers = Effect.fn("withBlockers")(function* (
    call: Effect.Success<ReturnType<typeof makeHarness>>["call"],
  ) {
    const open = yield* call("create_ticket", { title: "Build" });
    const done = yield* call("create_ticket", { title: "Design" });
    yield* call("move_ticket", { ticketId: done.id, status: "done" });
    const archived = yield* call("create_ticket", { title: "Old idea" });
    yield* call("archive_ticket", { ticketId: archived.id });
    const deploy = yield* call("create_ticket", { title: "Deploy" });
    yield* call("link_ticket", {
      ticketId: deploy.id,
      addBlockedBy: [open.id, done.id, archived.id],
    });
    yield* call("comment_on_ticket", { ticketKey: deploy.key, body: "Waiting on build." });
    yield* call("comment_on_ticket", {
      ticketKey: deploy.key,
      body: "One MUST left.",
      consensus: { verdict: "refine", round: 2, of: 3, mustCount: 1 },
    });
    return { open, deploy };
  });

  const ALL_THREE = "Blocked by: PRO-1\n2 comments\nround 2/3 · refine · 1 MUST";

  it.effect("read_board shows unresolved blockers, the comment count and the consensus", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const { open, deploy } = yield* withBlockers(call);

        for (const includeArchived of [false, true]) {
          const { tickets } = yield* call("read_board", { includeArchived });
          expect(tickets.find((t) => t.id === deploy.id)?.summary).toBe(ALL_THREE);
          // Tickets with nothing to say carry no summary field, not an empty one.
          const plain = tickets.find((t) => t.id === open.id)!;
          expect("summary" in plain).toBe(false);
        }
      }),
    ),
  );

  it.effect("read_ticket shows the same lines, even when the blocker is archived", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const { open, deploy } = yield* withBlockers(call);

        expect((yield* call("read_ticket", { ticketKey: deploy.key })).ticket.summary).toBe(
          ALL_THREE,
        );
        const plain = (yield* call("read_ticket", { ticketKey: open.key })).ticket;
        expect("summary" in plain).toBe(false);
      }),
    ),
  );

  it.effect("drops a blocker once it is done, and counts one comment in the singular", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const blocker = yield* call("create_ticket", { title: "Build" });
        const blocked = yield* call("create_ticket", { title: "Deploy" });
        yield* call("link_ticket", { ticketId: blocked.id, addBlockedBy: [blocker.id] });
        yield* call("comment_on_ticket", { ticketKey: blocked.key, body: "Noted." });

        expect((yield* call("read_ticket", { ticketKey: blocked.key })).ticket.summary).toBe(
          "Blocked by: PRO-1\n1 comment",
        );
        yield* call("move_ticket", { ticketId: blocker.id, status: "done" });
        const board = yield* call("read_board", {});
        expect(board.tickets.find((t) => t.id === blocked.id)?.summary).toBe("1 comment");
        expect((yield* call("read_ticket", { ticketKey: blocked.key })).ticket.summary).toBe(
          "1 comment",
        );
      }),
    ),
  );

  it.effect("leaves a ticket with nothing to show without any summary", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { call } = yield* makeHarness();
        const ticket = yield* call("create_ticket", { title: "Quiet" });
        const fromBoard = (yield* call("read_board", {})).tickets[0]!;
        const fromTicket = (yield* call("read_ticket", { ticketKey: ticket.key })).ticket;
        for (const shown of [fromBoard, fromTicket]) {
          expect("summary" in shown).toBe(false);
          expect(JSON.stringify(shown)).not.toMatch(/Blocked by|comment|MUST/);
        }
      }),
    ),
  );
});
