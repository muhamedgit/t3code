import { useAtomValue } from "@effect/atom-react";
import { ticketNeedsDecision } from "@t3tools/client-runtime/state/board";
import type { EnvironmentId, Ticket } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { GavelIcon } from "lucide-react";

import { boardEnvironment } from "~/state/board";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

function useConsensusSummary(consensus: NonNullable<Ticket["consensus"]>) {
  const gt = useGT();
  return consensus.verdict === "converged"
    ? gt("Converged")
    : gt("Round {round}/{of} · refine · {mustCount} MUST", {
        round: consensus.round,
        of: consensus.of,
        mustCount: consensus.mustCount,
      });
}

function ConsensusSummaryBadge({
  consensus,
}: {
  readonly consensus: NonNullable<Ticket["consensus"]>;
}) {
  const summary = useConsensusSummary(consensus);
  return (
    <Badge size="sm" variant={consensus.verdict === "converged" ? "success" : "info"}>
      {summary}
    </Badge>
  );
}

function NeedsDecisionBadge() {
  const gt = useGT();
  return (
    <Badge size="sm" variant="warning">
      <GavelIcon aria-hidden className="size-3" />
      {gt("Needs your decision")}
    </Badge>
  );
}

/** The latest consensus on a card: its summary, plus a chip once the last round still said refine. */
export function TicketConsensusBadges({ ticket }: { readonly ticket: Ticket }) {
  const consensus = ticket.consensus;
  if (consensus === undefined) return null;
  return (
    <>
      <ConsensusSummaryBadge consensus={consensus} />
      {ticketNeedsDecision(ticket) ? <NeedsDecisionBadge /> : null}
    </>
  );
}

/**
 * The consensus state in the ticket dialog. Nothing moves the ticket: Clear only drops the state,
 * which the owner does once they have decided.
 */
export function TicketConsensus({
  environmentId,
  ticket,
}: {
  readonly environmentId: EnvironmentId;
  readonly ticket: Ticket;
}) {
  const canEdit = useAtomValue(boardEnvironment.updateTicket.permissionAtom(environmentId));
  const updateTicket = useAtomCommand(boardEnvironment.updateTicket);
  if (ticket.consensus === undefined) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-sm">
        <T context="heading of a ticket's consensus state">Consensus</T>
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        <TicketConsensusBadges ticket={ticket} />
        {canEdit ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="ms-auto"
            onClick={() =>
              void updateTicket({ environmentId, input: { ticketId: ticket.id, consensus: null } })
            }
          >
            <T context="button that removes a ticket's consensus state">Clear</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
