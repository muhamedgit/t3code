import type { WorkflowStep } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveWorkflowRounds, readStepVerdict } from "./workflowRounds.logic";

const block = ["VERDICT: refine", "ROUND: 2/3", "MUST:", "1. first", "NICE:", "1. tidy"].join("\n");

describe("readStepVerdict", () => {
  it("reads the verdict from a report", () => {
    expect(readStepVerdict({ report: `Reviewed.\n\n${block}` })).toMatchObject({
      verdict: "refine",
      round: 2,
      must: ["first"],
    });
  });

  it("is null for a step with no result, no report or no block", () => {
    expect(readStepVerdict(null)).toBeNull();
    expect(readStepVerdict({ summary: block })).toBeNull();
    expect(readStepVerdict({ report: "looks fine" })).toBeNull();
    expect(readStepVerdict([block])).toBeNull();
  });

  it("is null for a result stored as cut text, even when a whole block shows in it", () => {
    expect(readStepVerdict(`${block}…`)).toBeNull();
    expect(readStepVerdict(`${JSON.stringify({ report: block })}…`)).toBeNull();
  });

  it("is null for a report that ends in the cut mark", () => {
    expect(readStepVerdict({ report: `${block}…` })).toBeNull();
  });
});

describe("deriveWorkflowRounds", () => {
  const beat = (name: string, kind = "agent", result: WorkflowStep["result"] = null) => ({
    name,
    kind,
    result,
  });

  it("groups agent steps by round in order, reading the thread title before the step name", () => {
    const beats = [
      beat("critic 2", "agent", { report: block }),
      beat("planner 1"),
      beat("critic 1"),
      beat("Planner · round 2", "step"),
      beat("setup"),
    ];
    const titles: Record<string, string> = {
      "critic 2": "Critic · round 2",
      "planner 1": "Planner · round 1",
      "critic 1": "Critic · round 1",
    };
    const rounds = deriveWorkflowRounds(beats, (b) => titles[b.name] ?? null);
    expect(rounds.map(({ round, steps }) => [round, steps.map((s) => s.role)])).toEqual([
      [1, ["Planner", "Critic"]],
      [2, ["Critic"]],
    ]);
    expect(rounds[1]?.steps[0]?.verdict?.verdict).toBe("refine");
  });

  it("falls back to the step name only when there is no title", () => {
    const named = [beat("Critic · round 1")];
    expect(deriveWorkflowRounds(named, () => null)).toHaveLength(1);
    expect(deriveWorkflowRounds(named, () => "Fix the login bug")).toHaveLength(0);
  });

  it("is empty when no title reads as a round", () => {
    expect(deriveWorkflowRounds([beat("implement")], () => "Fix the bug")).toEqual([]);
  });
});
