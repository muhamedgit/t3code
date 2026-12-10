import type { VerdictBlock } from "@t3tools/shared/consensus";
import { ChevronDownIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

/** Verdict items can repeat, so the key counts earlier copies of the same text. */
function withUniqueKeys(items: ReadonlyArray<string>) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = seen.get(item) ?? 0;
    seen.set(item, count + 1);
    return { key: `${count}:${item}`, item };
  });
}

function VerdictLists(props: { readonly verdict: VerdictBlock }) {
  const gt = useGT();
  const { verdict } = props;
  const lists = [
    { label: gt("MUST"), items: verdict.must },
    { label: gt("NICE"), items: verdict.nice },
  ];
  return (
    <Collapsible>
      <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronDownIcon aria-hidden className="size-3.5 in-data-panel-open:rotate-0 -rotate-90" />
        <T>Details</T>
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <div className="mt-2 flex flex-col gap-2">
          {lists.map(({ label, items }) => (
            <section key={label} aria-label={label}>
              <h4 className="text-2xs font-semibold tracking-wide text-muted-foreground">
                {label}
              </h4>
              {items.length === 0 ? (
                <p className="text-xs text-muted-foreground">{gt("None")}</p>
              ) : (
                <ol className="m-0 list-decimal ps-5 text-xs text-foreground/85">
                  {withUniqueKeys(items).map(({ key, item }) => (
                    <li key={key} className="py-0.5">
                      {item}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** One role's turn in a round: its status, the critic's verdict when there is one, and actions. */
export function RoundCardView(props: {
  readonly role: string;
  readonly status: string;
  /** Null while the step runs, or when its result holds no readable verdict block. */
  readonly verdict: VerdictBlock | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { verdict } = props;
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border/60 p-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground/90">
          {props.role}
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">{props.status}</span>
      </div>
      {verdict === null ? null : (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={verdict.verdict === "converged" ? "success" : "warning"}>
              {verdict.verdict === "converged" ? gt("Converged") : gt("Refine")}
            </Badge>
            <Badge variant="outline">{gt("{count} MUST", { count: verdict.must.length })}</Badge>
          </div>
          <VerdictLists verdict={verdict} />
        </>
      )}
      <div className="flex flex-wrap items-center gap-1.5">{props.children}</div>
    </li>
  );
}
