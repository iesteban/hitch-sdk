// `ctx.log` and `ctx.env` (docs/sdk-design.md §3.3, §3.4, §9; ADR 0020 D5).
import type { JsonObject } from "../core/types";
import { decodeSecretNames, HITCH_BINDINGS, type LogLevel } from "./contract";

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
/** A console wrapper carries the method it replaced under this key. */
const ORIGINAL: unique symbol = Symbol("hitch.console.original");
type ConsoleMethod = ((...data: unknown[]) => void) & { [ORIGINAL]?: (...data: unknown[]) => void };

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

function longestFirst(values: string[]): string[] {
  return values.sort((a, b) => b.length - a.length);
}

/**
 * The values `ctx.log` redacts, longest first: every non-`HITCH_*` string of 6 or more characters
 * (ADR 0020 D5) and, with `HITCH_SECRET_NAMES` (every deployed app), the non-empty string values
 * of the names it lists, whatever their length (ADR 0023 D6).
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
  return longestFirst([...values]);
}

function redactValue(
  value: unknown,
  secrets: readonly string[],
  seen = new Set<object>(),
): unknown {
  if (typeof value === "string") {
    return secrets.reduce((text, secret) => text.split(secret).join(REDACTED), value);
  }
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

/**
 * Writes one of the SDK's own lines through the `console` method of `level`, past any console
 * wrapper, so its JSON envelope is never rewritten. A console that throws loses the line: logging
 * never changes what the app does.
 */
export function writeSdkLine(level: LogLevel, text: string): void {
  try {
    const method: ConsoleMethod = console[level];
    (method[ORIGINAL] ?? method).call(console, text);
  } catch {
    // Nowhere left to report it.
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
