import { BoardId, EnvironmentId, TicketId, TicketKey, type Ticket } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  canEdit: true,
  updateTicket: vi.fn(),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => state.canEdit) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.updateTicket) as never,
}));

import { render } from "../../../test/render";
import { TicketConsensus, TicketConsensusBadges } from "./TicketConsensus";

const environmentId = EnvironmentId.make("environment");
const AT = "2026-11-01T00:00:00.000Z";

const ticket = (consensus?: Ticket["consensus"]): Ticket => ({
  id: TicketId.make("ticket"),
  boardId: BoardId.make("board"),
  key: TicketKey.make("SENT-1"),
  title: "Ticket",
  description: "",
  status: "doing",
  priority: "none",
  labels: [],
  sprintId: null,
  order: 0,
  links: { threads: [], pullRequests: [] },
  createdAt: AT,
  updatedAt: AT,
  archivedAt: null,
  ...(consensus === undefined ? {} : { consensus }),
});

function setup() {
  state.canEdit = true;
  state.updateTicket.mockReset().mockResolvedValue({ _tag: "Success" });
}

it("shows the round, verdict and MUST count on a card without a decision chip before the last round", async () => {
  setup();
  await using screen = await render(
    <TicketConsensusBadges ticket={ticket({ verdict: "refine", round: 2, of: 3, mustCount: 3 })} />,
  );

  await expect.element(screen.getByText("Round 2/3 · refine · 3 MUST")).toBeVisible();
  await expect.element(screen.getByText("Needs your decision")).not.toBeInTheDocument();
});

it("shows Needs your decision at refine on the last round", async () => {
  setup();
  await using screen = await render(
    <TicketConsensusBadges ticket={ticket({ verdict: "refine", round: 3, of: 3, mustCount: 1 })} />,
  );

  await expect.element(screen.getByText("Round 3/3 · refine · 1 MUST")).toBeVisible();
  await expect.element(screen.getByText("Needs your decision")).toBeVisible();
});

it("shows Converged without a decision chip, and nothing without a consensus", async () => {
  setup();
  await using screen = await render(
    <TicketConsensusBadges
      ticket={ticket({ verdict: "converged", round: 3, of: 3, mustCount: 0 })}
    />,
  );
  await expect.element(screen.getByText("Converged")).toBeVisible();
  await expect.element(screen.getByText("Needs your decision")).not.toBeInTheDocument();

  await screen.rerender(<TicketConsensusBadges ticket={ticket()} />);
  await expect.element(screen.getByText("Converged")).not.toBeInTheDocument();
});

it("clears the consensus with update_ticket and a null consensus", async () => {
  setup();
  await using screen = await render(
    <TicketConsensus
      environmentId={environmentId}
      ticket={ticket({ verdict: "refine", round: 3, of: 3, mustCount: 2 })}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Clear" }));

  expect(state.updateTicket).toHaveBeenCalledOnce();
  expect(state.updateTicket).toHaveBeenLastCalledWith({
    environmentId,
    input: { ticketId: "ticket", consensus: null },
  });
});

it("hides Clear without permission to write the board, and the section without a consensus", async () => {
  setup();
  state.canEdit = false;
  await using screen = await render(
    <TicketConsensus
      environmentId={environmentId}
      ticket={ticket({ verdict: "refine", round: 3, of: 3, mustCount: 2 })}
    />,
  );
  await expect.element(screen.getByText("Needs your decision")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Clear" })).not.toBeInTheDocument();

  state.canEdit = true;
  await screen.rerender(<TicketConsensus environmentId={environmentId} ticket={ticket()} />);
  await expect.element(screen.getByText("Consensus")).not.toBeInTheDocument();
});
