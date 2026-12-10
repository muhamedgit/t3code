// A loop that gets the thread titles wrong, to show the case catches it.
const { workflow, agent, ask, stop } = T3;

const Proposal = Schema.Struct({ proposal: Schema.String });
const Verdict = Schema.Struct({ report: Schema.String });

export default [
  workflow(
    "consensus-loop",
    { version: 1, payload: Schema.Struct({ project: Schema.String, task: Schema.String }) },
    Effect.fn(function* (input) {
      let proposal = "";
      for (let n = 1; n <= 3; n++) {
        const proposed = yield* agent(`proposer-round-${n}`, {
          project: input.project,
          title: `Proposer round ${n}`,
          brief: `Propose: ${input.task}`,
          returns: Proposal,
        });
        proposal = proposed.value.proposal;
        const critic = yield* agent(`critic-round-${n}`, {
          project: input.project,
          title: `Critic: ${n}`,
          brief: `Review: ${proposal}. End with VERDICT, ROUND, MUST and NICE.`,
          returns: Verdict,
        });
        if (/^VERDICT:\s*converged\s*$/m.test(critic.value.report)) return proposal;
      }
      const answer = yield* ask("escalate", {
        title: "No consensus",
        choices: ["accept", "abandon"],
        timeout: "2 days",
      });
      if (Option.isNone(answer) || answer.value.choice === "abandon")
        return yield* stop("no consensus");
      return proposal;
    }),
  ),
];
