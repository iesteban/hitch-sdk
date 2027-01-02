// The platform contract (docs/sdk-design.md §5.1, §7). Imported by platform code too (ADR 0013), so it
// stays free of Workers and DOM globals.
import type { JsonValue } from "../core/types";

/** Name of the build-provided virtual module that default-exports the {@link AssetMap}. */
export const ASSET_MAP_MODULE = "virtual:hitch/assets";

/**
 * What the build produces for each widget: one self-contained HTML document with its JS and CSS
 * inlined (ADR 0014). There is no shell and no CDN.
 */
export type AssetMap = {
  buildId: string;
  widgets: Record<string, { html: string }>;
};

/**
 * The widget name rule: widget names go into `ui://` URIs, so they are URI-safe, 1-128 characters
 * of A-Z a-z 0-9 _ - and ".". The server and `hitch build` both enforce it.
 */
export const WIDGET_NAME_RULE = /^[A-Za-z0-9_.-]{1,128}$/;

/** Whether `value` is a valid widget name ({@link WIDGET_NAME_RULE}). */
export function isWidgetName(value: unknown): value is string {
  return typeof value === "string" && WIDGET_NAME_RULE.test(value);
}

/** The refusal message of the widget name check, shared by `createApp` and `hitch build`. */
export const WIDGET_NAME_MESSAGES = {
  /** `where` follows the name, for example `in app "lingo"` or `(src/server.ts:12)`. */
  invalid: (name: unknown, where?: string) =>
    `Invalid widget name ${JSON.stringify(name)}${where ? ` ${where}` : ""}: a widget name must be 1-128 characters of A-Z, a-z, 0-9, "_", "-" and ".". Rename the widget.`,
} as const;

/** The only `ctx.props.hitch` contract version this SDK understands (docs/sdk-design.md §7, ADR 0010). */
export const SUPPORTED_CONTRACT_VERSION = 1;

/** Which store a capability call addresses; the gateway binds the app and user itself (ADR 0020). */
export type StorageSpace = "user" | "app";

export type StorageListOptions = {
  prefix?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
};

/** A value the storage capability carries: JSON. */
export type StorageValue =
  | string
  | number
  | boolean
  | null
  | StorageValue[]
  | { [key: string]: StorageValue };

/** Storage limits the gateway enforces and the development store mirrors (docs/sdk-design.md §3.2, ADR 0020). */
export const STORAGE_LIMITS = {
  maxKeyBytes: 512,
  maxValueBytes: 131072,
  maxListLimit: 1000,
} as const;

const KEY_ERROR = `Store keys must be strings of 1 to ${STORAGE_LIMITS.maxKeyBytes} bytes (UTF-8)`;
const VALUE_ERROR = `Store values must be JSON-serialisable and at most ${STORAGE_LIMITS.maxValueBytes} bytes`;
const LIMIT_ERROR = `Store list limit must be an integer from 1 to ${STORAGE_LIMITS.maxListLimit}`;

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/** The refusal messages of the storage checks, shared by the gateway and the development store. */
export const STORAGE_MESSAGES = {
  key: KEY_ERROR,
  value: VALUE_ERROR,
  listLimit: LIMIT_ERROR,
  listPrefix: `Store list prefix must be a string of at most ${STORAGE_LIMITS.maxKeyBytes} bytes (UTF-8)`,
  listCursor: `Store list cursor must be a string of at most ${STORAGE_LIMITS.maxKeyBytes} bytes (UTF-8)`,
  quota: "Storage limit reached for this app",
} as const;

/**
 * The `name` of the error the gateway's storage rejects a write with when storage is full, for the
 * account or for one user. An RPC error keeps only `name` and `message`, so the SDK matches on it.
 */
export const STORAGE_QUOTA_ERROR_NAME = "StorageQuotaExceededError";

/** Throws unless a `list` `prefix` or `cursor`, when present, is a string of at most `maxKeyBytes`. */
export function checkStorageListString(
  name: "prefix" | "cursor",
  value: unknown,
): asserts value is string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string" || utf8Length(value) > STORAGE_LIMITS.maxKeyBytes) {
    throw new TypeError(
      name === "prefix" ? STORAGE_MESSAGES.listPrefix : STORAGE_MESSAGES.listCursor,
    );
  }
}

/** Throws unless `key` is a string of 1 to `maxKeyBytes` UTF-8 bytes. */
export function checkStorageKey(key: unknown): asserts key is string {
  if (typeof key !== "string" || key === "" || utf8Length(key) > STORAGE_LIMITS.maxKeyBytes) {
    throw new TypeError(KEY_ERROR);
  }
}

/** Serialises `value` as JSON, throwing unless it is JSON within `maxValueBytes`. */
export function serializeStorageValue(value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new TypeError(VALUE_ERROR);
  }
  if (json === undefined || utf8Length(json) > STORAGE_LIMITS.maxValueBytes) {
    throw new TypeError(VALUE_ERROR);
  }
  return json;
}

/** The page size for `list`: `maxListLimit` when absent; throws unless an integer in range. */
export function storageListLimit(limit: unknown): number {
  if (limit === undefined) return STORAGE_LIMITS.maxListLimit;
  if (
    !Number.isInteger(limit) ||
    (limit as number) < 1 ||
    (limit as number) > STORAGE_LIMITS.maxListLimit
  ) {
    throw new RangeError(LIMIT_ERROR);
  }
  return limit as number;
}

/** The per-request storage capability the gateway mints (docs/sdk-design.md §8, ADR 0020). */
export interface HitchStorageCapability {
  get(space: StorageSpace, key: string): Promise<StorageValue | undefined>;
  set(space: StorageSpace, key: string, value: StorageValue): Promise<void>;
  delete(space: StorageSpace, key: string): Promise<boolean>;
  list(
    space: StorageSpace,
    options?: StorageListOptions,
  ): Promise<{ keys: string[]; cursor?: string }>;
}

/** What the gateway passes as `ctx.props.hitch` on every request (docs/sdk-design.md §7). */
export interface HitchProps {
  version: number;
  requestId: string;
  /** Only with `"auth": "hitch"`; exposed as `ctx.user`. */
  userId?: string;
  /** Bound to this request's app and user; becomes `ctx.user.store` and `ctx.app.store`. */
  storage?: HitchStorageCapability;
}

const APP_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Whether `name` is a valid app name: a lowercase DNS label of 1-63 characters of a-z, 0-9 and
 * "-", not starting or ending with "-", and without "--" as its third and fourth characters
 * (which rejects `xn--`; ADR 0024 D5).
 */
export function isAppName(name: unknown): name is string {
  return typeof name === "string" && APP_NAME_PATTERN.test(name) && name.slice(2, 4) !== "--";
}

/** The refusal messages of the app name checks, shared by the CLI, the platform and `createApp`. */
export const APP_NAME_MESSAGES = {
  invalid: (name: unknown) =>
    `Invalid app name ${JSON.stringify(name)}: an app name must be a lowercase DNS label, 1-63 characters of a-z, 0-9 and "-", not starting or ending with "-" and without "--" as its third and fourth characters. Rename it in hitch.json and createApp.`,
  reserved: (name: string) =>
    `The name ${JSON.stringify(name)} is reserved by Hitch. Choose another "name" in hitch.json and createApp.`,
} as const;

/** Throws a `TypeError` in plain language unless `name` satisfies {@link isAppName}. */
export function checkAppName(name: unknown): asserts name is string {
  if (!isAppName(name)) throw new TypeError(APP_NAME_MESSAGES.invalid(name));
}

/** Labels Hitch keeps for itself; valid names, but never registered to an app (ADR 0024 D5). */
export const RESERVED_APP_NAMES: readonly string[] = [
  "app",
  "auth",
  "www",
  "api",
  "api-staging",
  "admin",
  "docs",
  "status",
  "mail",
  "email",
  "dashboard",
  "help",
  "support",
  "blog",
  "hitch",
  "staging",
  "cdn",
  "static",
  "login",
  "account",
  "billing",
  "mcp",
  "oauth",
  "sso",
  "id",
  "accounts",
  "signin",
  "signup",
  "register",
  "logout",
  "apps",
  "marketplace",
  "console",
  "portal",
  "dev",
  "preview",
  "prod",
  "production",
  "test",
  "sandbox",
  "autodiscover",
  "autoconfig",
  "wpad",
  "isatap",
  "smtp",
  "imap",
  "pop",
  "webmail",
  "mx",
  "ns1",
  "ns2",
  "security",
  "abuse",
  "legal",
  "privacy",
  "terms",
  "pricing",
  "assets",
  "media",
  "files",
  "gateway",
  "connect",
];

/** Whether `name` is one of {@link RESERVED_APP_NAMES}. */
export function isReservedAppName(name: string): boolean {
  return RESERVED_APP_NAMES.includes(name);
}

/** Throws a `TypeError` unless `value` is a valid, unreserved name. Local development skips this. */
export function checkRegistrableAppName(value: unknown): asserts value is string {
  checkAppName(value);
  if (isReservedAppName(value)) throw new TypeError(APP_NAME_MESSAGES.reserved(value));
}

const APP_ID_PATTERN = /^[a-z0-9]{1,32}$/;

/** Whether `id` is an app ID: 1-32 characters of a-z and 0-9, never `:` or `.` (ADR 0024 D2). */
export function isAppId(id: unknown): id is string {
  return typeof id === "string" && APP_ID_PATTERN.test(id);
}

/** The bindings the deploy API sets on every upload (ADR 0023 D5, D6). */
export const HITCH_BINDINGS = {
  appId: "HITCH_APP_ID",
  appName: "HITCH_APP_NAME",
  environment: "HITCH_ENVIRONMENT",
  secretNames: "HITCH_SECRET_NAMES",
} as const;

/** The compatibility date of every upload; Hitch fixes it (ADR 0023 D11). */
export const COMPATIBILITY_DATE = "2026-10-01";

/** The compatibility flags of every upload (ADR 0023 D11). */
export const COMPATIBILITY_FLAGS: readonly string[] = ["global_fetch_strictly_public"];

/**
 * The `HITCH_SECRET_NAMES` value, as a JSON array: the secret names this deploy declares, plus any
 * secret the Worker still holds from an earlier deploy.
 */
export function encodeSecretNames(names: readonly string[]): string {
  return JSON.stringify(names);
}

/** Reads a {@link encodeSecretNames} value; throws a `TypeError` for anything else. */
export function decodeSecretNames(value: string): string[] {
  const message = "HITCH_SECRET_NAMES must be a JSON array of secret names.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new TypeError(message);
  }
  if (!Array.isArray(parsed) || !parsed.every((name) => typeof name === "string")) {
    throw new TypeError(message);
  }
  return parsed;
}

/** The levels of a `ctx.log` line, each named like the `console` method that writes it. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** How a tool call ended: a result, a `ToolError`, the storage quota, or any other failure. */
export const TOOL_CALL_STATUSES = ["ok", "tool_error", "quota", "error"] as const;
export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number];

/** The line the SDK writes for a `ctx.log` call. */
export type LogLine = {
  hitch: 1;
  type: "log";
  requestId: string;
  level: LogLevel;
  message: string;
  fields?: JsonValue;
};

/**
 * The line the SDK writes for each tool call that reaches its handler: never arguments or results.
 * The app can write the same JSON itself, so `requestId` and `userId` in a parsed line are claims by
 * the app, never identity.
 */
export type ToolCallLine = {
  hitch: 1;
  type: "tool_call";
  requestId: string;
  tool: string;
  durationMs: number;
  status: ToolCallStatus;
  /** Absent when the app has no `ctx.user`. */
  userId?: string;
};

/** A line the SDK writes to the console: a `ctx.log` call or a tool call. */
export type HitchLogLine = LogLine | ToolCallLine;

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);

/**
 * Reads one console string as a line of the SDK; null for anything else. The line returned holds
 * only the keys its type declares. It checks the shape, not the author: an app can write the same
 * JSON itself.
 */
export function parseHitchLine(text: string): HitchLogLine | null {
  let line: unknown;
  try {
    line = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof line !== "object" || line === null) return null;
  const { hitch, type, requestId, level, message, fields, tool, durationMs, status, userId } =
    line as Record<string, unknown>;
  if (hitch !== 1 || typeof requestId !== "string") return null;
  if (type === "log") {
    if (!isOneOf(LOG_LEVELS, level) || typeof message !== "string") return null;
    return {
      hitch,
      type,
      requestId,
      level,
      message,
      // Parsed from JSON, so any value present is a JSON value.
      ...(fields !== undefined && { fields: fields as JsonValue }),
    };
  }
  if (
    type !== "tool_call" ||
    typeof tool !== "string" ||
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs < 0 ||
    !isOneOf(TOOL_CALL_STATUSES, status) ||
    (userId !== undefined && typeof userId !== "string")
  ) {
    return null;
  }
  return {
    hitch,
    type,
    requestId,
    tool,
    durationMs,
    status,
    ...(userId !== undefined && { userId }),
  };
}
