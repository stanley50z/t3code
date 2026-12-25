import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { followModelsPatch } from "@t3tools/client-runtime/provider-models";
import { applyServerSettingsPatch, providerModelVisibility } from "@t3tools/shared/serverSettings";
import { type ComponentProps, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, render } from "../../../test/render";
import { ProviderModelsSection } from "./ProviderModelsSection";

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function section(props: Partial<ComponentProps<typeof ProviderModelsSection>>) {
  return (
    <ProviderModelsSection
      instanceId={ProviderInstanceId.make("claude")}
      driverKind={ProviderDriverKind.make("claude")}
      models={[]}
      customModels={[]}
      canManageCustomModels
      preferences={undefined}
      providerEnabledModels={undefined}
      favoriteModels={[]}
      onChange={async () => true}
      onHiddenModelsChange={() => {}}
      onFavoriteModelsChange={() => {}}
      onToggleFavorite={() => {}}
      onModelOrderChange={() => {}}
      {...props}
    />
  );
}

it("follows Pi without removing hidden rows and resets individual and bulk overrides", async () => {
  const instanceId = ProviderInstanceId.make("pi_work");
  function Models() {
    const [settings, setSettings] = useState(DEFAULT_SERVER_SETTINGS);
    const update = (patch: ServerSettingsPatch) =>
      setSettings((current) => applyServerSettingsPatch(current, patch));
    return section({
      instanceId,
      driverKind: ProviderDriverKind.make("pi"),
      models: ["default", "demo/a", "demo/b"].map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: null,
      })),
      preferences: settings.providerModelPreferences?.[instanceId],
      providerEnabledModels: ["demo/a"],
      onHiddenModelsChange: (next, affected) => {
        const visibility = providerModelVisibility(
          settings.providerModelPreferences?.[instanceId],
          ["demo/a"],
        );
        update({
          setModelsHidden: affected.map((model) => ({
            provider: instanceId,
            model,
            hidden: next.includes(model),
            ...(visibility.following ? { providerHidden: visibility.providerHidden(model) } : {}),
          })),
        });
      },
      onFollowChange: (action) => update(followModelsPatch(instanceId, action)),
    });
  }
  await using screen = await render(<Models />);
  const follow = screen.getByRole("switch", { name: "Follow Pi's enabled models" });
  const showDefault = screen.getByRole("switch", { name: "Show default in the model picker" });
  const showA = screen.getByRole("switch", { name: "Show demo/a in the model picker" });
  await expect.element(follow).not.toBeChecked();
  await userEvent.click(follow);
  await expect.element(showDefault).not.toBeChecked();
  await expect.element(showA).toBeChecked();
  await userEvent.click(showDefault);
  await expect.element(screen.getByText("shown in T3")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Hide all" }));
  await expect.element(showA).not.toBeChecked();
  await expect.element(screen.getByText("hidden in T3")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show all" }));
  await expect.element(showDefault).toBeChecked();
  const reset = screen.getByRole("button", { name: "Reset to Pi" });
  await userEvent.click(reset);
  await expect.element(showDefault).not.toBeChecked();
  await expect.element(reset).not.toBeInTheDocument();
  await userEvent.click(follow);
  await expect.element(showDefault).toBeChecked();
});

it("keeps custom model drafts until they save, so a failed save can be retried", async () => {
  const saves: Array<(saved: boolean) => void> = [];
  const onChange = () => new Promise<boolean>((resolve) => saves.push(resolve));
  const kept = { slug: "kept-model", name: "kept-model", capabilities: null };
  await using screen = await render(
    section({ onChange, models: [{ ...kept, isCustom: true }], customModels: [kept] }),
  );
  const addCustomModel = screen.getByRole("button", { name: "Add custom model" });
  const input = screen.getByRole("textbox");
  const add = screen.getByRole("button", { name: "Add", exact: true });

  await userEvent.click(addCustomModel);
  await userEvent.type(input, "my-model{Enter}");
  await expect.element(add).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  expect(saves).toHaveLength(1);
  await act(() => saves[0]!(false));
  await expect.element(add).toBeEnabled();
  await expect.element(input).toHaveValue("my-model");

  await userEvent.click(add);
  await act(() => saves[1]!(true));
  await expect.element(input).not.toBeInTheDocument();

  // A save the user cancelled must not close the draft opened after it.
  await userEvent.click(addCustomModel);
  await userEvent.type(input, "other-model{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(addCustomModel);
  await act(() => saves[2]!(true));
  await expect.element(add).toBeEnabled();

  await userEvent.click(screen.getByRole("button", { name: "More actions for kept-model" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit name and options" }));
  const displayName = screen.getByRole("textbox", { name: "Display name", exact: true });
  await expect.element(displayName).toHaveFocus();
  await userEvent.fill(displayName, "Renamed");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await act(() => saves[3]!(false));
  await expect.element(displayName).toHaveValue("Renamed");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await act(() => saves[4]!(true));
  await expect.element(displayName).not.toBeInTheDocument();
});

it("names the custom model field and links its error for screen readers", async () => {
  await using screen = await render(section({}));
  await userEvent.click(screen.getByRole("button", { name: "Add custom model" }));
  const input = screen.getByRole("textbox", { name: "Model ID" });
  await expect.element(input).not.toHaveAttribute("aria-invalid", "true");

  await userEvent.type(input, "{Enter}");
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Enter a model ID.");
  await expect.element(input).toHaveAttribute("aria-invalid", "true");
  await expect.element(input).toHaveAccessibleDescription("Enter a model ID.");
});
