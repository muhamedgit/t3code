import { useAtomValue } from "@effect/atom-react";
import {
  isOwnTicketComment,
  type TicketCommentsView,
  ticketCommentsFromPage,
  ticketCommentsWithNewestPage,
  ticketCommentsWithOlderPage,
  ticketCommentsWithout,
} from "@t3tools/client-runtime/state/board";
import type { EnvironmentId, Ticket, TicketComment } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useClientSettings } from "~/hooks/useSettings";
import { boardEnvironment } from "~/state/board";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatFullTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

type Load = "loading" | "ready" | "failed";

/**
 * A ticket's comments, oldest first. They are read when the dialog opens and again after its own
 * add or delete; nothing subscribes, so another person's comment shows on the next open.
 */
export function TicketComments({
  environmentId,
  ticket,
}: {
  readonly environmentId: EnvironmentId;
  readonly ticket: Pick<Ticket, "id">;
}) {
  const gt = useGT();
  const id = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const canAdd = useAtomValue(boardEnvironment.addComment.permissionAtom(environmentId));
  const canDelete = useAtomValue(boardEnvironment.deleteComment.permissionAtom(environmentId));
  const listComments = useAtomCommand(boardEnvironment.listComments);
  const addComment = useAtomCommand(boardEnvironment.addComment);
  const deleteComment = useAtomCommand(boardEnvironment.deleteComment);
  const [view, setView] = useState<TicketCommentsView | null>(null);
  const [load, setLoad] = useState<Load>("loading");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [posting, setPosting] = useState(false);

  // An effect event reads the latest command without making it a dependency of the effect below.
  const loadNewest = useEffectEvent(async (ticketId: Ticket["id"], signal?: AbortSignal) => {
    const result = await listComments({ environmentId, input: { ticketId } }, { signal }).catch(
      () => null,
    );
    if (signal?.aborted) return;
    if (result?._tag === "Success") {
      setView(ticketCommentsFromPage(result.value));
      setLoad("ready");
    } else {
      setLoad("failed");
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the comments from the server when the dialog opens
  useEffect(() => {
    const abort = new AbortController();
    // oxlint-disable-next-line react/set-state-in-effect -- the state is set when the server's answer arrives, not during the effect
    void loadNewest(ticket.id, abort.signal);
    return () => abort.abort();
  }, [ticket.id]);

  const refreshNewest = async () => {
    const result = await listComments({ environmentId, input: { ticketId: ticket.id } });
    if (result._tag === "Success") {
      setView((held) =>
        held === null
          ? ticketCommentsFromPage(result.value)
          : ticketCommentsWithNewestPage(held, result.value),
      );
    }
  };

  const loadOlder = async () => {
    if (view === null || view.nextCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    const result = await listComments({
      environmentId,
      input: { ticketId: ticket.id, cursor: view.nextCursor },
    });
    setLoadingOlder(false);
    if (result._tag === "Success") {
      setView((held) =>
        held === null
          ? ticketCommentsFromPage(result.value)
          : ticketCommentsWithOlderPage(held, result.value),
      );
    }
  };

  const post = async () => {
    const body = draft.trim();
    if (body.length === 0 || posting) return;
    setPosting(true);
    const result = await addComment({ environmentId, input: { ticketId: ticket.id, body } });
    if (result._tag === "Success") {
      setDraft("");
      await refreshNewest();
    }
    setPosting(false);
  };

  const remove = async (comment: TicketComment) => {
    const confirmed = await requestConfirmDialog(
      gt("Delete this comment?\nIt will no longer show on the ticket."),
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    const result = await deleteComment({ environmentId, input: { commentId: comment.id } });
    if (result._tag === "Success") {
      setView((held) => (held === null ? held : ticketCommentsWithout(held, comment.id)));
      await refreshNewest();
    }
  };

  return (
    <section className="flex flex-col gap-2" aria-labelledby={`${id}-heading`}>
      <span id={`${id}-heading`} className="font-medium text-sm">
        <T context="heading above a ticket's comments">Comments</T>
      </span>
      {view?.nextCursor != null ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="self-start"
          disabled={loadingOlder}
          onClick={() => void loadOlder()}
        >
          <T context="loads earlier comments">Load older</T>
        </Button>
      ) : null}
      {load === "loading" ? (
        <p className="text-muted-foreground text-xs">
          <T>Loading comments…</T>
        </p>
      ) : null}
      {load === "failed" ? (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground">
            <T>Comments could not be loaded.</T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              setLoad("loading");
              void loadNewest(ticket.id);
            }}
          >
            <T>Retry</T>
          </Button>
        </div>
      ) : null}
      {load === "ready" && view?.comments.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>No comments yet.</T>
        </p>
      ) : null}
      {view?.comments.map((comment) => (
        <article key={comment.id} className="flex flex-col gap-1 rounded-lg border p-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium">{comment.authorLabel}</span>
            {comment.authorKind === "agent" ? (
              <Badge size="sm" variant="secondary">
                <T context="badge on a comment written by an AI agent">Agent</T>
              </Badge>
            ) : null}
            <time className="text-muted-foreground" dateTime={comment.createdAt}>
              {formatFullTimestamp(comment.createdAt, timestampFormat)}
            </time>
            {canDelete && isOwnTicketComment(comment) ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="ml-auto"
                aria-label={gt("Delete comment by {author}", { author: comment.authorLabel })}
                onClick={() => void remove(comment)}
              >
                <Trash2Icon aria-hidden />
              </Button>
            ) : null}
          </div>
          <p className="whitespace-pre-wrap break-words text-sm">{comment.body}</p>
        </article>
      ))}
      {canAdd ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            aria-label={gt("Add a comment")}
            value={draft}
            rows={3}
            placeholder={gt("Add a comment")}
            disabled={posting}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void post();
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            className="self-end"
            disabled={draft.trim().length === 0 || posting}
            onClick={() => void post()}
          >
            <T context="button that posts a comment">Comment</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
