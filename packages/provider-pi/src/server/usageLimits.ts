import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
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

import { piAgentDir, piHome } from "./usage.ts";

const AuthFile = Schema.Struct({ "opencode-go": Schema.optionalKey(Schema.Unknown) });
const ApiKeyAuth = Schema.Struct({ type: Schema.Literal("api_key"), key: Schema.String });
const decodeAuthFile = Schema.decodeEffect(Schema.fromJsonString(AuthFile));
const decodeApiKeyAuth = Schema.decodeUnknownOption(ApiKeyAuth);
const UsageWindow = Schema.Struct({
  percent: Schema.Finite,
  resetsAt: Schema.DateTimeUtcFromString,
});
const UsageResponse = Schema.Struct({
  usage: Schema.Struct({ rolling: UsageWindow, weekly: UsageWindow, monthly: UsageWindow }),
});

// One Pi instance runs the models of every provider Pi holds credentials for. Unscoped windows
// would mark them all exhausted whenever Go runs out, so these count against Go models only.
const GO_PROVIDER_IDS = ["opencode-go"];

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
