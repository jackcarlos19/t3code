import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useProjects } from "~/state/entities";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const NO_HUB = "none";

export function ProjectWallSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { scope, targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const isHub =
    isProjectScope &&
    targets.some(
      (target) =>
        target.projectId !== null && target.projectId === target.settings.agentWallHubProjectId,
    );
  // Project ids belong to one environment, so each environment picks its own hub.
  const environmentTargets = [
    ...new Map(targets.map((target) => [target.environmentId, target])).values(),
  ];

  return (
    <SettingsSection id="project-walls" title={gt`Project walls`}>
      <SettingsRow
        serverScoped
        settingKeys={["agentWall"]}
        {...searchableSetting("agent-wall")}
        description={
          isHub
            ? gt`This is the hub project. Its agents read and message every walled project.`
            : isProjectScope
              ? gt`Agents in this project see and act only inside it. They can still message the hub project's threads.`
              : gt`Agents see and act only inside their own project, and can message the hub project's threads. Projects can override it.`
        }
        resetAction={
          !isHub && settings.agentWall !== DEFAULT_SERVER_SETTINGS.agentWall ? (
            <SettingResetButton
              ariaLabel={gt`Reset walled projects to default`}
              onClick={() => updateSettings({ agentWall: DEFAULT_SERVER_SETTINGS.agentWall })}
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["agentWall"]}
            aria-label={gt`Walled projects`}
            disabled={isHub}
            // The hub is never walled, whatever its environment's default says.
            checked={!isHub && settings.agentWall}
            onCheckedChange={(checked) => updateSettings({ agentWall: Boolean(checked) })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["agentWallHubProjectId"]}
        mixed={false}
        {...searchableSetting("agent-wall-hub")}
        description={gt`Agents in the hub project read and message every walled project. Walled agents can message the hub's threads but not read them.`}
        control={
          <div className="flex w-full flex-col gap-2 sm:w-56">
            {environmentTargets.map((target) => (
              <HubProjectSelect
                key={target.environmentId}
                target={target}
                showEnvironment={environmentTargets.length > 1}
              />
            ))}
          </div>
        }
      />
    </SettingsSection>
  );
}

function HubProjectSelect({
  target,
  showEnvironment,
}: {
  readonly target: ScopedSettingsTarget;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(target.environmentId);
  const hubProjectId = target.settings.agentWallHubProjectId;
  const projects = useProjects()
    .filter(
      (project) =>
        project.environmentId === target.environmentId &&
        project.isScratch !== true &&
        (project.archivedAt == null || project.id === hubProjectId),
    )
    .toSorted((left, right) => left.title.localeCompare(right.title));
  const hubTitle =
    hubProjectId === null
      ? gt`None`
      : (projects.find((project) => project.id === hubProjectId)?.title ?? gt`Removed project`);

  return (
    <Select
      value={hubProjectId ?? NO_HUB}
      onValueChange={(value) => {
        if (typeof value !== "string" || value === (hubProjectId ?? NO_HUB)) return;
        updateSettings({ agentWallHubProjectId: value === NO_HUB ? null : ProjectId.make(value) });
      }}
    >
      <SelectTrigger
        size="sm"
        className="w-full"
        aria-label={
          showEnvironment ? gt`Hub project on ${{ environment: target.label }}` : gt`Hub project`
        }
      >
        <SelectValue>{showEnvironment ? `${target.label}: ${hubTitle}` : hubTitle}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem hideIndicator value={NO_HUB}>
          {gt`None`}
        </SelectItem>
        {projects.map((project) => (
          <SelectItem hideIndicator key={project.id} value={project.id}>
            {project.title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
