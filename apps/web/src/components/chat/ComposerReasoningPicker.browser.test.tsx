import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useMessages } from "gt-react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";
import { ComposerReasoningPicker } from "./ComposerReasoningPicker";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { TraitsSelectionInput } from "./TraitsPicker";
import type { WheelStepDirection } from "./wheelStepper";
import "~/index.css";

const instanceId = ProviderInstanceId.make("codex");
const driverKind = ProviderDriverKind.make("codex");

const models = [
  {
    slug: "gpt-6.3-astra",
    name: "6.3 Astra",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select",
          role: "reasoning",
          currentValue: "high",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High", isDefault: true },
            { id: "persistent", label: "Persistent" },
          ],
        },
      ],
    }),
  },
];

function Harness(props: {
  withoutTraits?: boolean;
  onCycleModel: (direction: WheelStepDirection) => void;
  onStepEffort: (direction: 1 | -1) => void;
}) {
  const m = useMessages();
  const [model, setModel] = useState("gpt-6.3-astra");
  const [modelOptions, setModelOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([
    { id: "reasoningEffort", value: "high" },
  ]);
  const traits: TraitsSelectionInput = {
    provider: driverKind,
    instanceId,
    models,
    model,
    modelOptions,
    onModelOptionsChange: (next) => setModelOptions(next ?? []),
  };
  return (
    <>
      <ProviderModelPicker
        environmentId={null}
        isComposerOwned
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: driverKind,
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models,
            slashCommands: [],
            skills: [],
          },
        ])}
        modelOptionsByInstance={new Map([[instanceId, [{ slug: model, name: "6.3 Astra" }]]])}
        triggerAriaLabel="Model"
        onInstanceModelChange={(_, next) => setModel(next)}
        onTriggerWheelStep={props.onCycleModel}
      />
      <ComposerReasoningPicker
        traits={props.withoutTraits ? null : traits}
        effortDisplay="label"
        size="sm"
        runtimeMode="approval-required"
        runtimeModeOptions={[
          resolveRuntimeModeOption("approval-required", m),
          resolveRuntimeModeOption("full-access", m),
        ]}
        onRuntimeModeChange={() => {}}
        ownsModeShortcut
        onStepReasoningEffort={props.onStepEffort}
      />
      <output aria-label="Effort value">
        {String(modelOptions.find((option) => option.id === "reasoningEffort")?.value ?? "")}
      </output>
    </>
  );
}

it("keeps model and reasoning on separate controls and cycles each on wheel without opening them", async () => {
  const modelSteps: number[] = [];
  const effortSteps: number[] = [];
  const view = (withoutTraits: boolean) => (
    <Harness
      withoutTraits={withoutTraits}
      onCycleModel={(direction) => modelSteps.push(direction)}
      onStepEffort={(direction) => effortSteps.push(direction)}
    />
  );
  await using screen = await render(view(true));
  const permissions = screen.getByRole("button", { name: /Permissions:/ });
  await expect.element(permissions).toBeVisible();
  await screen.rerender(view(false));
  await expect.element(permissions).not.toBeInTheDocument();

  const modelButton = screen.getByRole("button", { name: "Model" });
  const modelElement = document.querySelector<HTMLButtonElement>(
    '[data-chat-provider-model-picker="true"]',
  );
  const reasoningElement = document.querySelector<HTMLButtonElement>(
    '[data-composer-reasoning-picker="true"]',
  );
  expect(modelElement).not.toBeNull();
  expect(reasoningElement).not.toBeNull();
  await expect.element(modelButton).toHaveTextContent("6.3 Astra");
  expect(modelElement?.textContent).not.toContain("High");
  expect(reasoningElement?.textContent).toContain("High");

  const scroll = async (target: HTMLElement, deltaY: number) => {
    let prevented = false;
    await act(() => {
      const event = new WheelEvent("wheel", {
        deltaY,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      prevented = event.defaultPrevented;
    });
    return prevented;
  };

  expect(await scroll(modelElement!, 120)).toBe(true);
  expect(modelSteps).toEqual([1]);
  expect(await scroll(reasoningElement!, -120)).toBe(true);
  expect(await scroll(reasoningElement!, 120)).toBe(true);
  expect(effortSteps).toEqual([1, -1]);

  // Clicking the reasoning trigger opens only the reasoning menu; picking closes it and applies.
  await act(() => reasoningElement!.click());
  await expect.element(page.getByRole("menuitemradio", { name: "Persistent" })).toBeVisible();
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await page.getByRole("menuitemradio", { name: "Persistent" }).click();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Persistent" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Effort value" }))
    .toHaveTextContent("persistent");

  // Model picker no longer docks effort levels, and wheel ignores it while open.
  await modelButton.click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(document.querySelector("[data-model-picker-effort]")).toBeNull();
  await scroll(modelElement!, 120);
  expect(modelSteps).toEqual([1]);
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
});
