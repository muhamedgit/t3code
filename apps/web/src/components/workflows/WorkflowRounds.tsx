import { EnvironmentId } from "@t3tools/contracts";
import type { WorkflowBeat } from "@t3tools/client-runtime/workflows";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { RoundCardView } from "../chat/RoundCardView";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { Button } from "../ui/button";
import { deriveWorkflowRounds } from "./workflowRounds.logic";
import { useWorkflowThreadOpen } from "./useWorkflowThreadOpen";
import type { WorkflowThreadTarget } from "./WorkflowRunFeed";

function StepThreadButton({
  environmentId,
  thread,
  open,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly thread: WorkflowThreadTarget;
  readonly open: boolean;
  readonly onOpenThread: (thread: WorkflowThreadTarget) => void;
}) {
  const gt = useGT();
  const threadEnvironmentId =
    thread.environmentId === null ? environmentId : EnvironmentId.make(thread.environmentId);
  const threadOpen = useWorkflowThreadOpen(environmentId, threadEnvironmentId);
  if (threadOpen.open === "unavailable") {
    return (
      <span className="text-xs text-muted-foreground">
        <T>
          Thread on <Var>{threadEnvironmentId}</Var>
        </T>
      </span>
    );
  }
  return (
    <Button
      size="compact"
      variant={open ? "secondary" : "outline"}
      aria-pressed={open}
      onClick={() => onOpenThread(thread)}
    >
      {gt("Open step thread")}
      <ArrowUpRightIcon />
    </Button>
  );
}

/**
 * The agent steps of a consensus loop, grouped into the round cards the Rounds view shows. Draws
 * nothing for a run whose steps are not titled `<Role> · round N`.
 */
export function WorkflowRounds({
  environmentId,
  beats,
  isOpen,
  onOpenThread,
  intervene,
}: {
  readonly environmentId: EnvironmentId;
  readonly beats: ReadonlyArray<WorkflowBeat>;
  readonly isOpen: (thread: WorkflowThreadTarget) => boolean;
  readonly onOpenThread: (thread: WorkflowThreadTarget) => void;
  /** Answer, resume and cancel controls, shown with the latest round while the run waits. */
  readonly intervene: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const shells = useQuietThreadShells();
  const titles = new Map(
    shells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell.title]),
  );
  const rounds = deriveWorkflowRounds(beats, (beat) =>
    beat.thread === null
      ? null
      : (titles.get(`${beat.thread.environmentId ?? environmentId}:${beat.thread.threadId}`) ??
        null),
  );
  if (rounds.length === 0) return null;
  const latest = rounds.length - 1;
  return (
    <section
      aria-label={gt("Rounds", { $context: "right panel tab: consensus loop rounds" })}
      className="mt-4 flex flex-col gap-3"
    >
      {rounds.map(({ round, steps }, index) => (
        <section key={round} aria-label={gt("Round {round}", { round })}>
          <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">
            <T>
              Round <Var>{round}</Var>
            </T>
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {steps.map(({ beat, role, verdict }) => (
              <RoundCardView
                key={beat.name}
                role={role}
                status={threadRelationshipStatusLabel(beat.status, m)}
                verdict={verdict}
              >
                {beat.thread === null ? null : (
                  <StepThreadButton
                    environmentId={environmentId}
                    thread={beat.thread}
                    open={isOpen(beat.thread)}
                    onOpenThread={onOpenThread}
                  />
                )}
              </RoundCardView>
            ))}
          </ul>
          {index === latest ? intervene : null}
        </section>
      ))}
    </section>
  );
}
