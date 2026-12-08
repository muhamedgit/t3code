import "~/index.css";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ subagents: [] as unknown[] }));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: { subagents: state.subagents } }) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { render } from "../../../test/render";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { RoundsPanel } from "./RoundsPanel";

const parentRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("parent"));

const agent = (title: string, result: string | null = null, childThreadId = title) => {
  const { thread } = makeThreadProjectionFixture();
  return {
    id: NodeId.make(`agent-${title}`),
    threadId: parentRef.threadId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(childThreadId),
    nativeTaskRef: null,
    prompt: "Do the work",
    title,
    model: null,
    status: result === null ? "running" : "completed",
    result,
    startedAt: null,
    completedAt: null,
    updatedAt: thread.updatedAt,
  };
};

const verdictText = (verdict: "converged" | "refine", round: number, must: string[]) =>
  [
    `Reviewed the round.`,
    "",
    `VERDICT: ${verdict}`,
    `ROUND: ${round}/3`,
    must.length === 0
      ? "MUST: none"
      : ["MUST:", ...must.map((m, i) => `${i + 1}. ${m}`)].join("\n"),
    "NICE:",
    "1. a.ts — naming → rename",
  ].join("\n");

function setup(subagents: ReadonlyArray<ReturnType<typeof agent>>) {
  state.subagents = [...subagents];
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
}

const threeRounds = () => [
  agent("Planner · round 1", "plan"),
  agent("Critic · round 1", verdictText("refine", 1, ["first"])),
  agent("Planner · round 2", "plan 2"),
  agent("Critic · round 2", verdictText("refine", 2, ["second"])),
  agent("Planner · round 3", "plan 3"),
  agent("Critic · round 3", verdictText("refine", 3, ["third", "fourth"])),
];

it("shows a group per round, and Needs your decision when the last critic still refines", async () => {
  setup(threeRounds());
  await using screen = await render(
    <RoundsPanel threadRef={parentRef} composerDraftTarget={parentRef} />,
    { router: "/" },
  );

  for (const round of [1, 2, 3]) {
    await expect.element(screen.getByRole("region", { name: `Round ${round}` })).toBeVisible();
  }
  await expect.element(screen.getByRole("status")).toHaveTextContent("Needs your decision");
  const last = screen.getByRole("region", { name: "Round 3" });
  await expect.element(last.getByText("2 MUST")).toBeVisible();
  await last.getByRole("button", { name: "Details" }).click();
  await expect.element(last.getByText("third")).toBeVisible();
  await expect.element(last.getByRole("region", { name: "NICE" })).toBeVisible();
});

it("does not ask for a decision before the last round", async () => {
  setup(threeRounds().slice(0, 4));
  await using screen = await render(
    <RoundsPanel threadRef={parentRef} composerDraftTarget={parentRef} />,
    { router: "/" },
  );

  await expect.element(screen.getByRole("region", { name: "Round 2" })).toBeVisible();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
});

it("shows only status and Open transcript for a child with no verdict", async () => {
  setup([agent("Critic · round 1", null)]);
  await using screen = await render(
    <RoundsPanel threadRef={parentRef} composerDraftTarget={parentRef} />,
    { router: "/" },
  );

  const card = screen.getByRole("region", { name: "Round 1" });
  await expect.element(card.getByText("Running")).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Open transcript" })).toBeVisible();
  await expect.element(card.getByText("Refine")).not.toBeInTheDocument();
  await expect.element(card.getByRole("button", { name: "Details" })).not.toBeInTheDocument();
  await expect
    .element(card.getByRole("button", { name: "Note to next round" }))
    .not.toBeInTheDocument();
});

it("lists children whose titles do not parse under Other delegates", async () => {
  setup([agent("Planner · round 1", "plan"), agent("Explore the repo", "found it")]);
  await using screen = await render(
    <RoundsPanel threadRef={parentRef} composerDraftTarget={parentRef} />,
    { router: "/" },
  );

  const other = screen.getByRole("region", { name: "Other delegates" });
  await expect.element(other.getByText("Explore the repo")).toBeVisible();
  await expect.element(other.getByRole("button", { name: "Open transcript" })).toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "Round 1" }).getByText("Explore the repo"))
    .not.toBeInTheDocument();
});

it("prefills the composer draft with the note, keeps what was typed, and leaves it unsent in the draft", async () => {
  setup(threeRounds().slice(0, 4));
  useComposerDraftStore.getState().setPrompt(parentRef, "Already typing");
  await using screen = await render(
    <RoundsPanel threadRef={parentRef} composerDraftTarget={parentRef} />,
    { router: "/" },
  );

  await screen
    .getByRole("region", { name: "Round 2" })
    .getByRole("button", { name: "Note to next round" })
    .click();

  expect(readComposerDraftPrompt(parentRef)).toBe(
    [
      "Already typing",
      "",
      "Note to round 3, after Critic round 2:",
      "",
      "MUST items from that round:",
      "1. second",
      "",
      "My note: ",
    ].join("\n"),
  );

  await screen.getByRole("button", { name: "Clear note" }).click();
  expect(readComposerDraftPrompt(parentRef)).toBe("Already typing");
  await expect.element(screen.getByRole("button", { name: "Clear note" })).not.toBeInTheDocument();
});
