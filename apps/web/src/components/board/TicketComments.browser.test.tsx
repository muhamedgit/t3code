import {
  EnvironmentId,
  TicketCommentId,
  TicketId,
  type TicketComment,
  type TicketCommentListInput,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  canAdd: true,
  canDelete: true,
  confirm: vi.fn(),
  list: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
}));

// Commands and permission atoms stand in for themselves, so a test reads which one was asked for.
vi.mock(
  import("~/state/board"),
  () =>
    ({
      boardEnvironment: {
        listComments: { name: "list" },
        addComment: { name: "add", permissionAtom: () => "canAdd" },
        deleteComment: { name: "remove", permissionAtom: () => "canDelete" },
      },
    }) as never,
);
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: string) => (atom === "canAdd" ? state.canAdd : state.canDelete)) as never,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { name: "list" | "add" | "remove" }) => state[command.name]) as never,
}));
vi.mock(import("~/confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: state.confirm as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((select: (settings: { timestampFormat: "locale" }) => unknown) =>
    select({ timestampFormat: "locale" })) as never,
}));

import { render } from "../../../test/render";
import { TicketComments } from "./TicketComments";

const environmentId = EnvironmentId.make("environment");
const ticketId = TicketId.make("ticket");
const PAGE_SIZE = 2;

let stored: TicketComment[] = [];

const comment = (n: number, overrides: Partial<TicketComment> = {}): TicketComment => ({
  id: TicketCommentId.make(`comment_${n}`),
  ticketId,
  authorKind: "user",
  authorLabel: "User",
  body: `Comment ${n}`,
  consensus: null,
  createdAt: `2026-11-01T00:00:0${n}.000Z`,
  ...overrides,
});

/** The server's paging in miniature: newest first, a cursor that is the count already sent. */
function serveList(input: TicketCommentListInput) {
  const newestFirst = stored.toReversed();
  const from = input.cursor === undefined ? 0 : Number(input.cursor);
  const comments = newestFirst.slice(from, from + PAGE_SIZE);
  const next = from + PAGE_SIZE;
  return {
    _tag: "Success",
    value: { comments, nextCursor: next < newestFirst.length ? String(next) : null },
  };
}

function setup(...seed: ReadonlyArray<TicketComment>) {
  stored = [...seed];
  state.canAdd = true;
  state.canDelete = true;
  state.confirm.mockReset().mockResolvedValue(true);
  state.list
    .mockReset()
    .mockImplementation(async ({ input }: { input: TicketCommentListInput }) => serveList(input));
  state.add.mockReset().mockImplementation(async ({ input }) => {
    const added = comment(stored.length + 1, { body: input.body });
    stored.push(added);
    return { _tag: "Success", value: added };
  });
  state.remove.mockReset().mockImplementation(async ({ input }) => {
    stored = stored.filter((candidate) => candidate.id !== input.commentId);
    return { _tag: "Success", value: undefined };
  });
}

const comments = () => <TicketComments environmentId={environmentId} ticket={{ id: ticketId }} />;

it("adds a comment, clears the composer and reads the comments again", async () => {
  setup(comment(1));
  await using screen = await render(comments());
  await expect.element(screen.getByText("Comment 1")).toBeVisible();

  await userEvent.type(screen.getByRole("textbox", { name: "Add a comment" }), "A new thought");
  await userEvent.click(screen.getByRole("button", { name: "Comment", exact: true }));

  await expect.element(screen.getByText("A new thought")).toBeVisible();
  expect(state.add).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { ticketId, body: "A new thought" },
  });
  // Opening the dialog, then once more after the add.
  expect(state.list).toHaveBeenCalledTimes(2);
  await expect.element(screen.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
});

it("lists the newest comments last and pages back with Load older", async () => {
  setup(comment(1), comment(2), comment(3), comment(4), comment(5));
  await using screen = await render(comments());

  await expect.element(screen.getByText("Comment 5")).toBeVisible();
  await expect.element(screen.getByText("Comment 3")).not.toBeInTheDocument();
  const order = () =>
    [...screen.container.querySelectorAll("article p")].map((node) => node.textContent);
  expect(order()).toEqual(["Comment 4", "Comment 5"]);

  await userEvent.click(screen.getByRole("button", { name: "Load older" }));
  await expect.element(screen.getByText("Comment 3")).toBeVisible();
  expect(order()).toEqual(["Comment 2", "Comment 3", "Comment 4", "Comment 5"]);
  expect(state.list).toHaveBeenLastCalledWith({
    environmentId,
    input: { ticketId, cursor: "2" },
  });

  await userEvent.click(screen.getByRole("button", { name: "Load older" }));
  await expect.element(screen.getByText("Comment 1")).toBeVisible();
  expect(order()).toEqual(["Comment 1", "Comment 2", "Comment 3", "Comment 4", "Comment 5"]);
  await expect.element(screen.getByRole("button", { name: "Load older" })).not.toBeInTheDocument();
});

it("deletes the user's own comment only after confirmation, and never an agent's", async () => {
  setup(comment(1, { authorKind: "agent", authorLabel: "Critic · round 1" }), comment(2));
  await using screen = await render(comments());
  await expect.element(screen.getByText("Comment 2")).toBeVisible();

  await expect
    .element(screen.getByRole("button", { name: "Delete comment by Critic · round 1" }))
    .not.toBeInTheDocument();

  state.confirm.mockResolvedValueOnce(false);
  await userEvent.click(screen.getByRole("button", { name: "Delete comment by User" }));
  expect(state.confirm).toHaveBeenCalledTimes(1);
  expect(state.confirm.mock.calls[0]?.[1]).toEqual({ variant: "destructive" });
  expect(state.remove).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Comment 2")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Delete comment by User" }));
  await expect.element(screen.getByText("Comment 2")).not.toBeInTheDocument();
  expect(state.remove).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { commentId: TicketCommentId.make("comment_2") },
  });
  await expect.element(screen.getByText("Comment 1")).toBeVisible();
});

it("hides Delete without permission to delete, and the composer without permission to add", async () => {
  setup(comment(1));
  state.canDelete = false;
  state.canAdd = false;
  await using screen = await render(comments());

  await expect.element(screen.getByText("Comment 1")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Delete comment/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("textbox", { name: "Add a comment" }))
    .not.toBeInTheDocument();
});

it("offers to try again when the comments cannot be read", async () => {
  setup(comment(1));
  state.list.mockResolvedValueOnce({ _tag: "Failure" });
  await using screen = await render(comments());

  await expect.element(screen.getByText("Comments could not be loaded.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await expect.element(screen.getByText("Comment 1")).toBeVisible();
});
