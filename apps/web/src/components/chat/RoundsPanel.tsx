import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { OrchestrationV2Subagent, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import {
  readComposerDraftPrompt,
  resolveComposerDraftKey,
  useComposerDraftStore,
  type DraftId,
} from "../../composerDraftStore";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { openSideThread } from "../../lib/sideChatPane";
import { useQuietThreadProjection } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { nextRoundNote, deriveRoundsView, type RoundChild } from "./roundsView.logic";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

const NO_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

/** Verdict items can repeat, so the key counts earlier copies of the same text. */
function withUniqueKeys(items: ReadonlyArray<string>) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = seen.get(item) ?? 0;
    seen.set(item, count + 1);
    return { key: `${count}:${item}`, item };
  });
}

function VerdictLists(props: { readonly child: RoundChild }) {
  const gt = useGT();
  const { verdict } = props.child;
  if (verdict === null) return null;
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

function RoundCard(props: {
  readonly child: RoundChild;
  readonly onOpenTranscript: (threadId: ThreadId, intent: SideThreadOpenIntent) => void;
  readonly onNote: (child: RoundChild) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const { child } = props;
  const { subagent, verdict } = child;
  const note = nextRoundNote(child);
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border/60 p-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground/90">
          {child.role}
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          {threadRelationshipStatusLabel(subagent.status, m)}
        </span>
      </div>
      {verdict === null ? null : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={verdict.verdict === "converged" ? "success" : "warning"}>
            {verdict.verdict === "converged" ? gt("Converged") : gt("Refine")}
          </Badge>
          <Badge variant="outline">{gt("{count} MUST", { count: verdict.must.length })}</Badge>
        </div>
      )}
      <VerdictLists child={child} />
      <div className="flex flex-wrap items-center gap-1.5">
        {subagent.childThreadId === null ? null : (
          <Button
            size="compact"
            variant="outline"
            {...trigger((intent) => props.onOpenTranscript(subagent.childThreadId!, intent))}
          >
            {gt("Open transcript")}
          </Button>
        )}
        {note === null ? null : (
          <Button size="compact" variant="ghost" onClick={() => props.onNote(child)}>
            {gt("Note to next round")}
          </Button>
        )}
      </div>
    </li>
  );
}

/** The delegated consensus-loop children of a thread, grouped by round with their critic verdicts. */
export function RoundsPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const { threadRef, composerDraftTarget } = props;
  const subagents = useQuietThreadProjection(threadRef)?.projection.subagents ?? NO_SUBAGENTS;
  const view = deriveRoundsView(subagents);
  const [insertedNote, setInsertedNote] = useState<string | null>(null);
  // "Clear note" is only for an untouched note: once the owner edits it, it is theirs to delete.
  const noteInDraft = useComposerDraftStore((store) => {
    if (insertedNote === null) return false;
    const key = resolveComposerDraftKey(store, composerDraftTarget);
    return key !== null && (store.draftsByThreadKey[key]?.prompt ?? "").includes(insertedNote);
  });

  const openTranscript = (threadId: ThreadId, intent: SideThreadOpenIntent) =>
    openSideThread({
      threadRef: scopeThreadRef(threadRef.environmentId, threadId),
      panelRef: threadRef,
      intent,
      navigate: (target) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) }),
    });

  // Fills the composer draft only; the owner reads it, edits it and sends it.
  const prefillNote = (child: RoundChild) => {
    const note = nextRoundNote(child);
    if (note === null) return;
    const existing = readComposerDraftPrompt(composerDraftTarget) ?? "";
    useComposerDraftStore
      .getState()
      .setPrompt(
        composerDraftTarget,
        existing.trim() === "" ? note : `${existing.trimEnd()}\n\n${note}`,
      );
    setInsertedNote(note);
  };

  const clearNote = () => {
    if (insertedNote === null) return;
    const existing = readComposerDraftPrompt(composerDraftTarget) ?? "";
    useComposerDraftStore
      .getState()
      .setPrompt(composerDraftTarget, existing.replace(insertedNote, "").trimEnd());
    setInsertedNote(null);
  };

  if (view.rounds.length === 0 && view.other.length === 0) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        <T>No consensus rounds in this thread.</T>
      </p>
    );
  }

  return (
    <div data-rounds-panel className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3">
      {view.needsDecision || noteInDraft ? (
        <div className="flex flex-wrap items-center gap-2">
          {view.needsDecision ? (
            <Badge role="status" variant="warning" size="lg">
              {gt("Needs your decision")}
            </Badge>
          ) : null}
          {noteInDraft ? (
            <Button size="compact" variant="ghost" onClick={clearNote}>
              {gt("Clear note")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {view.rounds.map(({ round, children }) => (
        <section key={round} aria-label={gt("Round {round}", { round })}>
          <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">
            <T>
              Round <Var>{round}</Var>
            </T>
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {children.map((child) => (
              <RoundCard
                key={child.subagent.id}
                child={child}
                onOpenTranscript={openTranscript}
                onNote={prefillNote}
              />
            ))}
          </ul>
        </section>
      ))}
      {view.other.length === 0 ? null : (
        <section aria-label={gt("Other delegates")}>
          <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">
            <T>Other delegates</T>
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {view.other.map((subagent) => (
              <li
                key={subagent.id}
                className="flex min-w-0 items-center gap-2 rounded-lg border border-border/60 p-2.5"
              >
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground/90">
                  {subagent.title ?? gt("Subagent")}
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {threadRelationshipStatusLabel(subagent.status, m)}
                </span>
                {subagent.childThreadId === null ? null : (
                  <Button
                    size="compact"
                    variant="outline"
                    {...trigger((intent) => openTranscript(subagent.childThreadId!, intent))}
                  >
                    {gt("Open transcript")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
