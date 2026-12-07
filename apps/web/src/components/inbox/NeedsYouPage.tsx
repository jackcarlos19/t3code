import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { WorkflowIcon } from "lucide-react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { NeedsYouInbox } from "./NeedsYouInbox";

export function NeedsYouPage() {
  const gt = useGT();
  const workflowsEnabled = useWorkflowEnvironmentIds().length > 0;

  return (
    <SidebarInset
      {...workspaceAreaProps("inbox", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Needs you breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Needs you</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {workflowsEnabled ? (
            <Button size="compact" variant="ghost" render={<Link to="/workflows" />}>
              <WorkflowIcon aria-hidden />
              <T>All workflows</T>
            </Button>
          ) : null}
        </WorkspacePageHeader>
        <NeedsYouInbox />
      </div>
    </SidebarInset>
  );
}
