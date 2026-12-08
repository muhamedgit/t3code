import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import { parseRoundTitle, parseVerdictBlock, type VerdictBlock } from "@t3tools/shared/consensus";

export interface RoundChild {
  readonly subagent: OrchestrationV2Subagent;
  readonly role: string;
  readonly round: number;
  /** Null while the child runs, or when its result holds no readable verdict block. */
  readonly verdict: VerdictBlock | null;
}

export interface RoundsView {
  readonly rounds: ReadonlyArray<{
    readonly round: number;
    readonly children: ReadonlyArray<RoundChild>;
  }>;
  /** Delegates whose titles are not `<Role> · round N`. */
  readonly other: ReadonlyArray<OrchestrationV2Subagent>;
  /** The latest critic stopped at `refine` on its last round, so the owner must decide. */
  readonly needsDecision: boolean;
}

type Parsed = Pick<RoundChild, "role" | "round" | "verdict"> | null;

// A subagent record is replaced, never mutated, so its parse stays valid for the record's life.
const parsedByRecord = new WeakMap<OrchestrationV2Subagent, Parsed>();

function parseRecord(subagent: OrchestrationV2Subagent): Parsed {
  const cached = parsedByRecord.get(subagent);
  if (cached !== undefined) return cached;
  const title = subagent.title === null ? null : parseRoundTitle(subagent.title);
  const parsed = title === null ? null : { ...title, verdict: parseVerdictBlock(subagent.result) };
  parsedByRecord.set(subagent, parsed);
  return parsed;
}

/** Only children with a thread of their own have a transcript to open. */
export function hasRoundChildren(subagents: ReadonlyArray<OrchestrationV2Subagent>): boolean {
  return subagents.some(
    (subagent) => subagent.childThreadId !== null && parseRecord(subagent) !== null,
  );
}

export function deriveRoundsView(subagents: ReadonlyArray<OrchestrationV2Subagent>): RoundsView {
  const byRound = new Map<number, RoundChild[]>();
  const other: OrchestrationV2Subagent[] = [];
  for (const subagent of subagents) {
    if (subagent.childThreadId === null) continue;
    const parsed = parseRecord(subagent);
    if (parsed === null) {
      other.push(subagent);
      continue;
    }
    const children = byRound.get(parsed.round) ?? [];
    children.push({ subagent, ...parsed });
    byRound.set(parsed.round, children);
  }
  const rounds = [...byRound.entries()]
    .toSorted(([left], [right]) => left - right)
    .map(([round, children]) => ({ round, children }));

  let latestCritic: RoundChild | null = null;
  for (const { children } of rounds) {
    for (const child of children) {
      if (child.role.toLowerCase() === "critic" && child.verdict !== null) latestCritic = child;
    }
  }
  const verdict = latestCritic?.verdict ?? null;
  const needsDecision =
    verdict !== null && verdict.verdict === "refine" && verdict.round === verdict.of;
  return { rounds, other, needsDecision };
}

/** The text a note to the next round starts from: the MUST items the owner is answering. */
export function nextRoundNote(child: RoundChild): string | null {
  const { verdict } = child;
  if (verdict === null || verdict.verdict !== "refine") return null;
  const items = verdict.must.map((item, index) => `${index + 1}. ${item}`);
  return [
    `Note to round ${child.round + 1}, after ${child.role} round ${child.round}:`,
    ...(items.length > 0 ? ["", "MUST items from that round:", ...items] : []),
    "",
    "My note: ",
  ].join("\n");
}
