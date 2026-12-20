import { describe, expect, it } from "@effect/vitest";
import {
  BoardId,
  type BoardState,
  ProjectId,
  type Sprint,
  SprintId,
  type Ticket,
  type TicketComment,
  TicketCommentId,
  TicketId,
  TicketKey,
  TicketLabel,
} from "@t3tools/contracts";

import {
  boardColumn,
  boardColumns,
  boardDropPosition,
  boardLabels,
  boardScopeCounts,
  isOwnTicketComment,
  resolveBoardScope,
  ticketBlockerCandidates,
  ticketNeedsDecision,
  ticketCommentsFromPage,
  ticketCommentsWithNewestPage,
  ticketCommentsWithOlderPage,
  ticketCommentsWithout,
  ticketOpenBlockers,
} from "./board.ts";

const BOARD_ID = BoardId.make("board_1");
const AT = "2026-11-01T00:00:00.000Z";

const ticket = (id: string, overrides: Partial<Ticket> = {}): Ticket => ({
  id: TicketId.make(id),
  boardId: BOARD_ID,
  key: TicketKey.make(`SENT-${id}`),
  title: `Ticket ${id}`,
  description: "",
  status: "todo",
  priority: "none",
  labels: [],
  sprintId: null,
  order: 0,
  links: { threads: [], pullRequests: [] },
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
  ...overrides,
});

const sprint = (id: string, state: Sprint["state"], order: number): Sprint => ({
  id: SprintId.make(id),
  boardId: BOARD_ID,
  name: id,
  goal: null,
  state,
  startsAt: null,
  endsAt: null,
  order,
  createdAt: AT,
  updatedAt: AT,
});

const board = (
  tickets: ReadonlyArray<Ticket>,
  sprints: ReadonlyArray<Sprint> = [],
): BoardState => ({
  board: {
    id: BOARD_ID,
    projectId: ProjectId.make("project-1"),
    name: "Board",
    keyPrefix: "SENT",
    nextKeySeq: tickets.length + 1,
    createdAt: AT,
    updatedAt: AT,
  },
  sprints,
  tickets,
});

describe("board state helpers", () => {
  it("opens on the requested sprint, else the active one, else the backlog", () => {
    const state = board([], [sprint("s1", "closed", 0), sprint("s2", "active", 1)]);
    expect(resolveBoardScope(state, "s1")).toBe("s1");
    expect(resolveBoardScope(state, "missing")).toBe("s2");
    expect(resolveBoardScope(state, "backlog")).toBe("backlog");
    expect(resolveBoardScope(board([]), undefined)).toBe("backlog");
  });

  it("groups one scope's tickets by status in column order", () => {
    const sprintId = SprintId.make("s1");
    const state = board([
      ticket("a", { order: 1 }),
      ticket("b", { order: 0 }),
      ticket("c", { status: "doing" }),
      ticket("d", { sprintId }),
    ]);
    const columns = boardColumns(state, "backlog", {});
    expect(columns.get("todo")?.map((t) => t.id)).toEqual(["b", "a"]);
    expect(columns.get("doing")?.map((t) => t.id)).toEqual(["c"]);
    expect(columns.get("done")).toEqual([]);
    expect(boardColumn(state, sprintId, "todo").map((t) => t.id)).toEqual(["d"]);
  });

  it("filters by text, priority and label", () => {
    const state = board([
      ticket("a", { title: "Fix login", priority: "high", labels: [TicketLabel.make("auth")] }),
      ticket("b", { title: "Write docs", order: 1 }),
    ]);
    const shown = (filter: Parameters<typeof boardColumns>[2]) =>
      boardColumns(state, "backlog", filter)
        .get("todo")
        ?.map((t) => t.id);
    expect(shown({ query: "login" })).toEqual(["a"]);
    expect(shown({ query: "SENT-b" })).toEqual(["b"]);
    expect(shown({ priorities: ["high"] })).toEqual(["a"]);
    expect(shown({ labels: ["auth"] })).toEqual(["a"]);
    expect(boardLabels(state)).toEqual(["auth"]);
  });

  it("counts tickets per scope", () => {
    const counts = boardScopeCounts(
      board([ticket("a"), ticket("b", { sprintId: SprintId.make("s1") })]),
    );
    expect(counts.get("backlog")).toBe(1);
    expect(counts.get(SprintId.make("s1"))).toBe(1);
  });

  it("places a drop before the same ticket in the whole column when a filter hides some", () => {
    const column = ["a", "b", "c", "d"].map((id, order) => ticket(id, { order }));
    const [a, , c, d] = column;
    // b is hidden; dropping d between a and c lands before c.
    const shown = [a!, c!, d!];
    expect(boardDropPosition(column, shown, 1, d!.id)).toBe(2);
    expect(boardDropPosition(column, shown, 0, d!.id)).toBe(0);
    // Past the last shown ticket other than the moving one: last.
    expect(boardDropPosition(column, shown, 2, a!.id)).toBe(3);
  });
});

describe("ticket blockers", () => {
  const blockedBy = (...ids: ReadonlyArray<string>) => ({
    links: { threads: [], pullRequests: [], blockedBy: ids.map((id) => TicketId.make(id)) },
  });

  it("holds a ticket up while a blocker on the board is not done", () => {
    const waiting = ticket("a", blockedBy("b", "c", "gone"));
    const state = board([waiting, ticket("b", { status: "doing" }), ticket("c")]);
    expect(ticketOpenBlockers(state, waiting).map((t) => t.id)).toEqual(["b", "c"]);

    const finished = board([
      waiting,
      ticket("b", { status: "done" }),
      ticket("c", { archivedAt: AT }),
    ]);
    expect(ticketOpenBlockers(finished, waiting)).toEqual([]);
    expect(ticketOpenBlockers(board([ticket("z")]), ticket("z"))).toEqual([]);
  });

  it("offers every other ticket except current blockers and those the server would refuse", () => {
    const state = board([
      ticket("a", blockedBy("b")),
      ticket("b"),
      ticket("c", blockedBy("a")),
      ticket("d", blockedBy("c")),
      ticket("e"),
      ticket("f", { archivedAt: AT }),
    ]);
    const a = state.tickets[0]!;
    // c and d depend on a, directly or through each other: blocking a on them would loop.
    expect(ticketBlockerCandidates(state, a).map((t) => t.id)).toEqual(["e"]);
  });
});

describe("ticketNeedsDecision", () => {
  const withConsensus = (verdict: "converged" | "refine", round: number) =>
    ticket("a", { consensus: { verdict, round, of: 3, mustCount: verdict === "refine" ? 1 : 0 } });

  it("is true only at refine on the last round", () => {
    expect(ticketNeedsDecision(withConsensus("refine", 3))).toBe(true);
    expect(ticketNeedsDecision(withConsensus("refine", 2))).toBe(false);
    expect(ticketNeedsDecision(withConsensus("converged", 3))).toBe(false);
    expect(ticketNeedsDecision(ticket("a"))).toBe(false);
  });
});

describe("ticket comments", () => {
  const comment = (n: number, overrides: Partial<TicketComment> = {}): TicketComment => ({
    id: TicketCommentId.make(`comment_${String(n).padStart(2, "0")}`),
    ticketId: TicketId.make("a"),
    authorKind: "user",
    authorLabel: "User",
    body: `Comment ${n}`,
    consensus: null,
    createdAt: `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`,
    ...overrides,
  });
  // The server sends a page newest first.
  const page = (numbers: ReadonlyArray<number>, nextCursor: string | null) => ({
    comments: numbers.map((n) => comment(n)),
    nextCursor,
  });
  const bodies = (view: { readonly comments: ReadonlyArray<TicketComment> }) =>
    view.comments.map((c) => c.body);

  it("shows a page oldest first", () => {
    const view = ticketCommentsFromPage(page([3, 2, 1], null));
    expect(bodies(view)).toEqual(["Comment 1", "Comment 2", "Comment 3"]);
  });

  it("lays an older page in front and moves the cursor back", () => {
    const first = ticketCommentsFromPage(page([5, 4], "cursor-4"));
    const view = ticketCommentsWithOlderPage(first, page([3, 2], "cursor-2"));
    expect(bodies(view)).toEqual(["Comment 2", "Comment 3", "Comment 4", "Comment 5"]);
    expect(view.nextCursor).toBe("cursor-2");
  });

  it("keeps loaded older pages and their cursor when the newest page is read again", () => {
    const loaded = ticketCommentsWithOlderPage(
      ticketCommentsFromPage(page([5, 4], "cursor-4")),
      page([3, 2], "cursor-2"),
    );
    const view = ticketCommentsWithNewestPage(loaded, page([6, 5], "cursor-5"));
    expect(bodies(view)).toEqual(["Comment 2", "Comment 3", "Comment 4", "Comment 5", "Comment 6"]);
    expect(view.nextCursor).toBe("cursor-2");
  });

  it("follows the newest page's cursor while no older page was loaded", () => {
    const held = ticketCommentsFromPage(page([5, 4], "cursor-4"));
    const view = ticketCommentsWithNewestPage(held, page([6, 5], "cursor-5"));
    expect(view.nextCursor).toBe("cursor-5");
    // The comment that dropped off the newest page is still held.
    expect(bodies(view)).toEqual(["Comment 4", "Comment 5", "Comment 6"]);
  });

  it("stays at the end when every older comment is already held", () => {
    const held = ticketCommentsFromPage(page([2, 1], null));
    const view = ticketCommentsWithNewestPage(held, page([3, 2], "cursor-2"));
    expect(view.nextCursor).toBeNull();
    expect(bodies(view)).toEqual(["Comment 1", "Comment 2", "Comment 3"]);
  });

  it("drops a deleted comment even though the held list is merged, not replaced", () => {
    const held = ticketCommentsFromPage(page([3, 2, 1], null));
    const removed = ticketCommentsWithout(held, held.comments[1]!.id);
    const view = ticketCommentsWithNewestPage(removed, page([3, 1], null));
    expect(bodies(view)).toEqual(["Comment 1", "Comment 3"]);
  });

  it("calls only the user's comments its own", () => {
    expect(isOwnTicketComment(comment(1))).toBe(true);
    expect(isOwnTicketComment(comment(1, { authorKind: "agent" }))).toBe(false);
  });
});
