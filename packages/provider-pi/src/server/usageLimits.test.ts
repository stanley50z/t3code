import * as NodeAssert from "node:assert/strict";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  combinePiUsageLimits,
  readPiOpenCodeGoUsageLimits,
  readPiXaiUsageLimits,
} from "./usageLimits.ts";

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

const tokenSpawner = (input: {
  readonly token?: string;
  readonly stderr?: string;
  readonly launches: Array<ChildProcess.StandardCommand>;
}) =>
  ChildProcessSpawner.make((command) => {
    NodeAssert.ok(ChildProcess.isStandardCommand(command));
    input.launches.push(command);
    const encoder = new TextEncoder();
    const code = input.token === undefined ? 1 : 0;
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(999_999_999),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(code),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout:
          input.token === undefined
            ? Stream.empty
            : Stream.succeed(encoder.encode(`${input.token}\n`)),
        stderr:
          input.stderr === undefined ? Stream.empty : Stream.succeed(encoder.encode(input.stderr)),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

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

it.effect("reads the xAI subscription behind Pi's sign-in for xAI models", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const agentDir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      `${agentDir}/auth.json`,
      JSON.stringify({ xai: { type: "oauth", access: "a", refresh: "r", expires: 0 } }),
    );
    const launches: Array<ChildProcess.StandardCommand> = [];
    const expectedAuthorization = "Bearer pi-xai-token";
    const requests: Array<{
      readonly url: string;
      readonly authorization: string | undefined;
      readonly tokenAuth: string | undefined;
    }> = [];
    const limits = yield* readPiXaiUsageLimits({
      enabled: true,
      settings: { binaryPath: "custom-pi" },
      environment: { PI_CODING_AGENT_DIR: agentDir },
      usageAccess: Effect.succeed(true),
    }).pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        tokenSpawner({ token: "pi-xai-token", launches }),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          requests.push({
            url: request.url,
            authorization: request.headers.authorization,
            tokenAuth: request.headers["x-xai-token-auth"],
          });
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                config: {
                  creditUsagePercent: 20,
                  currentPeriod: {
                    type: "USAGE_PERIOD_TYPE_WEEKLY",
                    start: "2026-12-22T18:09:17.654+00:00",
                    end: "2026-12-29T18:09:17.654+00:00",
                  },
                },
              }),
            ),
          );
        }),
      ),
    );

    NodeAssert.equal(limits?.unavailable, undefined);
    NodeAssert.equal(limits?.credentialFingerprint, undefined);
    NodeAssert.deepEqual(limits?.windows, [
      {
        id: "xai_subscription",
        kind: "weekly",
        label: "xAI weekly",
        providerIds: ["xai"],
        usedPercent: 20,
        resetsAt: "2026-12-29T18:09:17.654Z",
        windowDurationMins: 10080,
      },
    ]);
    NodeAssert.deepEqual(requests, [
      {
        url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
        authorization: expectedAuthorization,
        tokenAuth: "xai-grok-cli",
      },
    ]);
    const launch = launches[0]!;
    NodeAssert.equal(launch.command, "custom-pi");
    NodeAssert.equal(launch.options.env?.PI_CODING_AGENT_DIR, agentDir);
    NodeAssert.deepEqual(launch.args.slice(0, 2), ["auth", "print-bearer-token"]);
    NodeAssert.ok(
      launch.args.includes("--provider") &&
        launch.args.includes("xai") &&
        launch.args.includes("--min-expiry") &&
        launch.args.includes("5m"),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("skips the xAI probe for API-key and missing sign-ins", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const agentDir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      `${agentDir}/auth.json`,
      JSON.stringify({ xai: { type: "api_key", key: "api-key" } }),
    );
    const launches: Array<ChildProcess.StandardCommand> = [];
    for (const dir of [agentDir, `${agentDir}/missing`]) {
      const limits = yield* readPiXaiUsageLimits({
        enabled: true,
        settings: { binaryPath: "custom-pi" },
        environment: { PI_CODING_AGENT_DIR: dir },
        usageAccess: Effect.succeed(true),
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          tokenSpawner({ token: "unused", launches }),
        ),
        Effect.provideService(HttpClient.HttpClient, unexpectedHttp),
      );
      NodeAssert.equal(limits, undefined);
    }
    NodeAssert.equal(launches.length, 0);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("asks for usage access before reading Pi's xAI sign-in", () =>
  Effect.gen(function* () {
    const limits = yield* readPiXaiUsageLimits({
      enabled: true,
      settings: { binaryPath: "custom-pi" },
      environment: {},
      usageAccess: Effect.succeed(false),
    }).pipe(
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.makeNoop({ readFileString: () => Effect.die("Unexpected credential read") }),
      ),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Unexpected command")),
      ),
      Effect.provideService(HttpClient.HttpClient, unexpectedHttp),
    );

    NodeAssert.equal(limits?.needsUsageAccess, true);
    NodeAssert.equal(limits?.unavailable, undefined);
    NodeAssert.deepEqual(limits?.windows, []);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it("keeps the windows of each Pi usage source together", () => {
  const go = {
    checkedAt: "2026-09-17T12:00:00.000Z",
    credentialFingerprint: "go-key",
    windows: [
      {
        id: "go_rolling",
        kind: "session" as const,
        label: "Go session",
        providerIds: ["opencode-go"],
        usedPercent: 1,
      },
      {
        id: "go_weekly",
        kind: "weekly" as const,
        label: "Go weekly",
        providerIds: ["opencode-go"],
        usedPercent: 10,
      },
      {
        id: "go_monthly",
        kind: "monthly" as const,
        label: "Go monthly",
        providerIds: ["opencode-go"],
        usedPercent: 20,
      },
    ],
  };
  const xai = {
    checkedAt: "2026-09-17T12:01:00.000Z",
    windows: [
      {
        id: "xai_subscription",
        kind: "weekly" as const,
        label: "xAI weekly",
        providerIds: ["xai"],
        usedPercent: 20,
      },
    ],
  };
  const combined = combinePiUsageLimits([go, undefined]);
  NodeAssert.equal(combined?.credentialFingerprint, "go-key");
  NodeAssert.equal(combined?.checkedAt, go.checkedAt);
  NodeAssert.equal(combinePiUsageLimits([undefined, undefined]), undefined);
  NodeAssert.deepEqual(
    combinePiUsageLimits([go, xai])?.windows.map((window) => window.id),
    ["go_rolling", "go_weekly", "go_monthly", "xai_subscription"],
  );
});
