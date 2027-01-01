// `ctx.log`, `ctx.env` and the redaction of the app's `console.*` (docs/sdk-design.md §3.3, §3.4,
// §9; ADR 0020 D5).
import type { JsonObject } from "../core/types";
import { decodeSecretNames, HITCH_BINDINGS, type LogLevel, parseHitchLine } from "./contract";

type LogMethod = (message: string, fields?: JsonObject) => void;

export interface Logger {
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
}

const REDACTED = "[REDACTED]";
// Shorter values would redact ordinary words, so they are not treated as secrets (D5).
const MIN_SECRET_LENGTH = 6;
const UNSERIALIZABLE = "[unserializable]";
const CIRCULAR = "[Circular]";
// What keeps an app's own line from being read as one of the SDK's.
const APP_LINE_PREFIX = "[app] ";

const CONSOLE_METHODS = ["debug", "log", "info", "warn", "error", "trace", "assert"] as const;
type ConsoleMethodName = (typeof CONSOLE_METHODS)[number];
type ConsoleMethod = (...data: unknown[]) => void;

/**
 * The method each console wrapper of this module replaced. Kept here, not on the wrapper or on
 * `console`, so that no other code can reach an original method or pass one off as such.
 */
const originals = new WeakMap<ConsoleMethod, ConsoleMethod>();
/** What the wrappers redact: the list of the latest request. */
let consoleSecrets: readonly string[] = [];
/** The SDK line being written, only for the length of its write. */
let sdkLine: string | undefined;

/** The Worker env without any `HITCH_*` key, frozen. Not a security boundary (ADR 0020). */
export function buildEnv(env: unknown): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  if (typeof env === "object" && env !== null) {
    for (const key of Object.keys(env)) {
      if (!key.startsWith("HITCH_")) result[key] = (env as Record<string, unknown>)[key];
    }
  }
  return Object.freeze(result);
}

/**
 * A secret that is a URL, as `URL` writes it (a connection string loses its default port and an
 * upper-case host), with and without the trailing slash.
 */
function normalisedForms(secret: string): string[] {
  if (!URL.canParse(secret)) return [];
  const { href } = new URL(secret);
  return [href, href.replace(/\/$/, "")];
}

function longestFirst(values: string[]): string[] {
  return values.sort((a, b) => b.length - a.length);
}

/**
 * The values `ctx.log` redacts, longest first: every non-`HITCH_*` string of 6 or more characters
 * (ADR 0020 D5) and, with `HITCH_SECRET_NAMES` (every deployed app), the non-empty string values
 * of the names it lists, whatever their length (ADR 0023 D6). A value that is a URL is also listed
 * in its normalised forms.
 */
export function secretValues(rawEnv: unknown): string[] {
  const env = (typeof rawEnv === "object" && rawEnv !== null ? rawEnv : {}) as Record<
    string,
    unknown
  >;
  const values = new Set(
    Object.values(buildEnv(env)).filter(
      (v): v is string => typeof v === "string" && v.length >= MIN_SECRET_LENGTH,
    ),
  );
  const declared = env[HITCH_BINDINGS.secretNames];
  if (typeof declared === "string") {
    try {
      for (const name of decodeSecretNames(declared)) {
        const value = env[name];
        if (typeof value === "string" && value.length > 0) values.add(value);
      }
    } catch {
      // An undecodable list leaves the length rule alone: logging never throws.
    }
  }
  for (const value of [...values]) {
    for (const form of normalisedForms(value)) values.add(form);
  }
  return longestFirst([...values]);
}

function redactText(text: string, secrets: readonly string[]): string {
  return secrets.reduce((result, secret) => result.split(secret).join(REDACTED), text);
}

function redactValue(
  value: unknown,
  secrets: readonly string[],
  seen = new Set<object>(),
): unknown {
  if (typeof value === "string") return redactText(value, secrets);
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) throw new TypeError("Circular value");
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets, seen));
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, redactValue(item, secrets, seen)]),
      );
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

/** A URL's text, redacted; in its percent-decoded form when only that one shows a secret. */
function redactUrl(href: string, secrets: readonly string[]): string {
  try {
    const decoded = decodeURIComponent(href);
    const redacted = redactText(decoded, secrets);
    if (redacted !== decoded) return redacted;
  } catch {
    // Not decodable: the text as written is all there is.
  }
  return redactText(href, secrets);
}

/** What stands for a binary value: its bytes are neither walked nor written. */
function binaryPlaceholder(value: object, secrets: readonly string[]): string | undefined {
  if (!ArrayBuffer.isView(value) && !(value instanceof ArrayBuffer)) return undefined;
  const type = Object.prototype.toString.call(value).slice("[object ".length, -1);
  // A typed array counts its elements; an `ArrayBuffer` or a `DataView`, its bytes.
  const size = "length" in value ? value.length : value.byteLength;
  return `[${redactText(type, secrets)}(${size})]`;
}

/** A boxed primitive as its value: copied over its keys, a String spells itself out. */
function unbox(value: object): string | number | boolean | undefined {
  const tag = Object.prototype.toString.call(value);
  if (tag === "[object String]") return String.prototype.valueOf.call(value);
  if (tag === "[object Number]") return Number.prototype.valueOf.call(value);
  if (tag === "[object Boolean]") return Boolean.prototype.valueOf.call(value);
  return undefined;
}

/** One walk over a `console` argument. */
interface Walk {
  secrets: readonly string[];
  /** Each object's copy, so that one reached by many paths is walked once. */
  copies: Map<object, unknown>;
  /** The objects being copied: meeting one of them again is a cycle. */
  open: Set<object>;
}

/** A new `Error` with the redacted contents of `error`, so that its stack is still printed. */
function redactError(error: Error, walk: Walk): Error {
  const copy = new Error();
  const define = (key: string, value: unknown, enumerable: boolean) =>
    Object.defineProperty(copy, key, { value, enumerable, writable: true, configurable: true });
  const standard = new Set(["name", "message", "stack"]);
  if ("cause" in error) standard.add("cause");
  for (const key of standard) define(key, redactArgument(Reflect.get(error, key), walk), false);
  for (const key of Object.keys(error)) {
    if (standard.has(key)) continue;
    const value = redactArgument(Reflect.get(error, key), walk);
    define(redactText(key, walk.secrets), value, true);
  }
  return copy;
}

function redactObject(value: object, walk: Walk): unknown {
  // Before `toJSON`: an `Error` that has one still keeps its stack.
  if (value instanceof Error) return redactError(value, walk);
  // Before `toJSON`, which would write a `Buffer`'s bytes or a `URL` still percent-encoded.
  const placeholder = binaryPlaceholder(value, walk.secrets);
  if (placeholder !== undefined) return placeholder;
  if (value instanceof URL) return redactUrl(value.href, walk.secrets);
  // As `JSON.stringify` does (a `Date`). One that returns itself is walked like any object.
  const toJSON = Reflect.get(value, "toJSON");
  if (typeof toJSON === "function") {
    const json: unknown = toJSON.call(value);
    if (json !== value) return redactArgument(json, walk);
  }
  if (Array.isArray(value)) {
    // Not `value.map`: an array's own `map` or subclass would choose what is written.
    return Array.from({ length: value.length }, (_, i) => redactArgument(value[i], walk));
  }
  const primitive = unbox(value);
  if (primitive !== undefined) return redactArgument(primitive, walk);
  return Object.fromEntries(
    Object.keys(value).map((key) => [
      redactText(key, walk.secrets),
      redactArgument(Reflect.get(value, key), walk),
    ]),
  );
}

/**
 * A redacted copy of one `console` argument. Unlike `redactValue`, whose result becomes JSON, this
 * never throws and lets nothing it can't walk pass through.
 */
function redactArgument(value: unknown, walk: Walk): unknown {
  if (typeof value === "string") return redactText(value, walk.secrets);
  if (typeof value === "symbol") {
    const { description } = value;
    return Symbol(description === undefined ? undefined : redactText(description, walk.secrets));
  }
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return value;
  if (walk.copies.has(value)) return walk.copies.get(value);
  if (walk.open.has(value)) return CIRCULAR;
  walk.open.add(value);
  let copy: unknown;
  try {
    copy = redactObject(value, walk);
  } catch {
    copy = UNSERIALIZABLE;
  }
  walk.open.delete(value);
  walk.copies.set(value, copy);
  return copy;
}

/** One argument of the app's `console` call: redacted, and never a line that passes for the SDK's. */
function appArgument(value: unknown): unknown {
  // A method that chains over a wrapper hands it the SDK's own line, which goes on as it is.
  if (value === sdkLine) return value;
  const redacted = redactArgument(value, {
    secrets: consoleSecrets,
    copies: new Map(),
    open: new Set(),
  });
  return typeof redacted === "string" && parseHitchLine(redacted) !== null
    ? `${APP_LINE_PREFIX}${redacted}`
    : redacted;
}

/**
 * The function stored on `console`. Read from the property's value: some consoles (the one under
 * `@cloudflare/vitest-plugin`) return a new function on every plain read, with no identity.
 */
function currentMethod(name: ConsoleMethodName): ConsoleMethod {
  return Object.getOwnPropertyDescriptor(console, name)?.value ?? console[name];
}

function wrapConsoleMethod(name: ConsoleMethodName): void {
  const original = currentMethod(name);
  if (originals.has(original)) return;
  const wrapper: ConsoleMethod = (...data) => {
    // The first argument of `assert` is its condition, not something it writes.
    const args = data.map((arg, i) => (name === "assert" && i === 0 ? arg : appArgument(arg)));
    try {
      original.apply(console, args);
    } catch {
      // Logging never changes what the app does.
    }
  };
  originals.set(wrapper, original);
  console[name] = wrapper;
}

/**
 * Makes the app's own `console.*` calls redact `secrets`. Called on every request: it wraps any
 * method that isn't one of its wrappers, so one replaced since the last request is covered again.
 * A method that can't be read or assigned stays unwrapped.
 */
export function installConsoleRedaction(secrets: readonly string[]): void {
  consoleSecrets = secrets;
  for (const name of CONSOLE_METHODS) {
    try {
      wrapConsoleMethod(name);
    } catch {
      // The other methods are still wrapped.
    }
  }
}

/**
 * Writes one of the SDK's own lines through the `console` method of `level`, past the console
 * wrapper, so its JSON envelope is never rewritten. A console that throws loses the line: logging
 * never changes what the app does.
 */
export function writeSdkLine(level: LogLevel, text: string): void {
  const outer = sdkLine;
  sdkLine = text;
  try {
    const method = currentMethod(level);
    (originals.get(method) ?? method).call(console, text);
  } catch {
    // Nowhere left to report it.
  } finally {
    sdkLine = outer;
  }
}

/** A logger writing one JSON line per call through the matching `console` method. */
export function createLogger(requestId: string, secrets: readonly string[]): Logger {
  const write =
    (level: LogLevel) =>
    (message: string, fields?: JsonObject): void => {
      const line = (redacted: unknown) =>
        JSON.stringify({
          hitch: 1,
          type: "log",
          requestId,
          level,
          message: redactValue(message, secrets),
          fields: redacted,
        });
      let text: string;
      try {
        text = line(fields === undefined ? undefined : redactValue(fields, secrets));
      } catch {
        // A cycle or a BigInt in the fields: logging never throws.
        text = line(UNSERIALIZABLE);
      }
      writeSdkLine(level, text);
    };
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}
