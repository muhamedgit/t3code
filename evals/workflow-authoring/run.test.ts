// A test of an eval script, which works on plain file paths.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const fixture = (name: string) => NodePath.join(import.meta.dirname, "fixtures", `${name}.ts`);
const entry = (id: string) => cases.find((candidate) => candidate.id === id)!;

it.each(cases.map((candidate) => candidate.id))("a correct answer to %s passes", async (id) => {
  expect(await grade(fixture(id), entry(id))).toEqual([]);
});

it("a body that reads the clock outside a step fails the replay case", async () => {
  expect(
    await grade(fixture("replay-reads-outside-a-step"), entry("replay-keeps-what-it-read")),
  ).toEqual([
    "restart while waiting: The time it returned was read again after the restart, not kept from the start.",
  ]);
});

it("a body that keeps the time in a module variable fails the replay case", async () => {
  expect(
    await grade(fixture("replay-keeps-in-a-module"), entry("replay-keeps-what-it-read")),
  ).toEqual([
    "restart while waiting: The time it returned was read again after the restart, not kept from the start.",
  ]);
});

it("an answer to another task fails with the reason", async () => {
  expect(
    await grade(fixture("webhook-filter-and-dedupe"), entry("replay-keeps-what-it-read")),
  ).toEqual(["restart while waiting: No workflow named stamp is defined."]);
});

it("the consensus loop in the skill is the reference answer to critic-loop", () => {
  const skill = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../../skills/t3-workflows/SKILL.md"),
    "utf8",
  );
  const example = NodeFS.readFileSync(fixture("critic-loop"), "utf8");
  expect(skill).toContain(`\`\`\`ts\n${example}\`\`\``);
});

it("a loop whose thread titles miss the round convention fails the critic-loop case", async () => {
  const problems = await grade(fixture("critic-loop-wrong-titles"), entry("critic-loop"));
  expect(problems).toContain(
    'never converges: The proposer thread is titled "Proposer round 1", not "Proposer · round <n>".',
  );
  expect(problems).toContain(
    'converges in round 2: The critic thread is titled "Critic: 1", not "Critic · round <n>".',
  );
  expect(problems.filter((problem) => problem.includes("did not complete"))).toEqual([]);
});

it("a loop that reuses a journal key fails the critic-loop case", async () => {
  const problems = await grade(fixture("critic-loop-reused-names"), entry("critic-loop"));
  expect(problems.join("\n")).toContain("Names are unique in a run.");
});
