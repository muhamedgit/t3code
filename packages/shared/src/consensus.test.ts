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

  // The titles the consensus-loop example in skills/t3-workflows/SKILL.md gives its agents, for
  // n = 1..3: `Proposer · round ${n}` and `Critic · round ${n}`.
  it.each([
    ["Proposer · round 1", "Proposer", 1],
    ["Critic · round 1", "Critic", 1],
    ["Proposer · round 2", "Proposer", 2],
    ["Critic · round 2", "Critic", 2],
    ["Proposer · round 3", "Proposer", 3],
    ["Critic · round 3", "Critic", 3],
  ])("reads the workflow example title %j", (title, role, round) => {
    expect(parseRoundTitle(title)).toEqual({ role, round });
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

  it("keeps counting NICE items after an unindented wrapped line", () => {
    const parsed = parseVerdictBlock(
      block([
        "VERDICT: refine",
        "ROUND: 1/3",
        "MUST: none",
        "NICE:",
        "1. first item",
        "wrapped tail",
        "2. second item",
        "3. third item",
      ]),
    );
    expect(parsed?.nice).toEqual(["first item wrapped tail", "second item", "third item"]);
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

  it("keeps counting items after an unindented wrapped line", () => {
    const parsed = parseVerdictBlock(
      block([
        "VERDICT: refine",
        "ROUND: 1/3",
        "MUST:",
        "1. foo,",
        "rerun i18n:check",
        "2. second",
        "3. third",
        "NICE: none",
      ]),
    );
    expect(parsed?.must).toEqual(["foo, rerun i18n:check", "second", "third"]);
  });

  it("folds sub-bullets into their item", () => {
    const parsed = parseVerdictBlock(
      block([
        "VERDICT: refine",
        "ROUND: 1/3",
        "MUST:",
        "1. big problem:",
        "   - sub a",
        "   - sub b",
        "unindented wrap",
        "2. next",
        "NICE: none",
      ]),
    );
    expect(parsed?.must).toEqual(["big problem: - sub a - sub b unindented wrap", "next"]);
  });

  it("still ends MUST at unindented prose after a blank line", () => {
    const parsed = parseVerdictBlock(
      block(["VERDICT: refine", "ROUND: 1/3", "MUST:", "1. a", "", "Some prose.", "NICE: none"]),
    );
    expect(parsed?.must).toEqual(["a"]);
  });

  it("does not read an indented NICE: or MUST: continuation as a header", () => {
    const parsed = parseVerdictBlock(
      block([
        "VERDICT: refine",
        "ROUND: 1/3",
        "MUST:",
        "1. a.ts — wrong, see",
        "   NICE: below",
        "NICE:",
        "1. b",
        "   MUST: not a header",
      ]),
    );
    expect(parsed).toMatchObject({
      must: ["a.ts — wrong, see NICE: below"],
      nice: ["b MUST: not a header"],
    });
  });

  it("reads the critic round-2 verdict as 1 MUST and 2 NICE", () => {
    const parsed = parseVerdictBlock(
      block([
        "VERDICT: refine",
        "ROUND: 2/3",
        "MUST:",
        "1. packages/shared/src/consensus.ts (final `else { current = null; }` branch and the ITEM_LINE check before it). Real MUST items get lost or miscounted in two ways. I ran the committed parser with node to confirm both.",
        '   - Unindented wrapped continuation. The input was `1. foo,` then an unindented `rerun i18n:check`, then `2. second` and `3. third`, then `NICE:`. The result is `must: ["foo,"]`. Items 2 and 3 are silently dropped, because the wrapped line ends the section and the later items are skipped while current === null. The same happens after `- sub a` followed by an unindented wrapped line.',
        '   - Indented `-` sub-bullets are counted as separate items. `1. big problem:` followed by `   - sub a` and `   - sub b` gives `must: ["big problem:", "sub a", "sub b", ...]`, so one MUST is shown as three.',
        "   - Fix: after an item, treat any non-blank line that is not a section header, fence or VERDICT: line, and not a top-level item, as a continuation, as long as no blank line came first. A blank line followed by non-item, unindented text still ends the section, which keeps the prose-after-block fix.",
        "   - Count an item only when its indent is no deeper than the first item's indent in that section. Deeper -/*/numbered lines are folded into the previous item.",
        "   - Add tests for an unindented wrapped item followed by more items, and for sub-bullets inside an item. The MUST count must equal the number of top-level items.",
        "NICE:",
        "1. consensus.ts — an indented continuation that starts with `NICE:` or `MUST:` makes the whole block null → require ^(MUST|NICE): at column 0.",
        "2. bold-wrapped or > -quoted blocks return null; acceptable, no change.",
      ]),
    );
    expect(parsed?.must).toHaveLength(1);
    expect(parsed?.nice).toHaveLength(2);
    expect(parsed).toMatchObject({ verdict: "refine", round: 2, of: 3 });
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
