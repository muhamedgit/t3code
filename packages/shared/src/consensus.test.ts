import { describe, expect, it } from "vite-plus/test";

import { parseRoundTitle, parseVerdictBlock } from "./consensus.ts";

describe("parseRoundTitle", () => {
  it("reads the role and round of a delegated child", () => {
    expect(parseRoundTitle("Planner · round 1")).toEqual({ role: "Planner", round: 1 });
    expect(parseRoundTitle("Critic · Round 12")).toEqual({ role: "Critic", round: 12 });
    expect(parseRoundTitle("Code reviewer · ROUND 2")).toEqual({
      role: "Code reviewer",
      round: 2,
    });
  });

  it.each([
    "Planner · round 1 (retry)",
    "Planner - round 1",
    "Planner · round one",
    "Planner · round",
    " · round 1",
    "round 1",
    "Fix the build",
  ])("does not parse %j", (title) => {
    expect(parseRoundTitle(title)).toBeNull();
  });
});

const block = (lines: ReadonlyArray<string>) => lines.join("\n");

describe("parseVerdictBlock", () => {
  it("reads the verdict, round and the MUST and NICE items", () => {
    const text = block([
      "Looked at the diff and the ticket.",
      "",
      "VERDICT: refine",
      "ROUND: 2/3",
      "MUST:",
      "1. apps/web/a.ts:10 — wrong key → use the id",
      "2. b.ts — missing test → add one",
      "NICE:",
      "1. c.ts — naming → rename",
    ]);
    expect(parseVerdictBlock(text)).toEqual({
      verdict: "refine",
      round: 2,
      of: 3,
      must: ["apps/web/a.ts:10 — wrong key → use the id", "b.ts — missing test → add one"],
      nice: ["c.ts — naming → rename"],
    });
  });

  it("reads `none` as an empty list", () => {
    expect(
      parseVerdictBlock(block(["VERDICT: converged", "ROUND: 1/3", "MUST: none", "NICE: none"])),
    ).toEqual({ verdict: "converged", round: 1, of: 3, must: [], nice: [] });
  });

  it("joins an item that wraps onto the next line", () => {
    const parsed = parseVerdictBlock(
      block([
        "VERDICT: refine",
        "ROUND: 1/3",
        "MUST:",
        "1. a.ts — long",
        "   problem → fix",
        "NICE: none",
      ]),
    );
    expect(parsed?.must).toEqual(["a.ts — long problem → fix"]);
  });

  it("uses the last block when a reply holds two", () => {
    const text = block([
      "VERDICT: refine",
      "ROUND: 1/3",
      "MUST:",
      "1. old → old",
      "NICE: none",
      "",
      "Revised after the answers.",
      "",
      "VERDICT: converged",
      "ROUND: 2/3",
      "MUST: none",
      "NICE: none",
    ]);
    expect(parseVerdictBlock(text)).toMatchObject({ verdict: "converged", round: 2, must: [] });
  });

  it("reads `MUST:` followed by `none` on the next line", () => {
    expect(
      parseVerdictBlock(block(["VERDICT: converged", "ROUND: 1/3", "MUST:", "none", "NICE: none"])),
    ).toMatchObject({ verdict: "converged", must: [] });
  });

  it("reads `-` and `*` bullets as items", () => {
    expect(
      parseVerdictBlock(
        block(["VERDICT: refine", "ROUND: 1/3", "MUST:", "- a.ts — x → y", "NICE:", "* b.ts — z"]),
      ),
    ).toMatchObject({ must: ["a.ts — x → y"], nice: ["b.ts — z"] });
  });

  it("keeps the fence and trailing prose out of the last item", () => {
    const text = block([
      "Reviewed.",
      "",
      "```",
      "VERDICT: refine",
      "ROUND: 2/3",
      "MUST:",
      "1. a.ts:1 — wrong → fix",
      "NICE:",
      "1. b",
      "2. c.ts — long",
      "   wrapped",
      "```",
      "Let me know.",
    ]);
    expect(parseVerdictBlock(text)).toEqual({
      verdict: "refine",
      round: 2,
      of: 3,
      must: ["a.ts:1 — wrong → fix"],
      nice: ["b", "c.ts — long wrapped"],
    });
  });

  it("ends the last section at prose that directly follows the block", () => {
    const text = block([
      "VERDICT: refine",
      "ROUND: 1/3",
      "MUST:",
      "1. a",
      "NICE:",
      "1. b",
      "Thanks for the quick turnaround.",
    ]);
    expect(parseVerdictBlock(text)?.nice).toEqual(["b"]);
  });

  it("finds the real block when the format template is quoted after it", () => {
    const text = block([
      "VERDICT: refine",
      "ROUND: 1/3",
      "MUST:",
      "1. a",
      "NICE: none",
      "",
      "The format is:",
      "VERDICT: converged | refine",
      "ROUND: <n>/3",
      "MUST:",
      "1. <where> — <problem>",
    ]);
    expect(parseVerdictBlock(text)).toMatchObject({ verdict: "refine", must: ["a"], nice: [] });
  });

  it("returns null for a section with text but no items", () => {
    expect(
      parseVerdictBlock(
        block(["VERDICT: refine", "ROUND: 1/3", "MUST:", "see below", "NICE: none"]),
      ),
    ).toBeNull();
  });

  it.each([
    ["no block", "All good, ship it."],
    [
      "an unfilled template",
      block(["VERDICT: converged | refine", "ROUND: 1/3", "MUST: none", "NICE: none"]),
    ],
    ["a missing ROUND", block(["VERDICT: refine", "MUST: none", "NICE: none"])],
    ["a bad ROUND", block(["VERDICT: refine", "ROUND: two", "MUST: none", "NICE: none"])],
    ["a missing NICE", block(["VERDICT: refine", "ROUND: 1/3", "MUST: none"])],
    ["a missing MUST", block(["VERDICT: refine", "ROUND: 1/3", "NICE: none"])],
    [
      "a malformed last block after a good one",
      block([
        "VERDICT: converged",
        "ROUND: 1/3",
        "MUST: none",
        "NICE: none",
        "",
        "VERDICT: refine",
      ]),
    ],
  ])("returns null for %s", (_name, text) => {
    expect(parseVerdictBlock(text)).toBeNull();
  });

  it("returns null for a null result", () => {
    expect(parseVerdictBlock(null)).toBeNull();
  });
});
