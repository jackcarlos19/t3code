import { DEFAULT_SERVER_SETTINGS, EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const hub = ProjectId.make("project:hub");
const walledEverywhere = {
  ...DEFAULT_SERVER_SETTINGS,
  agentWall: true,
  agentWallHubProjectId: hub,
};
const state = vi.hoisted(() => ({ projectId: "" }));

vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    scope: { kind: "project" },
    targets: [
      {
        environmentId: EnvironmentId.make("environment:local"),
        projectId: ProjectId.make(state.projectId),
        label: "Local",
        settings: walledEverywhere,
      },
    ],
  })) as never,
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => walledEverywhere) as never,
  useUpdateScopedSettings: (() => () => {}) as never,
  useScopedSettingsMixed: () => false,
}));
// The real row reads environment sessions and inheritance; this test is about the row's controls.
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsSection: (({ children }: { children: ReactNode }) => children) as never,
  SettingsRow: (({
    description,
    control,
    resetAction,
  }: {
    description: ReactNode;
    control: ReactNode;
    resetAction?: ReactNode;
  }) => (
    <div>
      <p>{description}</p>
      {control}
      {resetAction}
    </div>
  )) as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => () => {}) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));

import { ProjectWallSettings } from "./ProjectWallSettings";

describe("ProjectWallSettings", () => {
  it("shows the hub project's own wall off and locked, with nothing to reset", async () => {
    state.projectId = hub;
    await using screen = await render(<ProjectWallSettings />, { router: false });
    const toggle = screen.getByRole("switch", { name: "Walled projects" });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(toggle).toBeDisabled();
    await expect.element(screen.getByText(/This is the hub project/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Reset walled projects to default" }).query()).toBe(
      null,
    );
  });

  it("shows another project walled by the environment, with a reset", async () => {
    state.projectId = "project:walled";
    await using screen = await render(<ProjectWallSettings />, { router: false });
    const toggle = screen.getByRole("switch", { name: "Walled projects" });
    await expect.element(toggle).toBeChecked();
    await expect.element(toggle).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Reset walled projects to default" }))
      .toBeVisible();
  });
});
