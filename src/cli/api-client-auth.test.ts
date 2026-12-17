import { afterEach, describe, expect, it } from "vitest";
import {
  fakeFetch,
  header,
  jsonResponse,
  loadApiClient,
  loadCredentials,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { API_ENDPOINTS } from "../server/contract-api";

const API = "https://app.hitchhub.org/api";
const STAGING = "https://app.example.com/api";
const ENV_TOKEN = "test-env-token-value";
const STORED = "test-stored-token-value";

let s: Scratch;
afterEach(() => s?.remove());

type Endpoint = { readonly method: string; readonly path: string };

/** Calls callApi with an io that also has stderr; resolves with the stderr text and any error. */
async function call(
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
  endpoint: Endpoint,
  options?: { params?: Record<string, string> },
) {
  const { callApi } = await loadApiClient();
  let err = "";
  const io = { env, fetch: fetchImpl, stderr: { write: (t: string) => (err += t) } };
  let error: Error | undefined;
  try {
    await callApi(io, endpoint, options);
  } catch (e) {
    error = e as Error;
  }
  return { err, error };
}

describe("callApi reads auth from the endpoint (S12, L49)", () => {
  it.each(["loginStart", "loginPoll"] as const)(
    "%s sends no Authorization header, even with a stored token and HITCH_TOKEN",
    async (name) => {
      s = scratch();
      (await loadCredentials()).storeToken(s.env(), API, STORED);
      const fake = fakeFetch(() => jsonResponse(200, {}));

      const r = await call(s.env({ HITCH_TOKEN: ENV_TOKEN }), fake.fetch, API_ENDPOINTS[name]);

      expect(r.error).toBeUndefined();
      expect(fake.calls).toHaveLength(1);
      expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBeNull();
    },
  );

  it("loginStart needs no token at all", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, {}));

    const r = await call(s.env(), fake.fetch, API_ENDPOINTS.loginStart);

    expect(r.error).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  it.each([
    ["logout", API_ENDPOINTS.logout, undefined],
    ["secretList", API_ENDPOINTS.secretList, { params: { name: "my-app" } }],
  ] as const)("%s still sends Authorization: Bearer <token>", async (_name, endpoint, options) => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, {}));

    const r = await call(s.env({ HITCH_TOKEN: ENV_TOKEN }), fake.fetch, endpoint, options);

    expect(r.error).toBeUndefined();
    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${ENV_TOKEN}`);
  });
});

describe("the HITCH_TOKEN note (S12, L49: Send it, print a note)", () => {
  it.each([[STAGING], ["http://localhost:8787/api"]])(
    "HITCH_TOKEN sent to %s sends the token and writes one note to stderr naming the API URL",
    async (url) => {
      s = scratch();
      const fake = fakeFetch(() => jsonResponse(200, {}));

      const r = await call(
        s.env({ HITCH_TOKEN: ENV_TOKEN, HITCH_API_URL: url }),
        fake.fetch,
        API_ENDPOINTS.logout,
      );

      expect(r.error).toBeUndefined();
      expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${ENV_TOKEN}`);
      expect(r.err).toContain(url);
      expect(r.err).toContain("HITCH_TOKEN");
      expect(r.err.trim().split("\n")).toHaveLength(1);
      expect(r.err).not.toContain(ENV_TOKEN);
    },
  );

  it("writes no note for HITCH_TOKEN sent to the default API URL", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, {}));

    const r = await call(s.env({ HITCH_TOKEN: ENV_TOKEN }), fake.fetch, API_ENDPOINTS.logout);

    expect(fake.calls).toHaveLength(1);
    expect(r.err).toBe("");
  });

  it("writes no note for a stored token sent to a non-default API URL", async () => {
    s = scratch();
    (await loadCredentials()).storeToken(s.env(), STAGING, STORED);
    const fake = fakeFetch(() => jsonResponse(200, {}));

    const r = await call(s.env({ HITCH_API_URL: STAGING }), fake.fetch, API_ENDPOINTS.logout);

    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${STORED}`);
    expect(r.err).toBe("");
  });

  it("writes no note when the endpoint is unsigned, since the token is not sent", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, {}));

    const r = await call(
      s.env({ HITCH_TOKEN: ENV_TOKEN, HITCH_API_URL: STAGING }),
      fake.fetch,
      API_ENDPOINTS.loginStart,
    );

    expect(fake.calls).toHaveLength(1);
    expect(r.err).toBe("");
  });
});
