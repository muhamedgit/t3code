const ROUND_TITLE = /^(.+?) · round (\d+)$/i;

/** `<Role> · round N`, the title a delegated consensus-loop child carries. */
export function parseRoundTitle(title: string): { role: string; round: number } | null {
  const match = ROUND_TITLE.exec(title.trim());
  if (match === null) return null;
  const round = Number(match[2]);
  if (!Number.isSafeInteger(round)) return null;
  return { role: match[1]!.trim(), round };
}

export interface VerdictBlock {
  readonly verdict: "converged" | "refine";
  readonly round: number;
  readonly of: number;
  readonly must: ReadonlyArray<string>;
  readonly nice: ReadonlyArray<string>;
}

const VERDICT_LINE = /^\s*VERDICT:(.*)$/i;
const ROUND_LINE = /^\s*ROUND:\s*(\d+)\s*\/\s*(\d+)\s*$/i;
const SECTION_LINE = /^(MUST|NICE):(.*)$/i;
const ITEM_LINE = /^\s*(?:\d+[.)]|[-*])\s+(.*\S)\s*$/;
const FENCE_LINE = /^\s*```/;
const INDENTED_LINE = /^\s/;
const indentOf = (line: string) => line.length - line.trimStart().length;

const isVerdict = (line: string) => {
  const value = VERDICT_LINE.exec(line)?.[1]?.trim().toLowerCase();
  return value === "converged" || value === "refine";
};

/**
 * Reads the last `VERDICT:` block in the format the consensus-loop skill defines. A block that
 * is missing a part, or has an unknown verdict, is null rather than a guess. Sub-bullets and wraps
 * fold into their item; a fence, `VERDICT:` line, or unindented prose after a blank line (or after
 * the last NICE item with no item below it) ends the section. Headers count only at column 0.
 */
export function parseVerdictBlock(text: string | null): VerdictBlock | null {
  if (text === null) return null;
  const lines = text.split(/\r?\n/);
  // Quoted templates such as `VERDICT: converged | refine` are skipped, not treated as the block.
  const start = lines.findLastIndex(isVerdict);
  if (start === -1) return null;

  const verdict = VERDICT_LINE.exec(lines[start]!)![1]!.trim().toLowerCase() as
    | "converged"
    | "refine";

  let round: number | null = null;
  let of: number | null = null;
  const sections: Record<"must" | "nice", string[] | null> = { must: null, nice: null };
  let current: string[] | null = null;
  let sectionHasItem = false;
  let itemIndent = 0;
  let blankSinceItem = false;
  // An unindented line right after a NICE item may be a wrap or prose after the block; it joins
  // the item only if another item follows.
  let pendingNiceTail: string | null = null;

  for (const line of lines.slice(start + 1)) {
    if (FENCE_LINE.test(line) || VERDICT_LINE.test(line)) break;
    const roundMatch = ROUND_LINE.exec(line);
    if (roundMatch !== null && round === null && current === null) {
      round = Number(roundMatch[1]);
      of = Number(roundMatch[2]);
      continue;
    }
    const section = SECTION_LINE.exec(line);
    if (section !== null) {
      const name = section[1]!.toLowerCase() as "must" | "nice";
      const inline = section[2]!.trim();
      if (sections[name] !== null) return null;
      if (inline !== "" && inline.toLowerCase() !== "none") return null;
      sections[name] = [];
      current = inline === "" ? sections[name] : null;
      sectionHasItem = false;
      blankSinceItem = false;
      pendingNiceTail = null;
      continue;
    }
    if (current === null) continue;
    if (line.trim() === "") {
      // The reply ends with the block, so a blank line after NICE items closes it.
      pendingNiceTail = null;
      if (sectionHasItem && current === sections.nice) current = null;
      else blankSinceItem = true;
      continue;
    }
    const item = ITEM_LINE.exec(line);
    if (item !== null && (!sectionHasItem || indentOf(line) <= itemIndent)) {
      if (!sectionHasItem) itemIndent = indentOf(line);
      if (pendingNiceTail !== null) {
        current[current.length - 1] += ` ${pendingNiceTail}`;
        pendingNiceTail = null;
      }
      current.push(item[1]!);
      sectionHasItem = true;
      blankSinceItem = false;
    } else if (sectionHasItem) {
      // Deeper sub-bullets, indented wraps and, inside MUST, unindented wraps continue the item.
      if (pendingNiceTail !== null) {
        pendingNiceTail += ` ${line.trim()}`;
      } else if (INDENTED_LINE.test(line) || (!blankSinceItem && current !== sections.nice)) {
        current[current.length - 1] += ` ${line.trim()}`;
      } else if (!blankSinceItem) {
        pendingNiceTail = line.trim();
      } else {
        current = null;
      }
    } else if (line.trim().toLowerCase() === "none") {
      current = null;
    } else {
      // Text under a header that is not an item: unreadable, not "0 items".
      return null;
    }
  }

  if (round === null || of === null || round < 1 || of < 1) return null;
  if (sections.must === null || sections.nice === null) return null;
  return { verdict, round, of, must: sections.must, nice: sections.nice };
}
