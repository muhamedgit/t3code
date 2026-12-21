import type { Ticket, TicketId } from "@t3tools/contracts";

/** What a blocker is judged by. A blocker the lookup cannot find (archived and not loaded, or deleted) counts as resolved. */
export type BlockerLookup = (
  id: TicketId,
) => Pick<Ticket, "key" | "status" | "archivedAt"> | undefined;

const unresolvedBlockerKeys = (ticket: Ticket, blocker: BlockerLookup) =>
  (ticket.links.blockedBy ?? []).flatMap((id) => {
    const found = blocker(id);
    return found === undefined || found.status === "done" || found.archivedAt !== null
      ? []
      : [found.key];
  });

/**
 * The few lines an agent needs to pick its next ticket, each only when there is something to say.
 * Undefined when there are none, so a plain ticket carries no `summary` at all.
 */
const ticketSummary = (ticket: Ticket, blocker: BlockerLookup): string | undefined => {
  const blockers = unresolvedBlockerKeys(ticket, blocker);
  const lines = [
    ...(blockers.length > 0 ? [`Blocked by: ${blockers.join(", ")}`] : []),
    ...(ticket.commentCount === undefined
      ? []
      : [`${ticket.commentCount} ${ticket.commentCount === 1 ? "comment" : "comments"}`]),
    ...(ticket.consensus === undefined
      ? []
      : [
          `round ${ticket.consensus.round}/${ticket.consensus.of} · ${ticket.consensus.verdict} · ${ticket.consensus.mustCount} MUST`,
        ]),
  ];
  return lines.length === 0 ? undefined : lines.join("\n");
};

export const presentTicket = (ticket: Ticket, blocker: BlockerLookup) => {
  const summary = ticketSummary(ticket, blocker);
  return summary === undefined ? ticket : { ...ticket, summary };
};

/** A board's tickets, each judged against the others in the same list. */
export const presentTickets = (tickets: ReadonlyArray<Ticket>) => {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  return tickets.map((ticket) => presentTicket(ticket, (id) => byId.get(id)));
};
