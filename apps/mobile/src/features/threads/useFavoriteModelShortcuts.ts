import { useIsFocused } from "@react-navigation/native";
import { favoriteModelForCommand } from "@t3tools/client-runtime/model-ordering";
import { favoriteModelKeys } from "@t3tools/client-runtime/provider-models";
import { FAVORITE_MODEL_COMMANDS, isFavoriteModelCommand } from "@t3tools/contracts/keybindings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { groupByProvider, type ModelOption } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { withRememberedModelOptions } from "../../state/use-model-option-memory";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import {
  applyModelPick,
  favoriteCatalogModels,
  pendingModelAfterPress,
  type ModelPickTarget,
} from "./thread-settings-sheet-state";

/** A draft and an existing thread use the same picker rows but save the pick differently. */
export function useFavoriteModelShortcuts(
  enabled: boolean,
  config: ServerConfig | null,
  options: ReadonlyArray<ModelOption>,
  current: ModelSelection | null,
  target: ModelPickTarget,
) {
  const focused = useIsFocused();
  useHardwareKeyboardCommand(enabled && focused ? FAVORITE_MODEL_COMMANDS : [], (command) => {
    if (!config || !isFavoriteModelCommand(command)) return false;
    const legacy = appAtomRegistry.get(mobilePreferencesAtom);
    const favorites = resolveModelPreferences(config.settings, {
      favorites: AsyncResult.isSuccess(legacy) ? (legacy.value.modelFavorites ?? []) : [],
    }).favorites;
    const keys = favoriteModelKeys(config.providers, favorites);
    const rows = favoriteCatalogModels(groupByProvider(options), keys);
    const pressed = favoriteModelForCommand(command, rows, keys, current);
    if (!pressed) return;
    const next = pendingModelAfterPress({
      pressed,
      pressedIsApplied:
        pressed.selection.instanceId === current?.instanceId &&
        pressed.selection.model === current.model,
      restoreSelection: withRememberedModelOptions,
    });
    if (next) applyModelPick(target, next);
  });
}
