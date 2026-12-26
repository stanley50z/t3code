import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch, resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import { favoriteModelForCommand, matchesModelProviderLock } from "./modelOrdering.ts";
import {
  bulkHideModels,
  foldProviderModels,
  forgetModelPatch,
  favoriteModelKeys,
  hideModelsPatch,
  listProviderModels,
  moveProviderModel,
  outstandingModelWrites,
  settleModelWrite,
} from "./providerModels.ts";

const model = (slug: string, isCustom = false): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom,
  capabilities: null,
});

describe("provider models", () => {
  it("keeps a star saved under an alias on its own provider's catalog row", () => {
    const instanceId = ProviderInstanceId.make("work");
    const providers = [{ instanceId, models: [{ ...model("actual"), aliases: ["default"] }] }];
    expect(
      favoriteModelKeys(providers, [
        { provider: instanceId, model: "default" },
        { provider: ProviderInstanceId.make("home"), model: "default" },
      ]),
    ).toEqual(new Set(["work:actual", "home:default"]));
  });

  it("limits a locked thread's favorites to providers that can continue its session", () => {
    const codex = ProviderDriverKind.make("codex");
    const other = ProviderDriverKind.make("claudeAgent");
    const entry = { driverKind: codex, continuationGroupKey: "work" };
    expect(matchesModelProviderLock(entry, null, null)).toBe(true);
    expect(matchesModelProviderLock(entry, codex, null)).toBe(true);
    expect(matchesModelProviderLock(entry, codex, "work")).toBe(true);
    expect(matchesModelProviderLock(entry, codex, "home")).toBe(false);
    expect(matchesModelProviderLock(entry, other, "work")).toBe(false);
  });

  it("cycles across providers and past slot nine, wrapping in both directions", () => {
    const options = Array.from({ length: 10 }, (_, i) => ({
      key: `provider-${i}:same`,
      selection: { instanceId: ProviderInstanceId.make(`provider-${i}`), model: "same" },
    }));
    const favorites = new Set(options.map((_, i) => `provider-${i}:same`));
    const next = "composer.nextFavoriteModel";
    const previous = "composer.previousFavoriteModel";
    const first = options[0]!.selection;
    const last = options[9]!.selection;
    const other = { ...first, model: "unstarred" };
    expect(favoriteModelForCommand(next, options, favorites, first)).toBe(options[1]);
    expect(favoriteModelForCommand(previous, options, favorites, last)).toBe(options[8]);
    expect(favoriteModelForCommand(next, options, favorites, last)).toBe(options[0]);
    expect(favoriteModelForCommand(previous, options, favorites, first)).toBe(options[9]);
    expect(favoriteModelForCommand(next, options, favorites, other)).toBe(options[0]);
    expect(favoriteModelForCommand(previous, options, favorites, other)).toBe(options[9]);
    expect(favoriteModelForCommand(next, options, new Set(), first)).toBeUndefined();
  });

  it("numbers only selectable favorites in picker order, including the same slug on two providers", () => {
    const first = ProviderInstanceId.make("work");
    const second = ProviderInstanceId.make("personal");
    const a = { key: "work:same", selection: { instanceId: first, model: "same" } };
    const b = { key: "personal:same", selection: { instanceId: second, model: "default" } };
    const options = [
      { key: "work:unstarred", selection: { instanceId: first, model: "unstarred" } },
      { key: "work:gone", selection: { instanceId: first, model: "gone" }, isUnavailable: true },
      a,
      a,
      b,
    ];
    const favorites = new Set(["personal:same", "work:gone", "work:same"]);
    expect(favoriteModelForCommand("composer.favoriteModel.1", options, favorites, null)).toBe(a);
    expect(favoriteModelForCommand("composer.favoriteModel.2", options, favorites, null)).toBe(b);
    expect(
      favoriteModelForCommand("composer.previousFavoriteModel", options, favorites, b.selection),
    ).toBe(a);
    expect(
      favoriteModelForCommand("composer.favoriteModel.3", options, favorites, null),
    ).toBeUndefined();
  });

  it("moves a model only within its group and saves the whole order", () => {
    const { rows } = listProviderModels(
      {
        models: ["a", "b", "c", "d"].map((slug) => model(slug)),
        hiddenModels: ["b"],
        favoriteModels: ["d", "gone"],
        modelOrder: ["c"],
      },
      new Map(),
      "",
    );
    expect(rows.map(({ model: { slug }, group }) => [slug, group])).toEqual([
      ["d", "favorite"],
      ["gone", "favorite"],
      ["c", "visible"],
      ["a", "visible"],
      ["b", "hidden"],
    ]);
    expect(moveProviderModel(rows, "a", 0)).toEqual(["d", "gone", "a", "c", "b"]);
    expect(moveProviderModel(rows, "c", "up")).toBeNull();
    expect(moveProviderModel(rows, "a", "down")).toBeNull();
    // One that was just hidden keeps its place, so the others count it when they move.
    const held = listProviderModels(
      {
        models: ["a", "b", "c"].map((slug) => model(slug)),
        hiddenModels: ["b"],
        favoriteModels: [],
        modelOrder: [],
      },
      new Map([["b", false]]),
      "",
    );
    expect(moveProviderModel(held.rows, "a", 2)).toEqual(["b", "c", "a"]);
  });

  it("hides only what the filter leaves, and never folds away favorites or custom models", () => {
    const lists = {
      models: [
        ...Array.from({ length: 40 }, (_, index) => model(`m${index}`)),
        model("m-mine", true),
      ],
      hiddenModels: ["m31"],
      favoriteModels: ["m39", "m-gone"],
      modelOrder: [],
    };
    expect(bulkHideModels(listProviderModels(lists, new Map(), "m3"))).toEqual({
      hidden: true,
      slugs: ["m39", "m3", "m30", "m32", "m33", "m34", "m35", "m36", "m37", "m38"],
    });
    expect(bulkHideModels(listProviderModels(lists, new Map(), "m31"))).toEqual({
      hidden: false,
      slugs: ["m31"],
    });

    const { rows } = listProviderModels(lists, new Map(), "");
    const folded = foldProviderModels(rows, new Set(["m30"])).map(({ model: { slug } }) => slug);
    expect(folded).toHaveLength(22);
    expect(folded).toEqual(expect.arrayContaining(["m39", "m-gone", "m30", "m-mine"]));
  });

  it("shows a change until the settings that follow its reply, and takes back a failed one", () => {
    const patch = hideModelsPatch(ProviderInstanceId.make("codex"), ["a"], true);
    const settings = DEFAULT_SERVER_SETTINGS;
    const sent = [{ patch, saved: null }];
    expect(outstandingModelWrites(sent, settings)).toBe(sent);
    expect(settleModelWrite(sent, patch, null)).toEqual([]);

    const answered = settleModelWrite(sent, patch, settings);
    expect(outstandingModelWrites(answered, settings)).toBe(answered);
    expect(outstandingModelWrites(answered, applyServerSettingsPatch(settings, patch))).toEqual([]);
  });

  it("keeps the other favorites a device saved when a custom model is removed first", () => {
    const provider = ProviderInstanceId.make("opencode");
    const favorites = ["my-custom", "retained"].map((slug) => ({ provider, model: slug }));
    const settings = { ...DEFAULT_SERVER_SETTINGS, favorites: null };
    const patch = forgetModelPatch(
      settings,
      [],
      provider,
      {
        models: [model("retained")],
        hiddenModels: [],
        modelOrder: [],
        favoriteModels: ["my-custom", "retained"],
        favorites,
      },
      { lists: null, favorites: null },
      "my-custom",
    );
    const saved = applyServerSettingsPatch(settings, patch ?? {});
    expect(resolveModelPreferences(saved, { favorites }).favorites).toEqual([
      { provider, model: "retained" },
    ]);
  });
});
