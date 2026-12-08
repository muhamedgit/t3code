import { useAtomValue } from "@effect/atom-react";
import { ticketBlockerCandidates, ticketOpenBlockers } from "@t3tools/client-runtime/state/board";
import type { BoardState, EnvironmentId, Ticket } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { OctagonAlertIcon } from "lucide-react";

import { boardEnvironment } from "~/state/board";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/** Shown on a card while any ticket that blocks it is still open. Clears when they are done. */
export function BlockedBadge({
  state,
  ticket,
}: {
  readonly state: BoardState;
  readonly ticket: Ticket;
}) {
  if (ticketOpenBlockers(state, ticket).length === 0) return null;
  return (
    <Badge size="sm" variant="error">
      <OctagonAlertIcon aria-hidden className="size-3" />
      <T context="badge on a ticket waiting for other tickets">Blocked</T>
    </Badge>
  );
}

/**
 * The tickets that block this one. Nothing moves automatically: this only records the edges, and
 * the card shows Blocked until every blocker is done or archived.
 */
export function TicketBlockers({
  environmentId,
  state,
  ticket,
  onOpenTicket,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: BoardState;
  readonly ticket: Ticket;
  readonly onOpenTicket: (ticketId: Ticket["id"]) => void;
}) {
  const gt = useGT();
  const canEdit = useAtomValue(boardEnvironment.linkTicket.permissionAtom(environmentId));
  const linkTicket = useAtomCommand(boardEnvironment.linkTicket);
  const blockerIds = ticket.links.blockedBy ?? [];
  const candidates = canEdit ? ticketBlockerCandidates(state, ticket) : [];
  if (blockerIds.length === 0 && candidates.length === 0) return null;

  const change = (patch: { addBlockedBy: Ticket["id"][] } | { removeBlockedBy: Ticket["id"][] }) =>
    void linkTicket({ environmentId, input: { ticketId: ticket.id, ...patch } });

  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-sm">
        <T>Blocked by</T>
      </span>
      {blockerIds.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {blockerIds.map((blockerId) => {
            // A blocker missing from the board was archived: it no longer holds this ticket up.
            const blocker = state.tickets.find((candidate) => candidate.id === blockerId);
            return (
              <li key={blockerId} className="flex items-center gap-2 text-sm">
                {blocker === undefined ? (
                  <>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {blockerId}
                    </span>
                    <Badge variant="outline">
                      <T>Archived</T>
                    </Badge>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left hover:underline"
                      onClick={() => onOpenTicket(blocker.id)}
                    >
                      <span className="font-mono text-muted-foreground text-xs">{blocker.key}</span>
                      <span className="ms-1.5">{blocker.title}</span>
                    </button>
                    {blocker.status === "done" ? (
                      <Badge variant="outline">
                        <T context="ticket status">Done</T>
                      </Badge>
                    ) : null}
                  </>
                )}
                {canEdit ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-label={gt("Remove blocker {ticket}", {
                      ticket: blocker?.key ?? blockerId,
                    })}
                    onClick={() => change({ removeBlockedBy: [blockerId] })}
                  >
                    <T>Remove</T>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {candidates.length > 0 ? (
        <Select<string>
          value={null}
          onValueChange={(value) => {
            const picked = candidates.find((candidate) => candidate.id === value);
            if (picked !== undefined) change({ addBlockedBy: [picked.id] });
          }}
        >
          <SelectTrigger aria-label={gt("Add a blocker")} size="sm">
            <SelectValue placeholder={gt("Add a blocker")} />
          </SelectTrigger>
          <SelectPopup>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.key} {candidate.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
    </div>
  );
}
