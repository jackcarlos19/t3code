import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CheckIcon,
  CircleDotIcon,
  MessageCircleQuestionIcon,
  ShieldAlertIcon,
  WifiOffIcon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  approvalRequestKindLabel,
  needsYouItemTitle,
  needsYouNext,
  needsYouQueue,
  needsYouStep,
  resolvePickedClosedReason,
  threadRequestRecord,
  type NeedsYouClosedReason,
  type NeedsYouFilter,
  type NeedsYouItem,
  type NeedsYouItemKind,
  type NeedsYouThreadItem,
  type NeedsYouWorkflowQuestionItem,
} from "./needsYou.logic";
import type { NeedsYouDetailHandle } from "./needsYouDetailHandle";
import { useNeedsYouSource } from "./needsYouState";
import { ThreadApprovalDetail } from "./ThreadApprovalDetail";
import { ThreadCardDetail } from "./ThreadCardDetail";
import { ThreadUserInputDetail } from "./ThreadUserInputDetail";
import { WorkflowQuestionDetail } from "./WorkflowQuestionDetail";

const EVERY_KIND = "*";
const SKELETON_ROWS = Array.from({ length: 10 }, (_, index) => index);

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

const LETTER_WIDGETS =
  "[role=combobox],[role=listbox],[role=menu],[role=menubar],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=grid],[role=tree],[role=treegrid],[role=slider],[role=spinbutton],[role=textbox],[role=searchbox],[role=application]";

type FocusArea = "list" | "field" | "widget" | "control" | "page" | "outside";

const KEY_AREAS: ReadonlySet<FocusArea> = new Set<FocusArea>(["list", "control", "page"]);

const rowId = (key: string) => `needs-you-row-${encodeURIComponent(key)}`;

export function NeedsYouInbox() {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const wide = useMediaQuery("md");
  const {
    items: openItems,
    isLoading,
    workflowsEnabled,
    environmentCount,
    disconnectedEnvironments,
    connectedEnvironmentIds,
    threadShellByKey,
  } = useNeedsYouSource();

  const [filter, setFilter] = useState<NeedsYouFilter>({
    text: "",
    kind: null,
    sort: "oldest",
  });
  // Keys resolved in this session leave the queue immediately so no item can be double-answered.
  const [answeredKeys, setAnsweredKeys] = useState<ReadonlySet<string>>(() => new Set());
  // Keep the whole picked item so one answered elsewhere or archived stays visible with its reason.
  const [picked, setPicked] = useState<NeedsYouItem | null>(null);
  const [reading, setReading] = useState(false);
  const [focusArea, setFocusArea] = useState<FocusArea>("list");

  const root = useRef<HTMLDivElement | null>(null);
  const filterInput = useRef<HTMLInputElement | null>(null);
  const listbox = useRef<HTMLDivElement | null>(null);
  const list = useRef<LegendListRef | null>(null);
  const detailActionsRef = useRef<NeedsYouDetailHandle | null>(null);
  const filterApplied = useRef(false);
  const listLoaded = useRef(false);
  const scrolledTo = useRef<string | null>(null);
  const claimedListbox = useRef<HTMLDivElement | null>(null);

  const openByKey = new Map(openItems.map((item) => [item.key, item]));
  const queue = needsYouQueue(openItems, answeredKeys, filter);
  const queueByKey = new Map(queue.map((item) => [item.key, item]));

  const totalWaiting = openItems.filter((item) => !answeredKeys.has(item.key)).length;
  const hiddenWaiting = totalWaiting - queue.length;
  const hasWorkflowItems =
    workflowsEnabled || openItems.some((item) => item.kind === "workflow-question");
  const showEnvironment = environmentCount > 1;

  // If the picked item is still open, keep its latest snapshot; if it closed elsewhere (not by us),
  // keep it selected so the user sees why it disappeared instead of silently jumping.
  const pickedClosedElsewhere =
    picked !== null && !openByKey.has(picked.key) && !answeredKeys.has(picked.key);
  const selected: NeedsYouItem | null =
    picked === null
      ? (queue[0] ?? null)
      : pickedClosedElsewhere
        ? picked
        : (queueByKey.get(picked.key) ?? queue[0] ?? null);

  if (
    selected !== null &&
    (picked === null || (!pickedClosedElsewhere && picked.key !== selected.key))
  ) {
    setPicked(selected);
  } else if (selected === null && picked !== null && !pickedClosedElsewhere) {
    setPicked(null);
  }

  const current =
    selected !== null && !pickedClosedElsewhere ? (queueByKey.get(selected.key) ?? null) : null;
  const currentIndex = current === null ? -1 : queue.findIndex((item) => item.key === current.key);
  const focusList = () => listbox.current?.focus({ preventScroll: true });

  const takesLetters = (target: Element) => {
    if (isEditable(target)) return true;
    const widget = target.closest(LETTER_WIDGETS);
    return widget !== null && widget !== listbox.current;
  };

  const focusAreaOf = (target: EventTarget | null): FocusArea => {
    if (target === null || target === document.body) return "list";
    if (!(target instanceof Element)) return "outside";
    if (target === listbox.current) return "list";
    if (root.current?.contains(target)) {
      if (isEditable(target)) return "field";
      return takesLetters(target) ? "widget" : "control";
    }
    return root.current?.closest("main")?.contains(target) && !takesLetters(target)
      ? "page"
      : "outside";
  };

  const backToList = () => {
    if (!wide && reading) {
      setReading(false);
    }
    focusList();
  };

  const backToListOnceApplied = (open: boolean) => {
    if (open || !filterApplied.current) return;
    filterApplied.current = false;
    focusList();
  };

  const pickKey = (key: string | null) => {
    const item = key === null ? null : (queueByKey.get(key) ?? null);
    setPicked(item);
    if (item !== null) setReading(true);
  };

  const dismissClosed = () => {
    const next = queue[0] ?? null;
    setPicked(next);
    if (next === null) setReading(false);
    focusList();
  };

  const openSelectedItem = (item: NeedsYouItem) => {
    if (item.kind === "workflow-question") {
      void navigate({
        to: "/workflows",
        search: { env: item.environmentId, run: item.runId },
      });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(item.environmentId, item.threadId)),
    });
  };

  const handleResolved = (resolvedKey: string) => {
    const nextKey = needsYouNext(queue, resolvedKey);
    const nextItem = nextKey === null ? null : (queueByKey.get(nextKey) ?? null);
    setAnsweredKeys((existing) => {
      const next = new Set(existing);
      next.add(resolvedKey);
      return next;
    });
    setPicked(nextItem);
    if (nextItem === null && !wide) setReading(false);
    focusList();
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen()) return;
    if (
      event.target instanceof Element &&
      event.target.closest("[role=dialog],[role=alertdialog]") !== null
    ) {
      return;
    }
    const area = focusAreaOf(event.target);
    if (event.metaKey || event.ctrlKey || event.altKey) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && area === "field") {
        if (
          event.target !== filterInput.current &&
          detailActionsRef.current?.submitFromTextInput()
        ) {
          event.preventDefault();
        }
      }
      return;
    }

    const escape = event.key === "Escape";
    const stepList = (delta: 1 | -1) => {
      event.preventDefault();
      if (pickedClosedElsewhere) {
        pickKey(queue[0]?.key ?? null);
        return;
      }
      pickKey(needsYouStep(queue, current?.key ?? null, delta));
    };

    const tryArm = () => {
      if (!/^[1-9]$/.test(event.key)) return false;
      const handled = detailActionsRef.current?.armChoice(Number(event.key) - 1) ?? false;
      if (handled) event.preventDefault();
      return handled;
    };

    const tryNavigate = () => {
      if (event.key === "j") {
        stepList(1);
        return true;
      }
      if (event.key === "k") {
        stepList(-1);
        return true;
      }
      if (event.key === "o" && selected !== null && !pickedClosedElsewhere) {
        event.preventDefault();
        openSelectedItem(selected);
        return true;
      }
      return false;
    };

    switch (area) {
      case "outside":
        return;
      case "field":
      case "widget":
        if (escape) {
          event.preventDefault();
          backToList();
        }
        return;
      case "page":
        if (!tryArm()) tryNavigate();
        return;
      case "control":
        if (escape) {
          event.preventDefault();
          if (!(detailActionsRef.current?.cancelArmed() ?? false)) {
            backToList();
          }
        } else if (!tryArm()) {
          tryNavigate();
        }
        return;
      case "list":
        break;
    }

    switch (event.key) {
      case "j":
      case "ArrowDown":
        stepList(1);
        return;
      case "k":
      case "ArrowUp":
        stepList(-1);
        return;
      case "/":
        event.preventDefault();
        filterInput.current?.focus();
        return;
      case "o":
        if (selected !== null && !pickedClosedElsewhere) {
          event.preventDefault();
          openSelectedItem(selected);
        }
        return;
      case "r":
        if (detailActionsRef.current?.focusTextInput()) {
          event.preventDefault();
        }
        return;
      case "[":
        if (detailActionsRef.current?.stepQuestion?.(-1)) {
          event.preventDefault();
        }
        return;
      case "]":
        if (detailActionsRef.current?.stepQuestion?.(1)) {
          event.preventDefault();
        }
        return;
      case "Enter":
        if (detailActionsRef.current?.confirmArmed()) {
          event.preventDefault();
        }
        return;
      case "Escape":
        if (detailActionsRef.current?.cancelArmed()) {
          event.preventDefault();
        } else if (pickedClosedElsewhere) {
          event.preventDefault();
          dismissClosed();
        } else if (!wide && reading) {
          event.preventDefault();
          setReading(false);
        }
        return;
    }
    tryArm();
  });

  const onFocusMoved = useEffectEvent(() => {
    setFocusArea(focusAreaOf(document.activeElement));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document keyboard and focus events for inbox navigation and shortcut hints
  useEffect(() => {
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget === null) queueMicrotask(onFocusMoved);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusMoved);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusMoved);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  const listHidden = !wide && reading && selected !== null;

  const scrollToPick = () => {
    const key = current?.key ?? null;
    if (!listLoaded.current || key === scrolledTo.current || list.current === null || listHidden) {
      return;
    }
    scrolledTo.current = key;
    if (currentIndex >= 0) {
      void list.current.scrollIndexIntoView({ index: currentIndex, animated: false });
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the virtualized list scrolled to the active selection
  useEffect(scrollToPick);

  const handleListLoad = () => {
    listLoaded.current = true;
    scrollToPick();
  };

  const attachListbox = (element: HTMLDivElement | null) => {
    listbox.current = element;
    if (element === null || claimedListbox.current === element) return;
    claimedListbox.current = element;
    listLoaded.current = false;
    scrolledTo.current = null;
    const active = document.activeElement;
    // Clicking the sidebar entry or running the shortcut leaves focus outside <main>; claim it
    // on mount unless a dialog or text input currently holds focus.
    const inDialog =
      active instanceof Element && active.closest("[role=dialog],[role=alertdialog]") !== null;
    if (!inDialog && !isEditable(active)) {
      element.focus({ preventScroll: true });
    }
  };

  const kindFilterLabel = (kind: NeedsYouItemKind | null) => {
    switch (kind) {
      case null:
        return gt`All`;
      case "thread-approval":
        return gt`Approvals`;
      case "thread-user-input":
        return gt`Questions`;
      case "workflow-question":
        return gt`Workflows`;
    }
  };

  const previewHidden = !wide && !listHidden;
  const allDisconnected =
    environmentCount > 0 && disconnectedEnvironments.length === environmentCount;

  return (
    <div ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {disconnectedEnvironments.length > 0 ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b bg-warning/8 px-4 py-1.5 text-xs text-warning-foreground"
        >
          <WifiOffIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {disconnectedEnvironments.length === 1 ? (
              <T>
                Server disconnected (<Var>{disconnectedEnvironments[0]!.label}</Var>). Waiting items
                from this server cannot be answered until it reconnects.
              </T>
            ) : (
              <T>
                <Var>{disconnectedEnvironments.length}</Var> servers disconnected. Waiting items
                from offline servers cannot be answered until they reconnect.
              </T>
            )}
          </span>
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1">
        <section
          aria-label={gt`Items waiting on you`}
          hidden={listHidden}
          className="flex min-h-0 w-full flex-col border-r md:w-[42%] md:max-w-[540px] md:min-w-[320px]"
        >
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2 py-1.5 sm:flex-nowrap">
            <div className="relative min-w-24 flex-1">
              <Input
                ref={filterInput}
                size="sm"
                type="search"
                value={filter.text}
                placeholder={gt`Filter`}
                aria-label={gt`Filter waiting items`}
                onChange={(event) => setFilter({ ...filter, text: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "ArrowDown") {
                    event.preventDefault();
                    focusList();
                  }
                }}
              />
              {filter.text === "" ? (
                <Kbd className="absolute top-1/2 right-1.5 -translate-y-1/2">/</Kbd>
              ) : null}
            </div>
            <Select
              value={filter.kind ?? EVERY_KIND}
              onOpenChangeComplete={backToListOnceApplied}
              onValueChange={(value) => {
                filterApplied.current = true;
                setFilter({
                  ...filter,
                  kind: value === null || value === EVERY_KIND ? null : (value as NeedsYouItemKind),
                });
              }}
            >
              <SelectTrigger size="sm" className="w-auto" aria-label={gt`Item type`}>
                <SelectValue>{kindFilterLabel(filter.kind)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={EVERY_KIND}>
                  <T>All</T>
                </SelectItem>
                <SelectItem value="thread-approval">
                  <T>Approvals</T>
                </SelectItem>
                <SelectItem value="thread-user-input">
                  <T>Questions</T>
                </SelectItem>
                {hasWorkflowItems ? (
                  <SelectItem value="workflow-question">
                    <T>Workflows</T>
                  </SelectItem>
                ) : null}
              </SelectPopup>
            </Select>
            <Select
              value={filter.sort}
              onOpenChangeComplete={backToListOnceApplied}
              onValueChange={(value) => {
                filterApplied.current = true;
                setFilter({ ...filter, sort: value === "newest" ? "newest" : "oldest" });
              }}
            >
              <SelectTrigger size="sm" className="w-auto" aria-label={gt`Order`}>
                <SelectValue>
                  {filter.sort === "oldest" ? gt`Oldest first` : gt`Newest first`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="oldest">
                  <T>Oldest first</T>
                </SelectItem>
                <SelectItem value="newest">
                  <T>Newest first</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>

          {isLoading && openItems.length === 0 ? (
            <div
              role="status"
              aria-label={gt`Loading items waiting on you`}
              className="flex-1 py-1"
            >
              {SKELETON_ROWS.map((index) => (
                <div key={index} className="flex h-12 items-center gap-2.5 px-3">
                  <span className="size-4 shrink-0 rounded-full bg-muted" />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <span
                      className="h-2.5 rounded bg-muted"
                      style={{ width: `${45 + ((index * 19) % 40)}%` }}
                    />
                    <span
                      className="h-2 rounded bg-muted/70"
                      style={{ width: `${25 + ((index * 13) % 30)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : queue.length === 0 ? (
            <p className="flex-1 px-4 py-8 text-center text-xs text-muted-foreground">
              {totalWaiting === 0
                ? allDisconnected
                  ? gt`Server disconnected.`
                  : gt`Nothing waits on you.`
                : gt`Nothing matches the filter.`}
            </p>
          ) : (
            <div
              ref={attachListbox}
              data-workspace-focus-default
              role="listbox"
              tabIndex={0}
              aria-label={gt`Waiting items`}
              aria-activedescendant={current === null ? undefined : rowId(current.key)}
              className="group/list flex min-h-0 flex-1 flex-col outline-none"
            >
              <NeedsYouList
                listRef={list}
                items={queue}
                pinnedIndex={currentIndex}
                onLoad={handleListLoad}
                renderRow={(item, index, nowMs) => (
                  <NeedsYouRow
                    item={item}
                    index={index}
                    count={queue.length}
                    nowMs={nowMs}
                    selected={current?.key === item.key}
                    showEnvironment={showEnvironment}
                    kindLabel={
                      item.kind === "thread-approval"
                        ? approvalRequestKindLabel(item.requestKind, resolve)
                        : item.kind === "thread-user-input"
                          ? item.card === "feedback_request"
                            ? gt`Feedback`
                            : item.card === "handoff_request"
                              ? gt`Move thread`
                              : item.userOnly
                                ? gt`Password or link`
                                : gt`Question`
                          : item.kindLabel
                    }
                    onPick={() => pickKey(item.key)}
                  />
                )}
              />
            </div>
          )}

          <footer className="flex shrink-0 items-center gap-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate tabular-nums">
              {gt`${{ count: queue.length }} waiting`}
              {answeredKeys.size === 0
                ? null
                : ` · ${gt`${{ count: answeredKeys.size }} answered`}`}
            </span>
          </footer>
        </section>

        <section
          aria-label={gt`Selected waiting item`}
          className={cn("min-h-0 min-w-0 flex-1 flex-col", previewHidden ? "hidden" : "flex")}
        >
          {isLoading && openItems.length === 0 && selected === null ? (
            <div className="flex-1" />
          ) : selected !== null && pickedClosedElsewhere ? (
            <ClosedItem
              key={selected.key}
              item={selected}
              environmentConnected={connectedEnvironmentIds.has(selected.environmentId)}
              threadShellByKey={threadShellByKey}
              hasNext={queue.length > 0}
              narrow={!wide}
              onBack={() => setReading(false)}
              onContinue={dismissClosed}
            />
          ) : selected === null ? (
            <InboxEmptyState
              answered={answeredKeys.size}
              hiddenWaiting={hiddenWaiting}
              allDisconnected={allDisconnected}
              onShowAll={() => setFilter({ text: "", kind: null, sort: filter.sort })}
            />
          ) : selected.kind === "thread-approval" ? (
            <ThreadApprovalDetail
              key={selected.key}
              item={selected}
              showEnvironment={showEnvironment}
              narrow={!wide}
              keysHere={KEY_AREAS.has(focusArea)}
              onBack={() => setReading(false)}
              onOpenThread={() => openSelectedItem(selected)}
              onResolved={handleResolved}
              actionsRef={detailActionsRef}
              focusList={focusList}
            />
          ) : selected.kind === "thread-user-input" && selected.card !== null ? (
            <ThreadCardDetail
              key={selected.key}
              item={selected}
              showEnvironment={showEnvironment}
              narrow={!wide}
              onBack={() => setReading(false)}
              onOpenThread={() => openSelectedItem(selected)}
              onResolved={handleResolved}
            />
          ) : selected.kind === "thread-user-input" ? (
            <ThreadUserInputDetail
              key={selected.key}
              item={selected}
              showEnvironment={showEnvironment}
              narrow={!wide}
              keysHere={KEY_AREAS.has(focusArea)}
              onBack={() => setReading(false)}
              onOpenThread={() => openSelectedItem(selected)}
              onResolved={handleResolved}
              actionsRef={detailActionsRef}
              focusList={focusList}
            />
          ) : (
            <WorkflowQuestionDetail
              key={selected.key}
              item={selected}
              showEnvironment={showEnvironment}
              narrow={!wide}
              keysHere={KEY_AREAS.has(focusArea)}
              onBack={() => setReading(false)}
              onOpenRun={() => openSelectedItem(selected)}
              onResolved={handleResolved}
              actionsRef={detailActionsRef}
              focusList={focusList}
            />
          )}
        </section>
      </div>

      {wide ? (
        <ShortcutLegend
          area={focusArea}
          deciding={
            selected !== null &&
            !pickedClosedElsewhere &&
            !selected.disconnected &&
            !(selected.kind === "workflow-question" && selected.availability !== "live") &&
            !(
              selected.kind === "thread-user-input" &&
              (selected.userOnly || selected.card !== null)
            )
          }
          selectedKind={selected !== null && !pickedClosedElsewhere ? selected.kind : null}
        />
      ) : null}
    </div>
  );
}

function NeedsYouList({
  listRef,
  items,
  pinnedIndex,
  onLoad,
  renderRow,
}: {
  readonly listRef: React.RefObject<LegendListRef | null>;
  readonly items: ReadonlyArray<NeedsYouItem>;
  readonly pinnedIndex: number;
  readonly onLoad: () => void;
  readonly renderRow: (item: NeedsYouItem, index: number, nowMs: number) => ReactNode;
}) {
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  return (
    <LegendList<NeedsYouItem>
      ref={listRef}
      data={items}
      keyExtractor={(item) => item.key}
      renderItem={({ item, index }) => renderRow(item, index, nowMs)}
      extraData={{ renderRow, nowMs }}
      {...(pinnedIndex >= 0 ? { alwaysRender: { indices: [pinnedIndex] } } : {})}
      onLoad={onLoad}
      tabIndex={-1}
      onFocus={(event) => {
        if (event.target !== event.currentTarget) return;
        event.currentTarget.closest<HTMLElement>("[role=listbox]")?.focus({ preventScroll: true });
      }}
      estimatedItemSize={52}
      recycleItems
      style={{ paddingTop: 4, paddingBottom: 4 }}
      className="min-h-0 flex-1 overflow-x-hidden overscroll-y-contain"
    />
  );
}

function ItemGlyph({ item }: { readonly item: NeedsYouItem }) {
  if (item.kind === "thread-approval") {
    return <ShieldAlertIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />;
  }
  if (item.kind === "thread-user-input") {
    return (
      <MessageCircleQuestionIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
    );
  }
  const Icon =
    item.item === "pr"
      ? PullRequestGlyph.pullRequest
      : item.item === "issue"
        ? CircleDotIcon
        : WorkflowIcon;
  return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

function NeedsYouRow({
  item,
  index,
  count,
  nowMs,
  selected,
  showEnvironment,
  kindLabel,
  onPick,
}: {
  readonly item: NeedsYouItem;
  readonly index: number;
  readonly count: number;
  readonly nowMs: number;
  readonly selected: boolean;
  readonly showEnvironment: boolean;
  readonly kindLabel: string;
  readonly onPick: () => void;
}) {
  const gt = useGT();
  const title = needsYouItemTitle(item);
  const contextLabel =
    item.kind === "workflow-question" ? (item.run?.workflow ?? null) : item.projectName;

  return (
    <div
      id={rowId(item.key)}
      role="option"
      aria-selected={selected}
      aria-posinset={index + 1}
      aria-setsize={count}
      data-needs-you-row={item.key}
      className={cn(
        "group flex cursor-pointer items-center gap-2.5 border-l-2 py-2 pr-3 pl-2.5 text-sm",
        selected
          ? "border-l-primary bg-accent group-focus-visible/list:ring-1 group-focus-visible/list:ring-ring group-focus-visible/list:ring-inset"
          : "border-l-transparent hover:bg-accent/50",
        item.disconnected && "opacity-75",
      )}
      onClick={onPick}
    >
      <ItemGlyph item={item} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
          <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {formatRelativeTimeLabel(item.waitingSince, nowMs)}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-xs">
          <span className="truncate text-warning-foreground">{kindLabel}</span>
          {contextLabel ? (
            <>
              <span aria-hidden className="text-muted-foreground">
                ·
              </span>
              <span className="min-w-0 truncate text-muted-foreground">{contextLabel}</span>
            </>
          ) : null}
          {showEnvironment ? (
            <Badge size="sm" variant="secondary">
              {item.environmentLabel}
            </Badge>
          ) : null}
          {item.disconnected ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
              <WifiOffIcon aria-hidden className="size-3" />
              {gt`Offline`}
            </span>
          ) : item.kind === "workflow-question" && item.availability !== "live" ? (
            <span className="shrink-0 text-muted-foreground">
              {item.availability === "off" ? gt`Workflows off` : gt`Checking`}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

interface ClosedItemProps {
  readonly environmentConnected: boolean;
  readonly threadShellByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly hasNext: boolean;
  readonly narrow: boolean;
  readonly onBack: () => void;
  readonly onContinue: () => void;
}

function ClosedItem({ item, ...props }: ClosedItemProps & { readonly item: NeedsYouItem }) {
  return item.kind === "workflow-question" ? (
    <ClosedWorkflowItem item={item} {...props} />
  ) : (
    <ClosedThreadItem item={item} {...props} />
  );
}

function ClosedThreadItem({
  item,
  environmentConnected,
  threadShellByKey,
  ...props
}: ClosedItemProps & { readonly item: NeedsYouThreadItem }) {
  const thread = useAtomValue(
    environmentThreadDetails.quietThreadAtom(scopeThreadRef(item.environmentId, item.threadId)),
  );
  const reason = resolvePickedClosedReason(item, threadShellByKey, {
    environmentConnected,
    record: threadRequestRecord(thread?.projection ?? null, item.requestId),
  });
  return <ClosedItemNotice item={item} reason={reason} {...props} />;
}

function ClosedWorkflowItem({
  item,
  environmentConnected,
  threadShellByKey,
  ...props
}: ClosedItemProps & { readonly item: NeedsYouWorkflowQuestionItem }) {
  const detail = useEnvironmentQuery(
    environmentConnected
      ? serverEnvironment.workflowRun({
          environmentId: item.environmentId,
          input: { runId: item.ask.question.runId },
        })
      : null,
  );
  const step = detail.data?.steps.find(
    (candidate) => candidate.kind === "ask" && candidate.name === item.ask.question.name,
  );
  const ended = detail.data !== null && detail.data.run?.endedAt != null;
  const reason = resolvePickedClosedReason(item, threadShellByKey, {
    environmentConnected,
    record:
      step?.status === "completed"
        ? "answered"
        : step?.status === "failed" || ended
          ? "closed"
          : "unknown",
  });
  return <ClosedItemNotice item={item} reason={reason} {...props} />;
}

function ClosedItemNotice({
  item,
  reason,
  hasNext,
  narrow,
  onBack,
  onContinue,
}: {
  readonly item: NeedsYouItem;
  readonly reason: NeedsYouClosedReason;
  readonly hasNext: boolean;
  readonly narrow: boolean;
  readonly onBack: () => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const title = needsYouItemTitle(item);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {narrow ? (
        <header className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
          <Button size="icon-sm" variant="ghost" aria-label={gt`Back to the list`} onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
          <span className="truncate text-sm font-medium">{title}</span>
        </header>
      ) : null}
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
        {reason === "archived" ? (
          <ArchiveIcon aria-hidden className="size-6 text-muted-foreground" />
        ) : reason === "disconnected" ? (
          <WifiOffIcon aria-hidden className="size-6 text-muted-foreground" />
        ) : reason === "answered-elsewhere" ? (
          <CheckIcon aria-hidden className="size-6 text-success" />
        ) : (
          <CircleDotIcon aria-hidden className="size-6 text-muted-foreground" />
        )}
        <p className="text-sm font-medium">
          {reason === "archived" ? (
            <T>This thread was archived.</T>
          ) : reason === "disconnected" ? (
            <T>Server disconnected.</T>
          ) : reason === "answered-elsewhere" ? (
            <T>Already answered elsewhere.</T>
          ) : reason === "closed" ? (
            <T>No longer waiting.</T>
          ) : reason === "replaced" ? (
            <T>This thread asks for something else now.</T>
          ) : (
            <T>Checking what happened…</T>
          )}
        </p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {reason === "archived" ? (
            <T>
              <Var>{title}</Var> is no longer active, so nothing here needs your response.
            </T>
          ) : reason === "disconnected" ? (
            <T>
              <Var>{title}</Var> was waiting on this server. Reconnect to see whether it still
              waits.
            </T>
          ) : reason === "answered-elsewhere" ? (
            <T>
              <Var>{title}</Var> was already resolved, so nothing here can answer it again.
            </T>
          ) : reason === "closed" ? (
            <T>
              <Var>{title}</Var> stopped waiting without an answer, so there is nothing to send.
            </T>
          ) : reason === "replaced" ? (
            <T>
              The request you picked in <Var>{title}</Var> is not the one the thread shows now.
              Nothing was sent.
            </T>
          ) : (
            <T>
              <Var>{title}</Var> left the list. Nothing was sent.
            </T>
          )}
        </p>
        <Button size="sm" variant="outline" onClick={onContinue}>
          {hasNext ? <T>Next item</T> : <T>Done</T>}
          <Kbd>Esc</Kbd>
        </Button>
      </div>
    </div>
  );
}

function InboxEmptyState({
  answered,
  hiddenWaiting,
  allDisconnected,
  onShowAll,
}: {
  readonly answered: number;
  readonly hiddenWaiting: number;
  readonly allDisconnected: boolean;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      {allDisconnected && answered === 0 && hiddenWaiting === 0 ? (
        <>
          <WifiOffIcon aria-hidden className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium">
            <T>Server disconnected.</T>
          </p>
          <p className="text-xs text-muted-foreground">
            <T>Reconnect to check for items waiting on you.</T>
          </p>
        </>
      ) : (
        <>
          <CheckIcon aria-hidden className="size-6 text-success" />
          <p className="text-sm font-medium">
            {answered === 0 ? gt`Nothing waits on you.` : gt`Queue clear.`}
          </p>
          <p className="text-xs text-muted-foreground">
            {answered === 0 ? null : gt`${{ count: answered }} answered in this session. `}
            {hiddenWaiting > 0
              ? gt`${plural(
                  { count: hiddenWaiting },
                  {
                    one: part`${{ count: hiddenWaiting }} more waits outside this filter.`,
                    other: part`${{ count: hiddenWaiting }} more wait outside this filter.`,
                  },
                )}`
              : null}
          </p>
          {hiddenWaiting > 0 ? (
            <Button size="sm" variant="outline" onClick={onShowAll}>
              <T>Show all</T>
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

function Hint({
  keys,
  children,
}: {
  readonly keys: ReadonlyArray<string>;
  readonly children: ReactNode;
}) {
  return (
    <span className="flex items-center gap-1">
      {keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
      {children}
    </span>
  );
}

function ShortcutLegend({
  area,
  deciding,
  selectedKind,
}: {
  readonly area: FocusArea;
  readonly deciding: boolean;
  readonly selectedKind: NeedsYouItemKind | null;
}) {
  const gt = useGT();
  return (
    <footer
      aria-label={gt`Keyboard shortcuts`}
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-1.5 text-xs text-muted-foreground"
    >
      {area === "field" || area === "widget" ? (
        <Hint keys={["Esc"]}>
          <T>back to the list</T>
        </Hint>
      ) : area === "outside" ? null : (
        <>
          <Hint keys={["J", "K"]}>
            <T>move</T>
          </Hint>
          {deciding ? (
            <>
              <Hint keys={["1–9"]}>
                <T>pick a choice</T>
              </Hint>
              <Hint keys={["Enter"]}>
                <T>confirm</T>
              </Hint>
              <Hint keys={["R"]}>
                <T>reply or reason</T>
              </Hint>
              <Hint keys={["Esc"]}>
                <T>cancel</T>
              </Hint>
            </>
          ) : null}
          {selectedKind !== null ? (
            <Hint keys={["O"]}>
              {selectedKind === "workflow-question" ? <T>open run</T> : <T>open thread</T>}
            </Hint>
          ) : null}
          <Hint keys={["/"]}>
            <T>filter</T>
          </Hint>
        </>
      )}
    </footer>
  );
}
