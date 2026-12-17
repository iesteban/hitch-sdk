// Builds `ctx` for one request from the gateway contract (docs/sdk-design.md §7, ADR 0010).
import type { ExecutionContextLike } from "../core/types";
import {
  type HitchProps,
  type HitchStorageCapability,
  SUPPORTED_CONTRACT_VERSION,
} from "./contract";
import { buildEnv, createLogger, secretValues } from "./log";
import type { Store } from "./store";
import { createMemoryStorage, createStore, unavailableStorage } from "./store";
import type { Context } from "./tool";

export type RequestContextResult =
  | { ok: true; ctx: Context }
  | { ok: false; status: 500; message: string };

/** Development: `HITCH_ENVIRONMENT` unset or `development` (docs/sdk-design.md §11). */
export function isDevelopment(env: unknown): boolean {
  const environment = (env as { HITCH_ENVIRONMENT?: unknown } | null | undefined)
    ?.HITCH_ENVIRONMENT;
  return environment === undefined || environment === "development";
}

/** True when this request is a development one: no `props.hitch` and a development environment. */
export function isDevelopmentRequest(
  env: unknown,
  executionContext: ExecutionContextLike,
): boolean {
  return readHitchProps(executionContext.props) === undefined && isDevelopment(env);
}

/** Returns `props.hitch`, or undefined when it is absent or null. */
function readHitchProps(props: unknown): unknown {
  if (typeof props !== "object" || props === null) return undefined;
  return (props as { hitch?: unknown }).hitch ?? undefined;
}

/** The development user: there is no gateway to identify one (docs/sdk-design.md §11). */
const DEV_USER_ID = "dev-user";

// Request IDs end up in error messages and log lines, so they are bounded.
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;

// The capability is an RPC stub: an object or, depending on the runtime, a function-backed proxy.
function isStorageOrAbsent(storage: unknown): boolean {
  return (
    storage === undefined ||
    (storage !== null && (typeof storage === "object" || typeof storage === "function"))
  );
}

/** `ctx` members that depend only on a storage capability; `userId` decides `ctx.user`. */
function contextFor(
  requestId: string,
  userId: string | undefined,
  storage: HitchStorageCapability,
  rawEnv: unknown,
): Context {
  const env = buildEnv(rawEnv);
  const log = createLogger(requestId, secretValues(rawEnv));
  const app = { store: createStore(storage, "app") };
  if (userId === undefined) return { requestId, app, env, log };
  // `store` serialises to nothing (see createStore), so `JSON.stringify(ctx.user)` yields `{ id }`.
  const user: { id: string; store: Store } = { id: userId, store: createStore(storage, "user") };
  return { requestId, app, user, env, log };
}

function isHitchProps(value: unknown): value is HitchProps {
  if (typeof value !== "object" || value === null) return false;
  const { requestId, userId } = value as Record<string, unknown>;
  return (
    typeof requestId === "string" &&
    REQUEST_ID.test(requestId) &&
    (userId === undefined || (typeof userId === "string" && userId !== "")) &&
    isStorageOrAbsent((value as Record<string, unknown>).storage)
  );
}

/**
 * Reads `executionContext.props.hitch`. Outside development a missing or unsupported contract is a
 * configuration error, never a reason to fall back. `hitch-*` headers are never read.
 */
export function resolveContext(
  env: unknown,
  executionContext: ExecutionContextLike,
  devStorage: HitchStorageCapability = createMemoryStorage(),
): RequestContextResult {
  const hitch = readHitchProps(executionContext.props);

  if (hitch === undefined) {
    if (isDevelopmentRequest(env, executionContext)) {
      return {
        ok: true,
        ctx: contextFor(`r_${crypto.randomUUID()}`, DEV_USER_ID, devStorage, env),
      };
    }
    return {
      ok: false,
      status: 500,
      message: "Hitch configuration error: this app must run behind the Hitch gateway.",
    };
  }

  if (typeof hitch !== "object") {
    return {
      ok: false,
      status: 500,
      message: "Hitch configuration error: ctx.props.hitch is malformed.",
    };
  }
  const version = (hitch as { version?: unknown }).version;
  if (version !== SUPPORTED_CONTRACT_VERSION) {
    return {
      ok: false,
      status: 500,
      message: `Unsupported Hitch gateway contract version ${String(version)}; this SDK supports version ${SUPPORTED_CONTRACT_VERSION}.`,
    };
  }
  if (!isHitchProps(hitch)) {
    return {
      ok: false,
      status: 500,
      message: "Hitch configuration error: ctx.props.hitch is malformed.",
    };
  }
  return {
    ok: true,
    ctx: contextFor(hitch.requestId, hitch.userId, hitch.storage ?? unavailableStorage, env),
  };
}
