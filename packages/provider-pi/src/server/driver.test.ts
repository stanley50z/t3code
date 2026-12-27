import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type { PiSettings } from "../settings.ts";
import { PiDriver } from "./driver.ts";

const layerTest = Layer.mergeAll(
  TestProviderHost.layer({
    cwd: "/machine",
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
    runBackgroundWork: false,
  }),
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP")),
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const decodeRequest = Schema.decodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encoder = new TextEncoder();
const personalSkill = {
  name: "skill:personal",
  source: "skill",
  sourceInfo: { scope: "user", path: "/home/.pi/agent/skills/personal/SKILL.md" },
};

const isStatusProbe = (cwd: string | undefined) => /[\\/]pi-status-probe$/.test(cwd ?? "");

const makePiSpawner = Effect.fnUntraced(function* (
  discovery: {
    readonly state?: unknown;
    readonly models?: ReadonlyArray<unknown>;
    readonly xaiToken?: string;
  } = {},
) {
  const pendingCommand = yield* Deferred.make<void>();
  const launches: Array<ChildProcess.StandardCommand> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      assert.isTrue(ChildProcess.isStandardCommand(command));
      if (!ChildProcess.isStandardCommand(command)) return yield* Effect.die("Unexpected pipeline");
      launches.push(command);
      const version = command.args.includes("--version");
      const bearer = command.args[0] === "auth" && command.args[1] === "print-bearer-token";
      const stdout = yield* Queue.unbounded<Uint8Array>();
      const cwd = command.options.cwd;
      const tokenAvailable = discovery.xaiToken !== undefined;
      const resultExit = version || bearer ? (bearer && !tokenAvailable ? 1 : 0) : undefined;
      return ChildProcessSpawner.makeHandle({
        // Outside the valid PID range, so transport cleanup cannot signal a real process.
        pid: ChildProcessSpawner.ProcessId(999_999_999),
        exitCode:
          resultExit === undefined
            ? Effect.never
            : Effect.succeed(ChildProcessSpawner.ExitCode(resultExit)),
        exitStatus:
          resultExit === undefined
            ? Effect.never
            : Effect.succeed({
                _tag: "Exited",
                code: ChildProcessSpawner.ExitCode(resultExit),
              }),
        isRunning: Effect.succeed(resultExit === undefined),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: Uint8Array) => {
          const request = decodeRequest(new TextDecoder().decode(chunk).trim());
          if (cwd === "/pending" && request.type === "get_commands") {
            return Deferred.succeed(pendingCommand, undefined).pipe(Effect.asVoid);
          }
          const failed = cwd === "/failed" && request.type === "get_commands";
          const data =
            request.type === "get_commands"
              ? {
                  commands: [
                    personalSkill,
                    ...(isStatusProbe(cwd)
                      ? []
                      : [
                          {
                            name: `skill:${cwd?.slice(1)}`,
                            source: "skill",
                            sourceInfo: {
                              scope: "project",
                              path: `${cwd}/.agents/skills/SKILL.md`,
                            },
                          },
                          { name: `prompt-${cwd?.slice(1)}`, source: "prompt" },
                        ]),
                  ],
                }
              : request.type === "get_available_models"
                ? { models: discovery.models ?? [{ provider: "test", id: "model" }] }
                : request.type === "get_state"
                  ? (discovery.state ?? {})
                  : {};
          return Queue.offer(
            stdout,
            encoder.encode(
              `${JSON.stringify({ type: "response", id: request.id, success: !failed, data, ...(failed ? { error: "commands unavailable" } : {}) })}\n`,
            ),
          ).pipe(Effect.asVoid);
        }),
        stdout: version
          ? Stream.succeed(encoder.encode("pi 1.0.2\n"))
          : bearer
            ? tokenAvailable
              ? Stream.succeed(encoder.encode(`${discovery.xaiToken}\n`))
              : Stream.empty
            : Stream.fromQueue(stdout),
        stderr:
          bearer && !tokenAvailable
            ? Stream.succeed(
                encoder.encode(
                  'Error: Provider "xai" is not configured with an OAuth bearer token\n',
                ),
              )
            : Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { spawner, launches, pendingCommand };
});

const create = (
  config: Partial<PiSettings> = {},
  enabled = true,
  options: {
    readonly usageAccess?: boolean;
    readonly environment?: ResolvedProviderInstanceEnvironment;
  } = {},
) =>
  PiDriver.create({
    instanceId: ProviderInstanceId.make("pi-workspace-test"),
    displayName: "My Pi",
    accentColor: "#abcdef",
    environment: options.environment ?? [
      { name: "PI_CODING_AGENT_DIR", value: "/isolated-pi", sensitive: false },
    ],
    enabled,
    ...(options.usageAccess === undefined
      ? {}
      : { usageAccess: Effect.succeed(options.usageAccess) }),
    config: { ...PiDriver.defaultConfig(), binaryPath: "custom-pi", ...config },
  });

it.layer(layerTest)("PiDriver workspace discovery", (it) => {
  it.effect("keeps each workspace's skills and commands separate from the machine catalog", () =>
    Effect.gen(function* () {
      const { spawner, launches } = yield* makePiSpawner();
      const instance = yield* create({ launchArgs: '--approve --skill "extra skill"' }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* instance.snapshot.refresh;
      assert.isDefined(instance.snapshotForCwd);
      const [first, second] = yield* Effect.all(
        [instance.snapshotForCwd!("/first"), instance.snapshotForCwd!("/second")],
        { concurrency: "unbounded" },
      );
      assert.deepEqual(
        first.skills.map((skill) => skill.name),
        ["personal", "first"],
      );
      assert.deepEqual(
        second.skills.map((skill) => skill.name),
        ["personal", "second"],
      );
      assert.deepEqual(
        first.slashCommands.map((command) => command.name),
        ["compact", "prompt-first"],
      );
      const machine = yield* instance.snapshot.getSnapshot;
      assert.deepEqual(
        machine.skills.map((skill) => skill.name),
        ["personal"],
      );
      assert.deepEqual(
        machine.slashCommands.map((command) => command.name),
        ["compact"],
      );
      assert.equal(first.instanceId, instance.instanceId);
      assert.equal(first.displayName, "My Pi");
      assert.equal(first.accentColor, "#abcdef");
      assert.deepEqual(first.models, machine.models);
      const workspaceLaunch = launches.find((launch) => launch.options.cwd === "/first");
      assert.equal(workspaceLaunch?.command, "custom-pi");
      assert.includeMembers(
        [...workspaceLaunch!.args],
        ["--approve", "--skill", "extra skill", "--no-session"],
      );
      assert.equal(workspaceLaunch!.options.env?.PI_CODING_AGENT_DIR, "/isolated-pi");
      // Discovery processes are stopped as soon as they answer, so neither may start Pi's
      // network refresh at launch.
      assert.isFalse(launches.some((launch) => launch.options.cwd === "/machine"));
      for (const isLaunch of [isStatusProbe, (cwd: string | undefined) => cwd === "/first"]) {
        const discovery = launches.find(
          (launch) => isLaunch(launch.options.cwd) && launch.args.includes("--mode"),
        );
        assert.deepEqual(
          discovery?.args.filter((arg) => arg === "--offline"),
          ["--offline"],
        );
      }
    }),
  );

  it.effect("limits discovered thinking defaults to the known active model", () =>
    Effect.gen(function* () {
      const { spawner } = yield* makePiSpawner({
        state: {
          thinkingLevel: "high",
          model: { provider: "test", id: "model" },
        },
        models: [
          { provider: "test", id: "model", reasoning: true },
          { provider: "other", id: "model", reasoning: true },
          { provider: "test", id: "other", reasoning: true },
        ],
      });
      const instance = yield* create().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* instance.snapshot.refresh;
      const snapshot = yield* instance.snapshot.getSnapshot;
      assert.deepEqual(
        snapshot.models.map((model) => [
          model.slug,
          (model.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
            descriptor.type === "select"
              ? descriptor.options.filter((option) => option.isDefault).map((option) => option.id)
              : [],
          ),
        ]),
        [
          ["default", ["high"]],
          ["test/model", ["high"]],
          ["other/model", []],
          ["test/other", []],
        ],
      );
    }),
  );
});

it.layer(layerTest)("PiDriver usage limits", (it) => {
  it.effect("publishes the Go allowances of the key Pi uses", () =>
    Effect.gen(function* () {
      const { spawner } = yield* makePiSpawner();
      const resetsAt = "2026-09-17T12:00:00.000Z";
      const instance = yield* create({}, true, {
        usageAccess: true,
        environment: [
          { name: "PI_CODING_AGENT_DIR", value: "/isolated-pi", sensitive: false },
          { name: "OPENCODE_API_KEY", value: "go-key", sensitive: true },
        ],
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  usage: {
                    rolling: { percent: 5, resetsAt },
                    weekly: { percent: 2, resetsAt },
                    monthly: { percent: 1, resetsAt },
                  },
                }),
              ),
            ),
          ),
        ),
      );
      yield* instance.snapshot.refresh;
      const snapshot = yield* instance.snapshot.getSnapshot;
      assert.deepEqual(
        snapshot.usageLimits?.windows.map((window) => [window.id, window.usedPercent]),
        [
          ["go_rolling", 5],
          ["go_weekly", 2],
          ["go_monthly", 1],
        ],
      );
    }),
  );

  it.effect("publishes the xAI subscription behind Pi's sign-in for xAI models", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const agentDir = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        `${agentDir}/auth.json`,
        JSON.stringify({ xai: { type: "oauth", access: "a", refresh: "r", expires: 0 } }),
      );
      const { spawner, launches } = yield* makePiSpawner({ xaiToken: "pi-xai-token" });
      const requests: Array<{
        readonly url: string;
        readonly authorization: string | undefined;
        readonly tokenAuth: string | undefined;
      }> = [];
      const instance = yield* create({}, true, {
        usageAccess: true,
        environment: [{ name: "PI_CODING_AGENT_DIR", value: agentDir, sensitive: false }],
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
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
      yield* instance.snapshot.refresh;
      const snapshot = yield* instance.snapshot.getSnapshot;
      assert.deepEqual(snapshot.usageLimits?.windows, [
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
      assert.isUndefined(snapshot.usageLimits?.unavailable);
      // The startup check and this refresh each read the subscription.
      assert.isNotEmpty(requests);
      for (const request of requests) {
        assert.deepEqual(request, {
          url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
          authorization: "Bearer pi-xai-token",
          tokenAuth: "xai-grok-cli",
        });
      }
      const tokenLaunch = launches.find(
        (launch) => launch.args[0] === "auth" && launch.args[1] === "print-bearer-token",
      );
      assert.equal(tokenLaunch?.command, "custom-pi");
      assert.equal(tokenLaunch?.options.env?.PI_CODING_AGENT_DIR, agentDir);
      assert.includeMembers(
        [...(tokenLaunch?.args ?? [])],
        ["--provider", "xai", "--min-expiry", "5m"],
      );
    }).pipe(Effect.scoped),
  );
});

it.layer(layerTest)("PiDriver maintenance", (it) => {
  // Arch-style packages ship Pi's standalone release under /usr/lib and launch it from a
  // /usr/bin wrapper script; that build refuses `pi update --self`.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "does not offer `pi update --self` for a package-managed standalone release behind a wrapper",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-pi-package-" });
        const releaseDir = path.join(root, "usr", "lib", "pi-coding-agent");
        const releaseBinary = path.join(releaseDir, "pi");
        yield* fileSystem.makeDirectory(path.join(releaseDir, "export-html"), { recursive: true });
        yield* fileSystem.writeFileString(releaseBinary, "#!/bin/sh\n");
        yield* fileSystem.chmod(releaseBinary, 0o755);
        const wrapper = path.join(root, "usr", "bin", "pi");
        yield* fileSystem.makeDirectory(path.dirname(wrapper), { recursive: true });
        yield* fileSystem.writeFileString(
          wrapper,
          `#!/bin/sh\nexport PI_SKIP_VERSION_CHECK=1\nexec ${releaseBinary} "$@"\n`,
        );
        yield* fileSystem.chmod(wrapper, 0o755);
        const { spawner } = yield* makePiSpawner();
        const instance = yield* create({ binaryPath: wrapper }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );

        const capabilities = yield* instance.snapshot.resolveMaintenance();

        assert.isNull(capabilities.update);
      }).pipe(Effect.scoped),
  );
});
