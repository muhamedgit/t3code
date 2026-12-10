const { workflow, agent, ask, stop, title } = T3;

const MAX_ROUNDS = 3;

const Proposal = Schema.Struct({ proposal: Schema.String });
// `report` is the critic's verdict block, verbatim.
const Verdict = Schema.Struct({ report: Schema.String });

const reachedConsensus = (report: string) =>
  /^VERDICT:\s*converged\s*$/m.test(report) && /^MUST:\s*none\s*$/m.test(report);

const VERDICT_FORMAT = [
  "End your reply with exactly this block, and put the whole block in `report`:",
  "VERDICT: converged | refine",
  "ROUND: <n>/3",
  "MUST:",
  "1. <where> — <problem> → <concrete change>",
  "NICE:",
  "1. <where> — <improvement> → <concrete change>",
  "Write `MUST: none` or `NICE: none` when a list is empty. `converged` needs `MUST: none`.",
].join("\n");

workflow(
  "consensus-loop",
  {
    version: 1,
    payload: Schema.Struct({ project: Schema.String, task: Schema.String }),
    asks: { "no-consensus": "No consensus after 3 rounds" },
  },
  Effect.fn(function* (input) {
    yield* title(`Consensus: ${input.task.slice(0, 80)}`);

    let proposal = "";
    let report = "";
    for (let n = 1; n <= MAX_ROUNDS; n++) {
      const revising =
        n === 1
          ? ""
          : `\n\nYour previous proposal:\n${proposal}\n\nThe critic's verdict:\n${report}\n\n` +
            "Start with one line per MUST item: `1. applied — <what changed>` or `1. rejected — <reason>`. Then give the revised proposal.";
      const proposed = yield* agent(`proposer-round-${n}`, {
        project: input.project,
        title: `Proposer · round ${n}`,
        brief: `Propose a solution to this task, and return it in full as \`proposal\`.\n\n${input.task}${revising}`,
        returns: Proposal,
      });
      proposal = proposed.value.proposal;

      const critic = yield* agent(`critic-round-${n}`, {
        project: input.project,
        title: `Critic · round ${n}`,
        brief:
          `Review this proposal for the task below. Do not change any file.\n\nTask:\n${input.task}\n\nProposal:\n${proposal}\n\n` +
          (n === 1
            ? "This is round 1: do a full pass."
            : `This is round ${n}: check only the proposer's answers and anything the revision newly broke.`) +
          `\n\n${VERDICT_FORMAT}\nUse ROUND: ${n}/${MAX_ROUNDS}.`,
        returns: Verdict,
      });
      report = critic.value.report;
      if (reachedConsensus(report)) return proposal;
    }

    const answer = yield* ask("escalate", {
      kind: "no-consensus",
      title: `No consensus after ${MAX_ROUNDS} rounds: ${input.task.slice(0, 80)}`,
      choices: ["accept-proposal", "abandon"],
      data: { proposal, report },
      timeout: "2 days",
    });
    if (Option.isNone(answer) || answer.value.choice === "abandon") {
      return yield* stop("no consensus, not accepted");
    }
    return proposal;
  }),
);
