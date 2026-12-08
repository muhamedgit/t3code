import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, Ticket } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MessageSquareIcon } from "lucide-react";

import { boardEnvironment } from "~/state/board";
import { useThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/**
 * The threads a ticket links to. The server says which are archived or deleted, because the client
 * cannot tell them apart: archived shells are not all loaded here. Until that answer arrives, or
 * if it fails, every link renders as an ordinary one and nothing offers to remove it.
 */
export function TicketThreadLinks({
  environmentId,
  ticket,
}: {
  readonly environmentId: EnvironmentId;
  readonly ticket: Pick<Ticket, "id" | "links">;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const shells = useThreadShells();
  const canRemove = useAtomValue(boardEnvironment.linkTicket.permissionAtom(environmentId));
  const linkTicket = useAtomCommand(boardEnvironment.linkTicket);
  const hasThreads = ticket.links.threads.length > 0;
  const query = useEnvironmentQuery(
    hasThreads
      ? boardEnvironment.ticketThreadStates({ environmentId, input: { ticketId: ticket.id } })
      : null,
    resolve,
  );
  const answers =
    query.isSuccess && query.data !== null
      ? new Map(query.data.threads.map((answer) => [answer.threadId, answer]))
      : null;

  const open = (threadId: Ticket["links"]["threads"][number]) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });

  return ticket.links.threads.map((threadId) => {
    const answer = answers?.get(threadId);
    if (answer?.state === "deleted") {
      return (
        <span
          key={threadId}
          className="inline-flex items-center gap-1.5 rounded-md border border-dashed px-2 py-0.5 text-xs"
        >
          <MessageSquareIcon aria-hidden className="size-3 text-muted-foreground" />
          <span className="max-w-48 truncate text-muted-foreground line-through">{threadId}</span>
          <span className="text-muted-foreground">
            <T>Thread deleted</T>
          </span>
          {canRemove ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={gt("Remove link to deleted thread {threadId}", { threadId })}
              onClick={() =>
                void linkTicket({
                  environmentId,
                  input: { ticketId: ticket.id, removeThreads: [threadId] },
                })
              }
            >
              <T>Remove</T>
            </Button>
          ) : null}
        </span>
      );
    }
    const shell = shells.find(
      (candidate) => candidate.id === threadId && candidate.environmentId === environmentId,
    );
    const archived = answer?.state === "archived";
    return (
      <Button
        key={threadId}
        size="xs"
        variant="outline"
        disabled={shell === undefined && !archived}
        onClick={() => open(threadId)}
      >
        <MessageSquareIcon aria-hidden className="size-3" />
        {archived ? (
          <Badge variant="outline">
            <T>Archived</T>
          </Badge>
        ) : null}
        <span className="max-w-48 truncate">
          {shell?.title ?? (archived ? answer.title : null) ?? threadId}
        </span>
      </Button>
    );
  });
}
