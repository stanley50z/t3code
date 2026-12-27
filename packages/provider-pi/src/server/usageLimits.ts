import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import {
  AUTH_PROBE_TIMEOUT_MS,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";

import type { PiSettings } from "../settings.ts";
import { piAgentDir, piHome } from "./usage.ts";

const AuthFile = Schema.Struct({
  "opencode-go": Schema.optionalKey(Schema.Unknown),
  xai: Schema.optionalKey(Schema.Unknown),
});
const ApiKeyAuth = Schema.Struct({ type: Schema.Literal("api_key"), key: Schema.String });
const OAuthAuth = Schema.Struct({ type: Schema.Literal("oauth") });
const decodeAuthFile = Schema.decodeEffect(Schema.fromJsonString(AuthFile));
const decodeApiKeyAuth = Schema.decodeUnknownOption(ApiKeyAuth);
const decodeOAuthAuth = Schema.decodeUnknownOption(OAuthAuth);
const UsageWindow = Schema.Struct({
  percent: Schema.Finite,
  resetsAt: Schema.DateTimeUtcFromString,
});
const UsageResponse = Schema.Struct({
  usage: Schema.Struct({ rolling: UsageWindow, weekly: UsageWindow, monthly: UsageWindow }),
});
const XaiUsageResponse = Schema.Struct({
  config: Schema.optional(
    Schema.Struct({
      creditUsagePercent: Schema.optional(Schema.Number),
      currentPeriod: Schema.optional(
        Schema.Struct({
          type: Schema.optional(Schema.String),
          start: Schema.optional(Schema.Unknown),
          end: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
});

const XAI_USAGE_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
// Match the Grok CLI request used by the existing CLIProxyAPI xAI reader.
const XAI_CLI_VERSION = "1.0.77";
const XAI_NO_OAUTH_TOKEN = "not configured with an OAuth bearer token";

// One Pi instance runs the models of every provider Pi holds credentials for. Unscoped windows
// would mark them all exhausted whenever Go runs out, so these count against Go models only.
const GO_PROVIDER_IDS = ["opencode-go"];
const XAI_PROVIDER_IDS = ["xai"];

/**
 * OpenCode Go allowances for the Go key Pi itself uses, read only once usage access is allowed.
 * Undefined leaves the instance without usage limits, as Pi reports none of its own.
 */
export const readPiOpenCodeGoUsageLimits = Effect.fn("readPiOpenCodeGoUsageLimits")(
  function* (input: {
    readonly enabled: boolean;
    readonly environment: NodeJS.ProcessEnv;
    readonly usageAccess: Effect.Effect<boolean>;
  }) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const failed = (message: string) =>
      makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message });
    if (!input.enabled) return undefined;
    if (!(yield* input.usageAccess))
      return { checkedAt, windows: [], needsUsageAccess: true as const };

    return yield* Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const env = input.environment;
      const home = piHome(env, yield* HostProcess.HomeDirectory, yield* HostProcess.Platform);
      const contents = yield* fs
        .readFileString(path.join(piAgentDir(path, env, home), "auth.json"))
        .pipe(
          Effect.catchTags({
            PlatformError: (error) =>
              error.reason._tag === "NotFound" ? Effect.succeed("{}") : Effect.fail(error),
          }),
        );
      const auth = yield* decodeAuthFile(contents);
      const stored = decodeApiKeyAuth(auth["opencode-go"]);
      // Pi resolves a stored key before the environment's.
      const apiKey = (Option.isSome(stored) ? stored.value.key : env.OPENCODE_API_KEY)?.trim();
      if (!apiKey) return undefined;

      const client = yield* HttpClient.HttpClient;
      const response = yield* client.execute(
        HttpClientRequest.get("https://opencode.ai/zen/go/v1/usage").pipe(
          HttpClientRequest.bearerToken(apiKey),
        ),
      );
      // A valid Zen key can exist without a Go subscription.
      if (response.status === 403) return undefined;
      if (response.status < 200 || response.status >= 300)
        return failed(
          `OpenCode Go usage request failed (HTTP ${response.status}).${
            response.status === 401 ? " Check the OpenCode Go API key." : ""
          }`,
        );
      const decoded = yield* HttpClientResponse.schemaBodyJson(UsageResponse)(response).pipe(
        Effect.option,
      );
      if (Option.isNone(decoded))
        return failed("T3 Code could not read the OpenCode Go usage response.");
      const { usage } = decoded.value;
      const windows: ServerProviderUsageWindow[] = [
        {
          id: "go_rolling",
          kind: "session",
          label: "Go session",
          windowDurationMins: 5 * 60,
          usedPercent: clampPercent(usage.rolling.percent),
          resetsAt: DateTime.formatIso(usage.rolling.resetsAt),
          providerIds: GO_PROVIDER_IDS,
        },
        {
          id: "go_weekly",
          kind: "weekly",
          label: "Go weekly",
          windowDurationMins: 7 * 24 * 60,
          usedPercent: clampPercent(usage.weekly.percent),
          resetsAt: DateTime.formatIso(usage.weekly.resetsAt),
          providerIds: GO_PROVIDER_IDS,
        },
        {
          id: "go_monthly",
          kind: "monthly",
          label: "Go monthly",
          usedPercent: clampPercent(usage.monthly.percent),
          resetsAt: DateTime.formatIso(usage.monthly.resetsAt),
          providerIds: GO_PROVIDER_IDS,
        },
      ];
      const digest = yield* Digest.Digest;
      // Unkeyed hashes match across environments; random Go keys resist offline guessing.
      const credentialFingerprint = yield* digest
        .digest(Digest.sha256, new TextEncoder().encode(`opencode-go\0${apiKey}`))
        .pipe(Effect.map(Hex.encode), Effect.orDie);
      return {
        ...makeUsageLimits({ checkedAt, windows }),
        credentialFingerprint,
      };
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.catch((error) =>
        Effect.succeed(
          failed(
            Cause.isTimeoutError(error)
              ? "The OpenCode Go usage check timed out after 5 seconds."
              : error._tag === "HttpClientError"
                ? "Could not reach OpenCode Go to read usage."
                : "Could not read Pi credentials (auth.json).",
          ),
        ),
      ),
    );
  },
);

function xaiUsageResponseToLimits(response: typeof XaiUsageResponse.Type, checkedAt: string) {
  const config = response.config;
  const period = config?.currentPeriod;
  const periodType = period?.type?.replace(/^USAGE_PERIOD_TYPE_/, "");
  const kind = periodType === "WEEKLY" ? "weekly" : periodType === "MONTHLY" ? "monthly" : "other";
  const startMs = typeof period?.start === "string" ? Date.parse(period.start) : NaN;
  const endMs = period?.end === undefined ? NaN : Date.parse(period.end);
  let usedPercent = config?.creditUsagePercent;
  if (
    usedPercent === undefined &&
    (kind === "weekly" || kind === "monthly") &&
    Number.isFinite(startMs) &&
    startMs < endMs
  ) {
    // xAI omits a zero percentage while retaining the complete subscription period.
    usedPercent = 0;
  }
  if (usedPercent === undefined || !Number.isFinite(usedPercent)) {
    return makeUsageLimits({ checkedAt, windows: [] });
  }
  const reset = period?.end ? DateTime.make(period.end) : Option.none();
  const durationMins = Math.round((endMs - startMs) / 60_000);
  const label =
    kind === "weekly" ? "xAI weekly" : kind === "monthly" ? "xAI monthly" : "xAI subscription";
  return makeUsageLimits({
    checkedAt,
    windows: [
      {
        id: "xai_subscription",
        kind,
        label,
        usedPercent: clampPercent(usedPercent),
        providerIds: XAI_PROVIDER_IDS,
        ...(Option.isSome(reset) ? { resetsAt: DateTime.formatIso(reset.value) } : {}),
        ...(Number.isFinite(durationMins) && durationMins > 0
          ? { windowDurationMins: durationMins }
          : {}),
      },
    ],
  });
}

/**
 * xAI subscription usage for Pi's xAI sign-in. Pi refreshes the OAuth token under its own lock
 * via `pi auth print-bearer-token`; T3 never rotates Pi's credentials. Undefined means Pi has no
 * xAI subscription sign-in (API keys and missing logins report no limits).
 */
export const readPiXaiUsageLimits = Effect.fn("readPiXaiUsageLimits")(function* (input: {
  readonly enabled: boolean;
  readonly settings: Pick<PiSettings, "binaryPath">;
  readonly environment: NodeJS.ProcessEnv;
  readonly usageAccess: Effect.Effect<boolean>;
}) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const failed = (message: string) =>
    makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message });
  if (!input.enabled) return undefined;
  if (!(yield* input.usageAccess))
    return { checkedAt, windows: [], needsUsageAccess: true as const };

  return yield* Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const env = input.environment;
    const home = piHome(env, yield* HostProcess.HomeDirectory, yield* HostProcess.Platform);
    const contents = yield* fs
      .readFileString(path.join(piAgentDir(path, env, home), "auth.json"))
      .pipe(
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound" ? Effect.succeed("{}") : Effect.fail(error),
        }),
      );
    const auth = yield* decodeAuthFile(contents);
    if (Option.isNone(decodeOAuthAuth(auth.xai))) return undefined;

    const command = input.settings.binaryPath || "pi";
    const probeEnv = providerProbeEnvironment(env);
    const tokenOutput = yield* resolveSpawnCommand(
      command,
      ["auth", "print-bearer-token", "--provider", "xai", "--min-expiry", "5m"],
      { env: probeEnv },
    ).pipe(
      Effect.flatMap((spawnCommand) =>
        spawnAndCollect(
          command,
          ChildProcess.make(spawnCommand.command, spawnCommand.args, {
            env: probeEnv,
            shell: spawnCommand.shell,
          }),
        ),
      ),
      Effect.timeout(resolveProviderProbeTimeoutMs("pi", AUTH_PROBE_TIMEOUT_MS, env)),
      Effect.option,
      Effect.map(Option.getOrUndefined),
    );
    if (tokenOutput === undefined) return failed("Pi timed out while reading its xAI sign-in.");
    if (tokenOutput.stderr.includes(XAI_NO_OAUTH_TOKEN)) return undefined;
    const token = tokenOutput.code === 0 ? tokenOutput.stdout.trim() : "";
    if (!token) return failed("Pi could not read its xAI sign-in. Run `pi` and sign in again.");

    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        HttpClientRequest.get(XAI_USAGE_URL).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setHeaders({
            Accept: "application/json",
            "x-xai-token-auth": "xai-grok-cli",
            "x-grok-client-version": XAI_CLI_VERSION,
            "User-Agent": `grok-cli/${XAI_CLI_VERSION}`,
          }),
        ),
      )
      .pipe(Effect.timeout("5 seconds"));
    if (response.status === 401 || response.status === 403)
      return failed(
        `xAI usage request failed (HTTP ${response.status}). Sign in with \`pi\` again.`,
      );
    if (response.status < 200 || response.status >= 300)
      return failed(`xAI usage request failed (HTTP ${response.status}).`);
    const decoded = yield* HttpClientResponse.schemaBodyJson(XaiUsageResponse)(response).pipe(
      Effect.option,
    );
    if (Option.isNone(decoded)) return failed("T3 Code could not read the xAI usage response.");
    return xaiUsageResponseToLimits(decoded.value, checkedAt);
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        failed(
          Cause.isTimeoutError(error)
            ? "The xAI usage check timed out after 5 seconds."
            : error._tag === "HttpClientError"
              ? "Could not reach xAI to read usage."
              : "Could not read Pi's xAI credentials.",
        ),
      ),
    ),
  );
});

export function combinePiUsageLimits(
  readings: ReadonlyArray<ServerProviderUsageLimits | undefined>,
): ServerProviderUsageLimits | undefined {
  const present = readings.filter(
    (limits): limits is ServerProviderUsageLimits => limits !== undefined,
  );
  if (present.length === 0) return undefined;
  const access = present.find((limits) => limits.needsUsageAccess);
  if (access) return access;
  const windows = present.flatMap((limits) => limits.windows);
  const failed = present.find((limits) => limits.unavailable?.reason === "probeFailed");
  if (windows.length === 0 && failed) return failed;
  const checkedAt = present.reduce(
    (latest, limits) =>
      Date.parse(limits.checkedAt) > Date.parse(latest) ? limits.checkedAt : latest,
    present[0]!.checkedAt,
  );
  const credentialFingerprint = present.find(
    (limits) => limits.credentialFingerprint,
  )?.credentialFingerprint;
  return {
    ...makeUsageLimits({ checkedAt, windows }),
    ...(credentialFingerprint ? { credentialFingerprint } : {}),
  };
}
