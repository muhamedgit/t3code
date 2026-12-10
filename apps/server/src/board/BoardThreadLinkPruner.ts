import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as BoardHub from "./BoardHub.ts";
import * as BoardStore from "./BoardStore.ts";

/**
 * Removes a deleted thread from the tickets that link it. Events missed while the server is down
 * leave stale links; the Remove button on a deleted-thread link is the fallback.
 */
export const makeBoardThreadLinkPruner = Effect.gen(function* () {
  const store = yield* BoardStore.BoardStore;
  const hub = yield* BoardHub.BoardHub;

  const prune = Effect.fn("BoardThreadLinkPruner.prune")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    if (event.type !== "thread.deleted") return;
    const board = yield* store.getBoardByProject(event.payload.projectId);
    if (Option.isNone(board)) return;
    const ticketIds = yield* store.listTicketIdsLinkingThread(board.value.id, event.threadId);
    yield* Effect.forEach(
      ticketIds,
      (ticketId) =>
        hub.linkTicket({ ticketId, removeThreads: [event.threadId] }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("could not unlink a deleted thread from a ticket", {
              ticketId,
              threadId: event.threadId,
              error: error.message,
            }),
          ),
        ),
      { discard: true },
    );
  });

  // A failure here must never stop the event stream.
  const handle = (event: OrchestrationV2DomainEvent) =>
    prune(event).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("could not prune deleted thread links", {
            threadId: event.threadId,
            cause: Cause.pretty(cause),
          }),
      ),
    );

  return { handle };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const pruner = yield* makeBoardThreadLinkPruner;
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, pruner.handle));
  }),
);
