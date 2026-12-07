import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { InboxIcon } from "lucide-react";
import { memo } from "react";

import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useNeedsYouCount } from "../inbox/needsYouState";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

export const SidebarNeedsYouItem = memo(function SidebarNeedsYouItem() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const count = useNeedsYouCount();
  const isActive = useLocation({ select: (location) => location.pathname === "/inbox" });
  const shortcutLabel = shortcutLabelForCommand(keybindings, "inbox.open");
  const tooltipLabel = shortcutLabel
    ? gt`Needs you (${{ shortcut: shortcutLabel }})`
    : gt`Needs you`;

  return (
    <SidebarMenu className="mt-1">
      <SidebarMenuItem>
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton
              isActive={isActive}
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void navigate({ to: "/inbox" });
              }}
            />
          }
          label={tooltipLabel}
          side="right"
        >
          <InboxIcon aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            <T>Needs you</T>
          </span>
          {count > 0 ? (
            <Badge data-needs-you-count={count} size="sm" variant="warning">
              <span className="tabular-nums">{count}</span>
            </Badge>
          ) : null}
        </SharedTooltipTrigger>
      </SidebarMenuItem>
    </SidebarMenu>
  );
});
