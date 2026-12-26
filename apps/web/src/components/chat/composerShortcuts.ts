import {
  FAVORITE_MODEL_COMMANDS,
  FAVORITE_MODEL_JUMP_COMMANDS,
  isFavoriteModelCommand,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
} from "@t3tools/contracts/keybindings";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { modelPickerJumpIndexFromCommand } from "../../keybindings";
import { eventDocument, isElementOfAnyWindow } from "../../lib/ownerWindow";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { closeOpenPopups } from "../ui/open-popups";
import type { ChatComposerHandle } from "./ChatComposer";
import type { ChatShortcutCommands, ChatShortcutHandler } from "./useChatShortcuts";

const COMPOSER_SHORTCUT_KEYS = [
  "modelPicker.toggle",
  "composer.increaseEffort",
  "composer.decreaseEffort",
  "composer.host",
  "composer.effort",
  "composer.mode",
  "composer.workspace",
  "composer.branch",
  "composer.previousWorktree",
] as const satisfies readonly KeybindingCommand[];

export const COMPOSER_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set([
  ...COMPOSER_SHORTCUT_KEYS,
  ...FAVORITE_MODEL_COMMANDS,
  ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
]);

const openControl =
  (composerRef: ComposerHandleRef, control: Parameters<ChatComposerHandle["openControl"]>[0]) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (!event.repeat) composerRef.current?.openControl(control);
  };

/** Chords that open or step the composer's controls and its branch toolbar. Held keys do not repeat them. */
export function composerShortcutHandler(
  command: KeybindingCommand,
  composerRef: ComposerHandleRef,
  branchToolbarRef: { readonly current: BranchToolbarHandle | null },
): ChatShortcutHandler | undefined {
  // Custom picker jumps can also be bound outside the popup. Inside it the filtered list owns them.
  const pickerIndex = modelPickerJumpIndexFromCommand(command);
  const favorite = pickerIndex === null ? command : FAVORITE_MODEL_JUMP_COMMANDS[pickerIndex];
  if (favorite && isFavoriteModelCommand(favorite)) {
    return ({ event }) => {
      // HTML reports may forward navigation shortcuts, but cannot change a thread's model.
      if (isElementOfAnyWindow(event.target) && event.target.tagName === "IFRAME") return false;
      const composer = composerRef.current;
      if (!composer || composer.isModelPickerOpen() || isModelPickerOpen(eventDocument(event)))
        return false;
      if (!event.repeat) composer.selectFavoriteModel(favorite);
    };
  }
  const commands: ChatShortcutCommands = {
    "modelPicker.toggle": ({ event }) => {
      if (event.repeat || !composerRef.current) return;
      if (!composerRef.current.isModelPickerOpen()) closeOpenPopups();
      composerRef.current.toggleModelPicker();
    },
    "composer.increaseEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(1);
    },
    "composer.decreaseEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(-1);
    },
    "composer.host": openControl(composerRef, "composer.host"),
    "composer.effort": openControl(composerRef, "composer.effort"),
    "composer.mode": openControl(composerRef, "composer.mode"),
    "composer.workspace": openControl(composerRef, "composer.workspace"),
    "composer.branch": ({ event }) => {
      if (!event.repeat) branchToolbarRef.current?.openBranchPicker();
    },
    "composer.previousWorktree": ({ event }) => {
      if (!event.repeat) branchToolbarRef.current?.usePreviousWorktree();
    },
  } satisfies Record<(typeof COMPOSER_SHORTCUT_KEYS)[number], ChatShortcutHandler>;
  return commands[command];
}
