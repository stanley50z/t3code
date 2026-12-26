import * as NodeAssert from "node:assert/strict";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { readPiOpenCodeGoUsageLimits } from "./usageLimits.ts";

const resetsAt = "2026-09-17T12:00:00.000Z";
const usageBody = {
  usage: {
    rolling: { status: "ok", percent: 5, resetsAt },
    weekly: { status: "ok", percent: 10, resetsAt },
    monthly: { status: "ok", percent: 125, resetsAt },
  },
};
// The same key fingerprints the same way for OpenCode, so one subscription pools per driver.
const GO_KEY_FINGERPRINT = "d0e590e93fc9bd9353f2b993c0c287391cae505da2a78cb698b75418d2f5367e";
const ENV_KEY_FINGERPRINT = "25fc7227fe1c3f8765a8f8bf5dd32d3ea866e9c72464fef182493ef72f85d8a3";

const usageClient = (expectedAuthorization: string) =>
  HttpClient.make((request) => {
    NodeAssert.equal(request.url, "https://opencode.ai/zen/go/v1/usage");
    NodeAssert.equal(request.headers.authorization, expectedAuthorization);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(usageBody)));
  });

const unexpectedHttp = HttpClient.make(() => Effect.die("Unexpected HTTP"));

it.effect("reads Pi's stored Go key and scopes its windows to Pi's Go models", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const agentDir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      `${agentDir}/auth.json`,
      JSON.stringify({
        "opencode-go": { type: "api_key", key: "go-key" },
        other: { type: "oauth", access: "a", refresh: "r", expires: 0 },
      }),
    );
    const limits = yield* readPiOpenCodeGoUsageLimits({
      enabled: true,
      environment: { PI_CODING_AGENT_DIR: agentDir, OPENCODE_API_KEY: "env-key" },
      usageAccess: Effect.succeed(true),
    }).pipe(Effect.provideService(HttpClient.HttpClient, usageClient("Bearer go-key")));

    NodeAssert.equal(limits?.unavailable, undefined);
    NodeAssert.equal(limits?.credentialFingerprint, GO_KEY_FINGERPRINT);
    NodeAssert.deepEqual(
      limits?.windows.map(({ id, kind, usedPercent, resetsAt: reset, providerIds }) => ({
        id,
        kind,
        usedPercent,
        reset,
        providerIds,
      })),
      [
        {
          id: "go_rolling",
          kind: "session",
          usedPercent: 5,
          reset: resetsAt,
          providerIds: ["opencode-go"],
        },
        {
          id: "go_weekly",
          kind: "weekly",
          usedPercent: 10,
          reset: resetsAt,
          providerIds: ["opencode-go"],
        },
        {
          id: "go_monthly",
          kind: "monthly",
          usedPercent: 100,
          reset: resetsAt,
          providerIds: ["opencode-go"],
        },
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("falls back to OPENCODE_API_KEY when Pi stores no Go key", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const agentDir = yield* fs.makeTempDirectoryScoped();
    const limits = yield* readPiOpenCodeGoUsageLimits({
      enabled: true,
      environment: { PI_CODING_AGENT_DIR: agentDir, OPENCODE_API_KEY: "env-key" },
      usageAccess: Effect.succeed(true),
    }).pipe(Effect.provideService(HttpClient.HttpClient, usageClient("Bearer env-key")));

    NodeAssert.equal(limits?.credentialFingerprint, ENV_KEY_FINGERPRINT);
    NodeAssert.equal(limits?.windows.length, 3);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("reports no limits when Pi holds no Go key", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const agentDir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      `${agentDir}/auth.json`,
      JSON.stringify({ "opencode-go": { type: "oauth", access: "a", refresh: "r", expires: 0 } }),
    );
    const limits = yield* readPiOpenCodeGoUsageLimits({
      enabled: true,
      environment: { PI_CODING_AGENT_DIR: agentDir },
      usageAccess: Effect.succeed(true),
    }).pipe(Effect.provideService(HttpClient.HttpClient, unexpectedHttp));

    NodeAssert.equal(limits, undefined);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("asks for usage access before reading Pi's credentials", () =>
  Effect.gen(function* () {
    const limits = yield* readPiOpenCodeGoUsageLimits({
      enabled: true,
      environment: { OPENCODE_API_KEY: "env-key" },
      usageAccess: Effect.succeed(false),
    }).pipe(
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.makeNoop({ readFileString: () => Effect.die("Unexpected credential read") }),
      ),
      Effect.provideService(HttpClient.HttpClient, unexpectedHttp),
    );

    NodeAssert.equal(limits?.needsUsageAccess, true);
    NodeAssert.equal(limits?.unavailable, undefined);
    NodeAssert.deepEqual(limits?.windows, []);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
