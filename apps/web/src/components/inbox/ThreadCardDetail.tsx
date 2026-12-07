import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, PanelsTopLeftIcon } from "lucide-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { environmentThreadDetails } from "../../state/threads";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { FeedbackRequestCard } from "../chat/FeedbackRequestCard";
import { HandoffRequestCard } from "../chat/HandoffRequestCard";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import type { NeedsYouThreadUserInputItem } from "./needsYou.logic";

/** A feedback or move card, answered with the same controls the thread shows. */
export function ThreadCardDetail({
  item,
  showEnvironment,
  narrow,
  onBack,
  onOpenThread,
  onResolved,
}: {
  readonly item: NeedsYouThreadUserInputItem;
  readonly showEnvironment: boolean;
  readonly narrow: boolean;
  readonly onBack: () => void;
  readonly onOpenThread: () => void;
  readonly onResolved: (key: string) => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const entries = useAtomValue(
    environmentThreadDetails.visibleTurnItemsAtom(
      scopeThreadRef(item.environmentId, item.threadId),
    ),
  );
  const entry = entries.find((candidate) => String(candidate.item.id) === item.requestId);
  const onAnswered = () => onResolved(item.key);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start gap-2 border-b px-4 py-2.5">
        {narrow ? (
          <Button size="icon-sm" variant="ghost" aria-label={gt`Back to the list`} onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm leading-5 font-semibold break-words">{item.threadTitle}</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {item.projectName === null ? null : <span>{item.projectName}</span>}
            {showEnvironment ? (
              <Badge size="sm" variant="secondary">
                {item.environmentLabel}
              </Badge>
            ) : null}
            <span>{formatRelativeTimeLabel(item.waitingSince, nowMs)}</span>
          </p>
        </div>
        <Button size="compact" variant="ghost" onClick={onOpenThread}>
          <PanelsTopLeftIcon aria-hidden />
          <T>Open thread</T>
          <Kbd>O</Kbd>
        </Button>
      </header>
      <ScrollArea className="min-h-0 flex-1" focusRing={false}>
        <div className="max-w-[72ch] px-4 py-3">
          {item.disconnected ? (
            <p className="text-xs text-muted-foreground">
              <T>Reconnect to answer this request.</T>
            </p>
          ) : entry?.item.type === "feedback_request" ? (
            <FeedbackRequestCard
              environmentId={item.environmentId}
              item={entry.item}
              visibility={entry.visibility}
              onAnswered={onAnswered}
            />
          ) : entry?.item.type === "handoff_request" ? (
            <HandoffRequestCard
              environmentId={item.environmentId}
              item={entry.item}
              visibility={entry.visibility}
              onAnswered={onAnswered}
            />
          ) : (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              <T>Loading the request…</T>
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
