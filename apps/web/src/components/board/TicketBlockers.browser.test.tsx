import {
  BoardId,
  EnvironmentId,
  ProjectId,
  TicketId,
  TicketKey,
  type BoardState,
  type Ticket,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  canEdit: true,
  linkTicket: vi.fn(),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => state.canEdit) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.linkTicket) as never,
}));

import { render } from "../../../test/render";
import { BlockedBadge, TicketBlockers } from "./TicketBlockers";

const environmentId = EnvironmentId.make("environment");
const AT = "2026-11-01T00:00:00.000Z";

const ticket = (id: string, overrides: Partial<Ticket> = {}): Ticket => ({
  id: TicketId.make(id),
  boardId: BoardId.make("board"),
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

const boardOf = (tickets: ReadonlyArray<Ticket>): BoardState => ({
  board: {
    id: BoardId.make("board"),
    projectId: ProjectId.make("project"),
    name: "Board",
    keyPrefix: "SENT",
    nextKeySeq: tickets.length + 1,
    createdAt: AT,
    updatedAt: AT,
  },
  sprints: [],
  tickets,
});

const deploy = ticket("deploy", {
  links: { threads: [], pullRequests: [], blockedBy: [TicketId.make("build")] },
});

function setup() {
  state.canEdit = true;
  state.linkTicket.mockReset().mockResolvedValue({ _tag: "Success" });
}

it("shows Blocked on a card until its blocker is done", async () => {
  setup();
  const open = boardOf([deploy, ticket("build", { status: "doing" })]);
  await using screen = await render(<BlockedBadge state={open} ticket={deploy} />);
  await expect.element(screen.getByText("Blocked")).toBeVisible();

  const finished = boardOf([deploy, ticket("build", { status: "done" })]);
  await screen.rerender(<BlockedBadge state={finished} ticket={deploy} />);
  await expect.element(screen.getByText("Blocked")).not.toBeInTheDocument();
});

it("lists blockers, removes one, and adds another from the picker", async () => {
  setup();
  const board = boardOf([deploy, ticket("build"), ticket("lint")]);
  await using screen = await render(
    <TicketBlockers
      environmentId={environmentId}
      state={board}
      ticket={deploy}
      onOpenTicket={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("Ticket build")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Remove blocker SENT-build" }));
  expect(state.linkTicket).toHaveBeenLastCalledWith({
    environmentId,
    input: { ticketId: deploy.id, removeBlockedBy: ["build"] },
  });

  await userEvent.click(screen.getByRole("combobox", { name: "Add a blocker" }));
  // The only other ticket offered is lint: build already blocks, deploy is this ticket.
  await userEvent.click(page.getByRole("option", { name: /Ticket lint/ }));
  expect(state.linkTicket).toHaveBeenLastCalledWith({
    environmentId,
    input: { ticketId: deploy.id, addBlockedBy: ["lint"] },
  });
});

it("shows blockers read-only without permission to write the board", async () => {
  setup();
  state.canEdit = false;
  const board = boardOf([deploy, ticket("build"), ticket("lint")]);
  await using screen = await render(
    <TicketBlockers
      environmentId={environmentId}
      state={board}
      ticket={deploy}
      onOpenTicket={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("Ticket build")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Remove blocker/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
});
