import type { z } from "zod";
import {
  type ApiEndpoint,
  type ApiPathArgs,
  apiErrorSchema,
  apiPath,
} from "../server/contract-api";
import { DEFAULT_API_URL, resolveApiUrl } from "./api-url";
import { readStoredToken, tokenSchema } from "./credentials";
import { CliError } from "./errors";
import { sdkVersion } from "./sdk-version";

/** What {@link callApi} needs from the CLI's io. */
export type ApiIo = {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  stderr: { write(text: string): unknown };
};

/** The API refused the token (`401 unauthorized`); `hitch logout` treats it as already signed out. */
export class UnauthorizedError extends CliError {}

export type CallOptions<P extends string, S extends z.ZodType | undefined> = {
  /** Parses a 2xx body; without it the body is ignored. */
  schema?: S;
  /** How long the request may take, headers and body included; 30 s by default. */
  timeoutMs?: number;
  /** The message when the request times out, given the API URL; default: "Couldn't reach". */
  timeoutMessage?: (apiUrl: string) => string;
  /** Values an error message must not show (the token is always hidden); each prints as its label. */
  redact?: readonly { value: string; label: string }[];
} & (
  | {
      /** Sent as the JSON body. */
      json?: unknown;
      form?: never;
    }
  | {
      /** Sent as the multipart body; `fetch` sets the content type and boundary. */
      form?: FormData;
      json?: never;
    }
) &
  (ApiPathArgs<P> extends [unknown, ...unknown[]]
    ? { params: ApiPathArgs<P>[0] }
    : { params?: ApiPathArgs<P>[0] });

/** The options argument: required exactly when the endpoint's path has `:params`. */
type CallArgs<P extends string, S extends z.ZodType | undefined> =
  ApiPathArgs<P> extends [unknown, ...unknown[]]
    ? [options: CallOptions<P, S>]
    : [options?: CallOptions<P, S>];

/** The largest response body read; a longer one is treated as not understood. */
const MAX_BODY_BYTES = 64 * 1024;

/** How long one API request may take by default. */
const DEFAULT_TIMEOUT_MS = 30_000;

// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the very set being removed.
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/** `text` without C0 and C1 control characters except the newline: it must not drive the terminal. */
export function stripControlCharacters(text: string): string {
  return text.replace(CONTROL_CHARACTERS, "");
}

/** The body parsed as JSON; `undefined` when it isn't JSON or is longer than the cap. */
async function readJson(response: Response): Promise<unknown> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

/** The token for this call and where it came from, or a {@link CliError} saying to log in. */
export function findToken(env: ApiIo["env"], apiUrl: string): { token: string; fromEnv: boolean } {
  if (env.HITCH_TOKEN) {
    if (!tokenSchema.safeParse(env.HITCH_TOKEN).success) {
      throw new CliError(
        "HITCH_TOKEN must be printable ASCII without spaces. Check the value of HITCH_TOKEN.",
      );
    }
    return { token: env.HITCH_TOKEN, fromEnv: true };
  }
  const stored = readStoredToken(env, apiUrl);
  if (stored === undefined) {
    throw new CliError(`You are not signed in to ${apiUrl}. Run "hitch login".`);
  }
  return { token: stored, fromEnv: false };
}

/**
 * Calls one deploy API endpoint: `apiUrl + apiPath(...)`, bearer token, redirects never followed.
 * Resolves with the schema-parsed body of a 2xx; every failure is a {@link CliError} that never
 * contains the token.
 */
export async function callApi<P extends string, S extends z.ZodType | undefined = undefined>(
  io: ApiIo,
  endpoint: {
    readonly method: ApiEndpoint["method"];
    readonly path: P;
    readonly signedIn?: boolean;
  },
  ...args: CallArgs<P, S>
): Promise<S extends z.ZodType ? z.output<S> : undefined> {
  // The public signature checks the options per endpoint; inside, they are the loose shape.
  const options = (args[0] ?? {}) as {
    params?: Readonly<Record<string, string>>;
    json?: unknown;
    form?: FormData;
    schema?: z.ZodType;
    timeoutMs?: number;
    timeoutMessage?: (apiUrl: string) => string;
    redact?: readonly { value: string; label: string }[];
  };
  const apiUrl = resolveApiUrl(io.env);
  let path: string;
  try {
    path = apiPath<string>(endpoint, options.params ?? {});
  } catch (error) {
    if (error instanceof TypeError) throw new CliError(error.message);
    throw error;
  }
  // An endpoint without `signedIn: false` is signed, so a hand-made one fails safe.
  const signed = endpoint.signedIn === false ? undefined : findToken(io.env, apiUrl);
  if (signed?.fromEnv && apiUrl !== DEFAULT_API_URL) {
    io.stderr.write(`Sending HITCH_TOKEN to ${apiUrl}.\n`);
  }
  const url = apiUrl + path;
  // The dashboard derives the session's device label from this.
  const headers: Record<string, string> = {
    "user-agent": `hitch/${sdkVersion()} (${process.platform})`,
  };
  if (signed) headers.authorization = `Bearer ${signed.token}`;
  if (options.json !== undefined) headers["content-type"] = "application/json";
  const init: RequestInit = {
    method: endpoint.method,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  };
  if (options.json !== undefined) init.body = JSON.stringify(options.json);
  else if (options.form !== undefined) init.body = options.form;

  let response: Response;
  try {
    response = await io.fetch(url, init);
  } catch (error) {
    if (options.timeoutMessage && error instanceof Error && error.name === "TimeoutError") {
      throw new CliError(options.timeoutMessage(apiUrl));
    }
    throw new CliError(
      `Couldn't reach the Hitch API at ${apiUrl}. Check your connection or HITCH_API_URL.`,
    );
  }

  const unexpected = `The Hitch API at ${apiUrl} answered ${response.status} with something hitch doesn't understand. Check HITCH_API_URL or update @hitchapps/sdk.`;
  if (response.status >= 300 && response.status < 400) {
    throw new CliError(
      `The Hitch API at ${apiUrl} answered ${response.status}, a redirect, and hitch never follows redirects. Check HITCH_API_URL.`,
    );
  }
  const body = await readJson(response);
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(body);
    if (!error.success) throw new CliError(unexpected);
    if (response.status === 401 && error.data.error === "unauthorized") {
      throw new UnauthorizedError(
        signed?.fromEnv
          ? "The Hitch API refused HITCH_TOKEN. Check that it is valid and not revoked."
          : 'The Hitch API refused your session. Run "hitch login".',
      );
    }
    // Strip first, so a control character inside a secret can't make the replacement miss it.
    let message = stripControlCharacters(error.data.message);
    const hidden = [{ value: signed?.token, label: "[token]" }, ...(options.redact ?? [])];
    for (const { value, label } of hidden) {
      if (!value) continue;
      // The message was stripped, so a value holding \r or a tab appears stripped too.
      message = message.replaceAll(value, label);
      const stripped = stripControlCharacters(value);
      if (stripped) message = message.replaceAll(stripped, label);
    }
    throw new CliError(message);
  }
  // The return type follows the schema the caller passed; the implementation can't see that.
  type Result = S extends z.ZodType ? z.output<S> : undefined;
  if (options.schema === undefined) return undefined as Result;
  try {
    return options.schema.parse(body) as Result;
  } catch {
    throw new CliError(unexpected);
  }
}
