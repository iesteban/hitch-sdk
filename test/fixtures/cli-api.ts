import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Test doubles and loaders for the CLI's API layer (T4b). The modules are loaded by name at run
 * time so that each test reports its own failure while a module doesn't exist yet. The types below
 * are the shapes the tests expect; the implementer chooses the rest.
 */

/** One request a fake `fetch` received. */
export type Call = { url: string; init: RequestInit };

/** A fake `fetch` that records every call and answers with `respond`. */
export function fakeFetch(respond: (call: Call, index: number) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input instanceof Request ? input.url : input), init: init ?? {} };
    calls.push(call);
    return respond(call, calls.length - 1);
  };
  return { fetch: impl as typeof fetch, calls };
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** Header lookup that works for any `HeadersInit` shape the code under test chose. */
export function header(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

/** A scratch HOME outside the repo; `env()` is what the tests pass as `io.env`. */
export type Scratch = {
  dir: string;
  home: string;
  env(extra?: Record<string, string | undefined>): Record<string, string | undefined>;
  remove(): void;
};

export function scratch(): Scratch {
  const dir = mkdtempSync(join(tmpdir(), "hitch-home-"));
  const home = join(dir, "home");
  mkdirSync(home);
  return {
    dir,
    home,
    env: (extra = {}) => ({ HOME: home, ...extra }),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export type Env = Record<string, string | undefined>;
export type Io = { env: Env; fetch: typeof fetch; stderr: { write(s: string): unknown } };

export type ApiUrlModule = { resolveApiUrl(env: Env): string };
export type CredentialsModule = {
  credentialsFile(env: Env, platform?: NodeJS.Platform): string;
  readStoredToken(env: Env, apiUrl: string): string | undefined;
  storeToken(env: Env, apiUrl: string, token: string): void;
};
export type ApiClientModule = {
  callApi(
    io: Io,
    endpoint: { readonly method: string; readonly path: string },
    options?: {
      params?: Record<string, string>;
      json?: unknown;
      /** Parses the 2xx body; without it the body is ignored and the result is undefined. */
      schema?: { parse(value: unknown): unknown };
    },
  ): Promise<unknown>;
};
export type ErrorsModule = {
  CliError: new (message: string) => Error;
  /**
   * The catch-all line `run()` prints for an unexpected error of `command`:
   * `hitch <command> failed: <message>`, with every non-empty secret replaced by `[token]`.
   */
  failureMessage(command: string, error: unknown, secrets: readonly (string | undefined)[]): string;
};
export type SdkVersionModule = { sdkVersion(): string };

const load = <T>(name: string): Promise<T> =>
  import(
    /* @vite-ignore */ new URL(`../../src/cli/${name}.ts`, import.meta.url).href
  ) as Promise<T>;

export const loadApiUrl = () => load<ApiUrlModule>("api-url");
export const loadCredentials = () => load<CredentialsModule>("credentials");
export const loadApiClient = () => load<ApiClientModule>("api-client");
export const loadErrors = () => load<ErrorsModule>("errors");
export const loadSdkVersion = () => load<SdkVersionModule>("sdk-version");
