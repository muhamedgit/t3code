import type { WorkflowStep } from "@t3tools/contracts";
import { parseRoundTitle, parseVerdictBlock, type VerdictBlock } from "@t3tools/shared/consensus";

type Result = WorkflowStep["result"];

// A step's result is stored whole up to a cap; a longer one is stored as a string of its first
// part plus an ellipsis. A string result, or a report that ends in one, may be missing its verdict.
const CUT_MARK = "…";

// The same result object is handed back on every render, so each is read once.
const verdictByResult = new WeakMap<object, VerdictBlock | null>();

/** The verdict a step's report ends with. Null when it has none, or when its text may be cut. */
export function readStepVerdict(result: Result): VerdictBlock | null {
  if (result === null || typeof result !== "object" || Array.isArray(result)) return null;
  const cached = verdictByResult.get(result);
  if (cached !== undefined) return cached;
  const report = (result as { readonly report?: unknown }).report;
  const verdict =
    typeof report === "string" && !report.endsWith(CUT_MARK) ? parseVerdictBlock(report) : null;
  verdictByResult.set(result, verdict);
  return verdict;
}

export interface WorkflowRoundStep<Beat> {
  readonly beat: Beat;
  readonly role: string;
  readonly round: number;
  readonly verdict: VerdictBlock | null;
}

export interface WorkflowRound<Beat> {
  readonly round: number;
  readonly steps: ReadonlyArray<WorkflowRoundStep<Beat>>;
}

/**
 * Agent steps whose thread title (or, with no title, step name) reads `<Role> · round N`, grouped
 * by round. Empty when no step does, which leaves a run's feed as it was.
 */
export function deriveWorkflowRounds<
  Beat extends { readonly name: string; readonly kind: string; readonly result: Result },
>(
  beats: ReadonlyArray<Beat>,
  titleOf: (beat: Beat) => string | null,
): ReadonlyArray<WorkflowRound<Beat>> {
  const byRound = new Map<number, Array<WorkflowRoundStep<Beat>>>();
  for (const beat of beats) {
    if (beat.kind !== "agent") continue;
    const parsed = parseRoundTitle(titleOf(beat) ?? beat.name);
    if (parsed === null) continue;
    const steps = byRound.get(parsed.round) ?? [];
    steps.push({ beat, ...parsed, verdict: readStepVerdict(beat.result) });
    byRound.set(parsed.round, steps);
  }
  return [...byRound.entries()]
    .toSorted(([left], [right]) => left - right)
    .map(([round, steps]) => ({ round, steps }));
}
