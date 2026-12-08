import {
  EnvironmentId,
  ThreadId,
  TicketId,
  type TicketThreadStatesResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  canRemove: true,
  query: { data: null, error: null, isSuccess: false } as {
    data: TicketThreadStatesResult | null;
    error: string | null;
    isSuccess: boolean;
  },
  shells: [] as Array<{ id: string; environmentId: string; title: string }>,
  navigate: vi.fn(),
  linkTicket: vi.fn(),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => state.canRemove) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.linkTicket) as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => state.query) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useThreadShells: (() => state.shells) as never,
}));

import { render } from "../../../test/render";
import { TicketThreadLinks } from "./TicketThreadLinks";

const environmentId = EnvironmentId.make("environment");
const ticketId = TicketId.make("ticket");
const live = ThreadId.make("live-thread");
const shelved = ThreadId.make("shelved-thread");
const gone = ThreadId.make("gone-thread");

const ticket = {
  id: ticketId,
  links: { threads: [live, shelved, gone], pullRequests: [] },
};

function setup() {
  state.canRemove = true;
  state.query = { data: null, error: null, isSuccess: false };
  state.shells = [{ id: live, environmentId, title: "Live thread" }];
  state.navigate.mockReset();
  state.linkTicket.mockReset().mockResolvedValue({ _tag: "Success" });
}

const answered = (): TicketThreadStatesResult => ({
  threads: [
    { threadId: live, state: "active", title: "Live thread" },
    { threadId: shelved, state: "archived", title: "Shelved thread" },
    { threadId: gone, state: "deleted", title: null },
  ],
});

const links = () => <TicketThreadLinks environmentId={environmentId} ticket={ticket} />;

it("opens an archived thread that has no loaded shell", async () => {
  setup();
  state.query = { data: answered(), error: null, isSuccess: true };
  await using screen = await render(links());

  const archived = screen.getByRole("button", { name: /Shelved thread/ });
  await expect.element(archived).toBeEnabled();
  await expect.element(screen.getByText("Archived")).toBeVisible();
  await userEvent.click(archived);
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId: shelved },
  });
});

it("offers to remove a deleted thread's link, and only that", async () => {
  setup();
  state.query = { data: answered(), error: null, isSuccess: true };
  await using screen = await render(links());

  await expect.element(screen.getByText("Thread deleted")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /Remove link to deleted thread/ }));
  expect(state.linkTicket).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { ticketId, removeThreads: [gone] },
  });
});

it("hides Remove without permission to write the board", async () => {
  setup();
  state.canRemove = false;
  state.query = { data: answered(), error: null, isSuccess: true };
  await using screen = await render(links());

  await expect.element(screen.getByText("Thread deleted")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
});

it.each([
  ["loading", { data: null, error: null, isSuccess: false }],
  ["failed", { data: null, error: "The environment request failed.", isSuccess: false }],
])("shows every link as it did and no Remove while %s", async (_name, query) => {
  setup();
  state.query = query;
  await using screen = await render(links());

  await expect.element(screen.getByRole("button", { name: /Live thread/ })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: gone })).toBeDisabled();
  await expect.element(screen.getByText("Thread deleted")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Archived")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
});
