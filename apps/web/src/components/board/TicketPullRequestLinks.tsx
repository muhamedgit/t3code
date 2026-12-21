import type { BoardState, EnvironmentId, Ticket } from "@t3tools/contracts";
import { threadPullRequestKeyUrl } from "@t3tools/client-runtime/change-request-links";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";

import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useProject } from "~/state/entities";
import { Badge } from "../ui/badge";

/** The pull requests a ticket links to; each opens the way a thread's pull request chip does. */
export function TicketPullRequestLinks({
  environmentId,
  state,
  ticket,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: Pick<BoardState, "board">;
  readonly ticket: Pick<Ticket, "links">;
}) {
  const openPrLink = useOpenPrLink();
  const project = useProject(scopeProjectRef(environmentId, state.board.projectId));
  const repositoryIdentity = project?.repositoryIdentity;

  return ticket.links.pullRequests.map((pr) => {
    const label = `${pr.repository}#${pr.number}`;
    const url = threadPullRequestKeyUrl(pr, repositoryIdentity);
    return url === null ? (
      <Badge key={`${pr.host}/${label}`} variant="outline">
        {label}
      </Badge>
    ) : (
      <Badge
        key={`${pr.host}/${label}`}
        variant="outline"
        render={
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => openPrLink(event, url)}
          />
        }
      >
        {label}
      </Badge>
    );
  });
}
