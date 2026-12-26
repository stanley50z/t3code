import type { EffortDisplay } from "@t3tools/contracts/settings";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { msg, useMessages } from "gt-react";
import { useRef } from "react";

import { Menu, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import {
  type RuntimeModeOption,
  ComposerFooterModeControls,
  ComposerPermissionsSection,
} from "./ComposerFooterControls";
import { describeComposerEffort } from "./ComposerModelEffort";
import {
  TraitsMenuContent,
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
} from "./TraitsPicker";
import { focusCheckedPermission, takeOpenTarget, useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { useWheelStep, type WheelStepDirection } from "./wheelStepper";

/** The composer's standalone reasoning selector: levels, model traits and permissions. */
export function ComposerReasoningPicker(props: {
  traits: TraitsSelectionInput | null;
  effortDisplay: EffortDisplay;
  size: ComposerControlSize;
  disabled?: boolean;
  hidden?: boolean;
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  ownsModeShortcut: boolean;
  onStepReasoningEffort: (direction: 1 | -1) => void;
}) {
  const m = useMessages();
  const menuProps = useComposerMenuProps();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hasControls = props.traits
    ? getTraitsSectionVisibility({ ...props.traits, resolve: m }).hasAnyControls
    : false;
  const [open, setOpen] = useComposerMenuState(props.hidden || props.disabled || !hasControls);
  const effort = describeComposerEffort(props.traits, props.effortDisplay, props.size, m);
  // Scrolling up raises effort and scrolling down lowers it, matching increase/decrease shortcuts.
  useWheelStep(
    triggerRef,
    (direction: WheelStepDirection) => props.onStepReasoningEffort(direction === -1 ? 1 : -1),
    open || !hasControls || props.disabled,
  );

  if (!props.traits || !hasControls) {
    return props.ownsModeShortcut ? (
      <ComposerFooterModeControls
        size={props.size}
        hidden={props.hidden === true}
        accessDisplay="icon"
        runtimeMode={props.runtimeMode}
        runtimeModeOptions={props.runtimeModeOptions}
        onRuntimeModeChange={props.onRuntimeModeChange}
      />
    ) : null;
  }

  const heading = m(msg({ context: "model option name" })`Reasoning`);
  return (
    <Menu
      open={open}
      onOpenChange={(next) => setOpen(next && !props.disabled)}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const target = takeOpenTarget(triggerRef.current);
        if (target === "permissions") {
          focusCheckedPermission(triggerRef.current);
        } else if (target === "effort") {
          const popupId = triggerRef.current?.getAttribute("aria-controls");
          const checked = popupId
            ? triggerRef.current?.ownerDocument
                .getElementById(popupId)
                ?.querySelector<HTMLElement>(
                  '[role="menuitemradio"][aria-checked="true"]:not(:disabled)',
                )
            : null;
          checked?.focus({ preventScroll: true });
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  ref={triggerRef}
                  size={props.size}
                  disabled={props.disabled}
                  data-composer-reasoning-picker="true"
                  data-composer-shortcut={
                    props.ownsModeShortcut ? "composer.effort composer.mode" : "composer.effort"
                  }
                  aria-label={effort.detail ? `${heading}: ${effort.detail}` : heading}
                  className="group/model-trigger max-w-48 shrink-0 data-popup-open:bg-accent data-popup-open:text-foreground"
                />
              }
            />
          }
        >
          {effort.suffix ?? (
            <span data-composer-control-label className="max-w-24 truncate">
              {effort.detail || heading}
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="top">{effort.detail || heading}</TooltipPopup>
      </Tooltip>
      <MenuPopup side="top" align="end" {...menuProps}>
        <TraitsMenuContent {...props.traits} />
        <MenuSeparator />
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.runtimeModeOptions}
          onRuntimeModeChange={props.onRuntimeModeChange}
        />
      </MenuPopup>
    </Menu>
  );
}
