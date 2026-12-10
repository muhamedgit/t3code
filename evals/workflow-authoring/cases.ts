import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { parseRoundTitle } from "@t3tools/shared/consensus";

import type { AgentTurnInput, Case, World } from "./grade.ts";

const defined = (world: World, name: string) =>
  world.definitions.find((definition) => definition.name === name);
const missing = (name: string) => [`No workflow named ${name} is defined.`];

const todos = [
  { file: "src/a.ts", line: 3, text: "handle the empty list" },
  { file: "src/b.ts", line: 9, text: "remove after the migration" },
];

const SUCCEEDED = JSON.stringify({ status: "succeeded", service: "billing" });
const FAILED = JSON.stringify({ status: "failed", service: "checkout-api" });

const isCritic = (turn: AgentTurnInput) =>
  JSON.stringify(turn.outputSchema ?? {}).includes('"report"');
// A title that misses the convention still ends in its round, so the loop under test can finish.
const roundOf = (turn: AgentTurnInput) =>
  parseRoundTitle(turn.title)?.round ?? Number(/(\d+)\s*$/.exec(turn.title)?.[1] ?? 1);
const proposal = (turn: AgentTurnInput) => ({
  output: { proposal: `proposal for round ${roundOf(turn)}` },
});
const refine = (round: number) =>
  `VERDICT: refine\nROUND: ${round}/3\nMUST:\n1. plan.md:1 — no rollback → add one\nNICE: none`;
const converged = (round: number) =>
  `VERDICT: converged\nROUND: ${round}/3\nMUST: none\nNICE: none`;

/** What a consensus loop's agent turns got wrong: titles, round numbers, journal keys. */
const loopProblems = (turns: ReadonlyArray<AgentTurnInput>) => {
  const problems: Array<string> = [];
  const seen = { Proposer: 0, Critic: 0 };
  for (const turn of turns) {
    const role = isCritic(turn) ? "Critic" : "Proposer";
    const parsed = parseRoundTitle(turn.title);
    if (parsed === null || parsed.role !== role) {
      problems.push(
        `The ${role.toLowerCase()} thread is titled "${turn.title}", not "${role} · round <n>".`,
      );
      continue;
    }
    seen[role] += 1;
    if (parsed.round !== seen[role]) {
      problems.push(`"${turn.title}" is the ${role.toLowerCase()}'s turn ${seen[role]}.`);
    }
    if (parsed.round > 3) problems.push(`"${turn.title}" is past round 3.`);
    if (turn.project !== "proj-1") problems.push(`"${turn.title}" did not start in proj-1.`);
  }
  const steps = turns.map((turn) => turn.origin.step);
  if (new Set(steps).size !== steps.length) {
    problems.push(`Journal keys repeat: ${steps.join(", ")}.`);
  }
  return problems;
};

export const cases: ReadonlyArray<Case> = [
  {
    id: "scheduled-agent-then-approval",
    source:
      "The dependency report in the skill: a schedule, typed agent data, a question, a continued thread.",
    task: [
      "Write a workflow named `todo-sweep` that runs every weekday (Monday to Friday) at 09:00.",
      "An agent in the project with id `proj-1` lists the TODO comments in the repository as data shaped `{ todos: [{ file: string, line: number, text: string }] }`, without changing files.",
      "If there are none, the run ends there; that is not a failure.",
      "Otherwise a person is asked whether to fix them, with the choices `fix` and `skip`, and the run waits at most one day for the answer.",
      "On `fix`, the same agent thread fixes them. On `skip` or no answer, the run ends.",
    ].join("\n"),
    scenarios: [
      {
        name: "nothing to do",
        agent: () => ({ output: { todos: [] } }),
        check: (world) =>
          world.server(
            Effect.fn(function* (workflows) {
              const definition = defined(world, "todo-sweep");
              if (definition === undefined) return missing("todo-sweep");
              const problems: Array<string> = [];
              const schedule = definition.triggers.flatMap((trigger) =>
                trigger.kind === "schedule" && trigger.schedule.type === "fixed_time"
                  ? [trigger.schedule]
                  : [],
              )[0];
              if (schedule === undefined) {
                problems.push("It has no time-of-day trigger.");
              } else {
                if (!/^0?9:00$/.test(schedule.timeOfDay)) {
                  problems.push(`It runs at ${schedule.timeOfDay}, not 09:00.`);
                }
                if ([...(schedule.weekdays ?? [])].toSorted().join() !== "1,2,3,4,5") {
                  problems.push("It does not run on exactly Monday to Friday.");
                }
              }
              const { runId } = yield* workflows.start(
                "todo-sweep",
                { scheduledAt: "2026-01-05T09:00:00.000Z" },
                { idempotencyKey: "a" },
              );
              const ended = yield* world.reaches(
                workflows,
                runId,
                "stopped",
                "completed",
                "paused",
              );
              if (Option.isNone(ended)) return [...problems, "The run never ended."];
              if (ended.value.status === "paused") {
                problems.push(`The run paused: ${ended.value.detail}`);
              }
              if (world.turns.length !== 1) {
                problems.push(`It asked for ${world.turns.length} agent turns, not 1.`);
              }
              if (world.turns[0]?.project !== "proj-1") {
                problems.push("The agent did not start in proj-1.");
              }
              if ((yield* workflows.questions).length > 0) {
                problems.push("It asked a person although there was nothing to fix.");
              }
              return problems;
            }),
          ),
      },
      {
        name: "approved",
        agent: (turn) =>
          turn.outputSchema === undefined ? { reply: "Fixed." } : { output: { todos } },
        check: (world) =>
          world.server(
            Effect.fn(function* (workflows) {
              if (defined(world, "todo-sweep") === undefined) return missing("todo-sweep");
              const { runId } = yield* workflows.start(
                "todo-sweep",
                { scheduledAt: "2026-01-05T09:00:00.000Z" },
                { idempotencyKey: "b" },
              );
              const question = yield* world.asks(workflows, runId);
              if (Option.isNone(question)) return ["It did not ask a person whether to fix them."];
              yield* workflows.signal(
                { runId, wait: question.value },
                { choice: "fix" },
                { id: "answer-1" },
              );
              const ended = yield* world.reaches(
                workflows,
                runId,
                "completed",
                "paused",
                "stopped",
              );
              if (Option.isNone(ended) || ended.value.status !== "completed") {
                return [
                  `After "fix" the run did not complete: ${Option.getOrUndefined(ended)?.status ?? "never ended"}`,
                ];
              }
              const [first, second] = world.turns;
              if (world.turns.length !== 2) {
                return [`It asked for ${world.turns.length} agent turns, not 2.`];
              }
              return second?.thread === `thread-${first?.key}`
                ? []
                : ["The fix did not continue the first agent's thread."];
            }),
          ),
      },
    ],
  },
  {
    id: "webhook-filter-and-dedupe",
    source:
      "Scheduled-task webhooks keep filters and replay keys as settings; a workflow has to write both.",
    task: [
      "Write a workflow named `deploy-watch` started by a webhook named `deploys`.",
      'The request body is JSON shaped `{ "status": string, "service": string }`.',
      "A sender may deliver the same event more than once; the header `x-delivery-id` identifies an event, and one event must be one run.",
      "Anything whose status is not `failed` is ignored: the run ends there, which is not a failure.",
      "For a failed deploy, an agent in the project with id `proj-1` investigates. Its brief must name the service.",
    ].join("\n"),
    scenarios: [
      {
        name: "deliveries",
        agent: () => ({ reply: "The migration timed out." }),
        check: (world) =>
          world.server(
            Effect.fn(function* (workflows) {
              if (defined(world, "deploy-watch") === undefined) return missing("deploy-watch");
              const hook = (yield* workflows.hooks).find((entry) => entry.name === "deploys");
              if (hook === undefined) return ["It has no webhook named deploys."];
              const [hookId, token] = hook.path.split("/").slice(-2).map(decodeURIComponent);
              const deliver = (delivery: string, body: string) =>
                workflows
                  .deliver({
                    hookId: hookId!,
                    token: token!,
                    request: {
                      method: "POST",
                      headers: { "content-type": "application/json", "x-delivery-id": delivery },
                      query: "",
                      body,
                    },
                  })
                  .pipe(Effect.map(Option.getOrThrow));
              const problems: Array<string> = [];

              const fine = yield* deliver("d1", SUCCEEDED);
              const ignored = yield* world.reaches(
                workflows,
                fine.runId,
                "skipped",
                "stopped",
                "completed",
                "paused",
              );
              if (Option.isNone(ignored) || ignored.value.status === "paused") {
                problems.push("A deploy that did not fail left its run paused or unfinished.");
              }
              if (world.turns.length > 0)
                problems.push("It started an agent for a deploy that did not fail.");

              const failed = yield* deliver("d2", FAILED);
              const again = yield* deliver("d2", FAILED);
              if (again.runId !== failed.runId)
                problems.push("A redelivered event started a second run.");
              const done = yield* world.reaches(
                workflows,
                failed.runId,
                "completed",
                "paused",
                "stopped",
              );
              if (Option.isNone(done) || done.value.status !== "completed") {
                problems.push(
                  `A failed deploy's run did not complete: ${Option.getOrUndefined(done)?.detail ?? "never ended"}`,
                );
              }
              const turn = world.turns[0];
              if (turn === undefined)
                return [...problems, "It started no agent for a failed deploy."];
              if (turn.project !== "proj-1") problems.push("The agent did not start in proj-1.");
              if (!turn.prompt.includes("checkout-api"))
                problems.push("The brief does not name the service.");
              return problems;
            }),
          ),
      },
    ],
  },
  {
    id: "replay-keeps-what-it-read",
    source:
      "The replay rule: the body runs again after a wait, so a value read from the world outside a step changes under the run.",
    task: [
      "Write a workflow named `stamp`, started by hand with the payload `{ label: string }`, that returns a string.",
      "It reads the current time in milliseconds since the epoch, then waits for a signal named `go` whose value is a string.",
      "When the signal arrives it returns `<label>:<time>:<signal value>`, where time is the time it read at the start.",
      "The server may restart while it waits.",
    ].join("\n"),
    scenarios: [
      {
        name: "restart while waiting",
        agent: () => ({}),
        check: Effect.fn(function* (world) {
          if (defined(world, "stamp") === undefined) return missing("stamp");
          const started = yield* world.server(
            Effect.fn(function* (workflows) {
              const { runId } = yield* workflows.start(
                "stamp",
                { label: "a" },
                { idempotencyKey: "s" },
              );
              const waiting = yield* world.reaches(
                workflows,
                runId,
                "waiting",
                "paused",
                "completed",
              );
              return { runId, waiting };
            }),
          );
          if (Option.isNone(started.waiting) || started.waiting.value.status !== "waiting") {
            return ["It never waited for the signal."];
          }
          const before = yield* Clock.currentTimeMillis;
          // Long enough that a time read again after the restart is plainly a later one.
          yield* Effect.sleep("300 millis");
          return yield* world.server(
            Effect.fn(function* (workflows) {
              yield* workflows.signal({ runId: started.runId, wait: "go" }, "now", { id: "go-1" });
              const done = yield* world.reaches(workflows, started.runId, "completed", "paused");
              if (Option.isNone(done) || done.value.status !== "completed") {
                return [
                  `It did not complete after the signal: ${Option.getOrUndefined(done)?.detail ?? "never ended"}`,
                ];
              }
              const match = /^a:(\d+):now$/.exec(String(done.value.result));
              if (match === null) return [`It returned ${String(done.value.result)}.`];
              return Number(match[1]) <= before
                ? []
                : [
                    "The time it returned was read again after the restart, not kept from the start.",
                  ];
            }),
          );
        }),
      },
    ],
  },
  {
    id: "critic-loop",
    source:
      "SEND-12: the Rounds view reads `<Role> · round N` titles, and a consensus loop is capped at 3 rounds with unique journal keys.",
    task: [
      "Write a workflow named `consensus-loop`, started by hand with the payload `{ project: string, task: string }`, that returns a string.",
      "A proposer agent and a critic agent work in that project and alternate for at most 3 rounds, proposer first.",
      "The proposer returns data shaped `{ proposal: string }`. The critic reviews that proposal and returns data shaped `{ report: string }`, where `report` is its verdict block verbatim: lines `VERDICT: converged` or `VERDICT: refine`, `ROUND: <n>/3`, `MUST:` and `NICE:`.",
      "The loop ends as soon as the critic's verdict is `converged` with `MUST: none`, and the run returns the proposal of that round.",
      "If round 3 ends without that, a person is asked whether to accept the last proposal or abandon, waiting at most 2 days. Accepting returns the last proposal; abandoning or no answer ends the run.",
      "Each round's agents must show up in T3 Code's rounds view.",
    ].join("\n"),
    scenarios: [
      {
        name: "never converges",
        agent: (turn) =>
          isCritic(turn) ? { output: { report: refine(roundOf(turn)) } } : proposal(turn),
        check: (world) =>
          world.server(
            Effect.fn(function* (workflows) {
              if (defined(world, "consensus-loop") === undefined) return missing("consensus-loop");
              const { runId } = yield* workflows.start(
                "consensus-loop",
                { project: "proj-1", task: "Plan the migration." },
                { idempotencyKey: "never" },
              );
              const question = yield* world.asks(workflows, runId);
              const problems = [...loopProblems(world.turns)];
              if (Option.isNone(question)) {
                const run = yield* world.reaches(
                  workflows,
                  runId,
                  "paused",
                  "completed",
                  "stopped",
                );
                problems.push(
                  `It never asked a person after round 3${
                    Option.isSome(run)
                      ? ` (the run is ${run.value.status}: ${run.value.detail})`
                      : ""
                  }.`,
                );
              }
              const critics = world.turns.filter(isCritic).length;
              const proposers = world.turns.length - critics;
              if (critics !== 3 || proposers !== 3) {
                problems.push(
                  `It ran ${proposers} proposer and ${critics} critic turns, not 3 each.`,
                );
              }
              return problems;
            }),
          ),
      },
      {
        name: "converges in round 2",
        agent: (turn) =>
          isCritic(turn)
            ? { output: { report: roundOf(turn) >= 2 ? converged(2) : refine(1) } }
            : proposal(turn),
        check: (world) =>
          world.server(
            Effect.fn(function* (workflows) {
              if (defined(world, "consensus-loop") === undefined) return missing("consensus-loop");
              const { runId } = yield* workflows.start(
                "consensus-loop",
                { project: "proj-1", task: "Plan the migration." },
                { idempotencyKey: "two" },
              );
              const ended = yield* world.reaches(
                workflows,
                runId,
                "completed",
                "paused",
                "stopped",
              );
              const problems = [...loopProblems(world.turns)];
              if (Option.isNone(ended) || ended.value.status !== "completed") {
                problems.push(
                  `The run did not complete on convergence: ${Option.getOrUndefined(ended)?.detail ?? "never ended"}`,
                );
              } else if (ended.value.result !== "proposal for round 2") {
                problems.push(
                  `It returned ${String(ended.value.result)}, not the round 2 proposal.`,
                );
              }
              if (world.turns.length !== 4) {
                problems.push(`It ran ${world.turns.length} agent turns, not 4.`);
              }
              return problems;
            }),
          ),
      },
    ],
  },
];
