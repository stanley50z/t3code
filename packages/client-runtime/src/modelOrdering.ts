import {
  FAVORITE_MODEL_JUMP_COMMANDS,
  type FavoriteModelCommand,
} from "@t3tools/contracts/keybindings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

export interface ModelSlugItem {
  readonly slug: string;
}

export interface ProviderModelItem extends ModelSlugItem {
  readonly instanceId: ProviderInstanceId;
}

export function providerModelKey(instanceId: ProviderInstanceId, slug: string): string {
  return `${instanceId}:${slug}`;
}

/** Keep both the picker and keyboard on providers that can continue this thread. */
export function matchesModelProviderLock(
  entry: {
    readonly driverKind: ProviderDriverKind;
    readonly continuationGroupKey?: string | undefined;
  },
  lockedProvider: ProviderDriverKind | null,
  lockedContinuationGroupKey: string | null | undefined,
) {
  return (
    lockedProvider === null ||
    (entry.driverKind === lockedProvider &&
      (!lockedContinuationGroupKey || entry.continuationGroupKey === lockedContinuationGroupKey))
  );
}

/** Number the picker's selectable rows, regardless of the order in which they were starred. */
export function favoriteModelForCommand<
  T extends {
    readonly key: string;
    readonly selection: ModelSelection;
    readonly isUnavailable?: boolean;
  },
>(
  command: FavoriteModelCommand,
  options: ReadonlyArray<T>,
  favorites: ReadonlySet<string>,
  current: ModelSelection | null,
): T | undefined {
  const remaining = new Set(favorites);
  // A selected row can retain an alias in its selection. Its catalog key stays canonical.
  const rows = options.filter(({ key, isUnavailable }) => !isUnavailable && remaining.delete(key));
  if (command === "composer.nextFavoriteModel" || command === "composer.previousFavoriteModel") {
    const index = rows.findIndex(
      ({ selection }) =>
        selection.instanceId === current?.instanceId && selection.model === current.model,
    );
    if (command === "composer.nextFavoriteModel") return rows[index + 1] ?? rows[0];
    return index > 0 ? rows[index - 1] : rows.at(-1);
  }
  return rows[FAVORITE_MODEL_JUMP_COMMANDS.indexOf(command)];
}

function rankByValue(values: ReadonlyArray<string>): ReadonlyMap<string, number> {
  return new Map(Arr.map(values, (value, index) => [value, index] as const));
}

function toSet(
  values: ReadonlySet<string> | ReadonlyArray<string> | undefined,
): ReadonlySet<string> {
  return values instanceof Set ? values : new Set(values ?? []);
}

function byOptionalRank<T>(rank: (item: T) => number | undefined): Order.Order<T> {
  return Order.mapInput(Order.Number, (item: T) => rank(item) ?? Number.POSITIVE_INFINITY);
}

function byTrueFirst<T>(predicate: (item: T) => boolean): Order.Order<T> {
  return Order.mapInput(Order.flip(Order.Boolean), predicate);
}

export function sortModelsForProviderInstance<T extends ModelSlugItem>(
  models: ReadonlyArray<T>,
  options?: {
    readonly modelOrder?: ReadonlyArray<string>;
    readonly favoriteModels?: ReadonlySet<string> | ReadonlyArray<string>;
    readonly groupFavorites?: boolean;
  },
): T[] {
  const modelOrder = options?.modelOrder ?? [];
  const favoriteModels = toSet(options?.favoriteModels);
  const orderBySlug = rankByValue(modelOrder);
  const originalOrder = rankByValue(Arr.map(models, (model) => model.slug));
  const orders: Array<Order.Order<T>> = [
    ...(options?.groupFavorites === true
      ? [byTrueFirst<T>((model) => favoriteModels.has(model.slug))]
      : []),
    byOptionalRank((model) => orderBySlug.get(model.slug)),
    byOptionalRank((model) => originalOrder.get(model.slug)),
  ];

  return Arr.sort(models, Order.combineAll(orders));
}

export function sortProviderModelItems<T extends ProviderModelItem>(
  items: ReadonlyArray<T>,
  options?: {
    readonly favoriteModelKeys?: ReadonlySet<string> | ReadonlyArray<string>;
    readonly groupFavorites?: boolean;
    readonly instanceOrder?: ReadonlyArray<ProviderInstanceId>;
  },
): T[] {
  const favoriteModelKeys = toSet(options?.favoriteModelKeys);
  const instanceOrder = new Map(
    Arr.map(options?.instanceOrder ?? [], (instanceId, index) => [instanceId, index] as const),
  );
  const originalOrder = rankByValue(
    Arr.map(items, (item) => providerModelKey(item.instanceId, item.slug)),
  );
  const orders: Array<Order.Order<T>> = [
    ...(options?.groupFavorites === true
      ? [
          byTrueFirst<T>((item) =>
            favoriteModelKeys.has(providerModelKey(item.instanceId, item.slug)),
          ),
        ]
      : []),
    byOptionalRank((item) => instanceOrder.get(item.instanceId)),
    byOptionalRank((item) => originalOrder.get(providerModelKey(item.instanceId, item.slug))),
  ];

  return Arr.sort(items, Order.combineAll(orders));
}
