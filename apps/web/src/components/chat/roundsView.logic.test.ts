import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveRoundsView, hasRoundChildren, nextRoundNote } from "./roundsView.logic";

const agent = (
  title: string | null,
  result: string | null = null,
  childThreadId: string | null = `thread-${title}`,
) => ({ id: `agent-${title}`, title, result, childThreadId }) as unknown as OrchestrationV2Subagent;

const critic = (round: number, verdict: "converged" | "refine", must: string[] = []) =>
  agent(
    `Critic · round ${round}`,
    [
      `VERDICT: ${verdict}`,
      `ROUND: ${round}/3`,
      must.length === 0
        ? "MUST: none"
        : ["MUST:", ...must.map((m, i) => `${i + 1}. ${m}`)].join("\n"),
      "NICE: none",
    ].join("\n"),
  );

describe("deriveRoundsView", () => {
  it("groups children by round in order, keeping the projection order inside a round", () => {
    const view = deriveRoundsView([
      critic(2, "refine", ["b"]),
      agent("Planner · round 2"),
      agent("Planner · round 1"),
      critic(1, "refine", ["a"]),
    ]);
    expect(
      view.rounds.map(({ round, children }) => [round, children.map((c) => c.subagent.title)]),
    ).toEqual([
      [1, ["Planner · round 1", "Critic · round 1"]],
      [2, ["Critic · round 2", "Planner · round 2"]],
    ]);
  });

  it("asks for a decision when the latest critic refines on its last round", () => {
    const view = deriveRoundsView([
      critic(1, "refine", ["a"]),
      critic(2, "refine", ["b"]),
      critic(3, "refine", ["c"]),
    ]);
    expect(view.needsDecision).toBe(true);
  });

  it.each([
    ["refine before the last round", [critic(1, "refine", ["a"]), critic(2, "refine", ["b"])]],
    ["converged on the last round", [critic(2, "refine", ["b"]), critic(3, "converged")]],
    [
      "a last critic that has no verdict yet",
      [critic(2, "refine", ["b"]), agent("Critic · round 3")],
    ],
    ["only planners", [agent("Planner · round 1")]],
  ])("does not ask for a decision with %s", (_name, children) => {
    expect(deriveRoundsView(children).needsDecision).toBe(false);
  });

  it("lists children whose titles do not parse as other delegates, and skips remote ones", () => {
    const view = deriveRoundsView([
      agent("Planner · round 1"),
      agent("Explore the repo"),
      agent(null),
      agent("Critic · round 1", null, null),
    ]);
    expect(view.rounds.map(({ round }) => round)).toEqual([1]);
    expect(view.other.map((entry) => entry.title)).toEqual(["Explore the repo", null]);
  });
});

describe("hasRoundChildren", () => {
  it("is true only when a child with a thread has a round title", () => {
    expect(hasRoundChildren([agent("Explore the repo")])).toBe(false);
    expect(hasRoundChildren([agent("Critic · round 1", null, null)])).toBe(false);
    expect(hasRoundChildren([agent("Explore the repo"), agent("Planner · round 1")])).toBe(true);
  });
});

describe("nextRoundNote", () => {
  const child = (subagent: OrchestrationV2Subagent) =>
    deriveRoundsView([subagent]).rounds[0]!.children[0]!;

  it("quotes the MUST items of a refine round", () => {
    expect(nextRoundNote(child(critic(2, "refine", ["fix a", "fix b"])))).toBe(
      [
        "Note to round 3, after Critic round 2:",
        "",
        "MUST items from that round:",
        "1. fix a",
        "2. fix b",
        "",
        "My note: ",
      ].join("\n"),
    );
  });

  it("offers no note for a converged round or one without a verdict", () => {
    expect(nextRoundNote(child(critic(1, "converged")))).toBeNull();
    expect(nextRoundNote(child(agent("Critic · round 1")))).toBeNull();
  });
});
