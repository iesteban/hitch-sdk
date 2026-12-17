import { afterEach, describe, expect, it } from "vitest";
import {
  fakeFetch,
  header,
  jsonResponse,
  loadApiClient,
  loadCredentials,
  loadErrors,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { API_ENDPOINTS, secretListResponseSchema } from "../server/contract-api";

const API = "https://app.hitchhub.org/api";
const TOKEN = "test-token-secret-value";

let s: Scratch;
afterEach(() => s?.remove());

/** Runs callApi and returns what it resolved with or the CliError it threw. */
async function attempt(
  io: {
    env: Record<string, string | undefined>;
    fetch: typeof fetch;
    stderr?: { write(s: string): unknown };
  },
  endpoint: { readonly method: string; readonly path: string },
  options?: Parameters<Awaited<ReturnType<typeof loadApiClient>>["callApi"]>[2],
) {
  const { callApi } = await loadApiClient();
  const { CliError } = await loadErrors();
  try {
    // A stderr that drops the HITCH_TOKEN note (L49), unless the test passes its own.
    const withStderr = { stderr: { write: () => true }, ...io };
    return { value: await callApi(withStderr, endpoint, options), error: undefined };
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    return { value: undefined, error: (error as Error).message };
  }
}

const list = { params: { name: "my-app" }, schema: secretListResponseSchema };

describe("the API client, signing (S12)", () => {
  it("appends apiPath(...) to the API URL (the /api prefix survives) and uses the endpoint's method", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe(`${API}/apps/my-app/secrets`);
    expect(fake.calls[0]?.init.method).toBe("GET");
  });

  it("builds the URL on HITCH_API_URL, a trailing slash dropped", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { names: ["A"] }));

    const r = await attempt(
      {
        env: s.env({ HITCH_TOKEN: TOKEN, HITCH_API_URL: "http://localhost:8787/api/" }),
        fetch: fake.fetch,
      },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.value).toEqual({ names: ["A"] });
    expect(fake.calls[0]?.url).toBe("http://localhost:8787/api/apps/my-app/secrets");
  });

  it("sends Authorization: Bearer <HITCH_TOKEN>", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("sends the stored token for this API URL when HITCH_TOKEN is unset or empty", async () => {
    s = scratch();
    const { storeToken } = await loadCredentials();
    const env = s.env({ HITCH_TOKEN: "" });
    storeToken(env, API, "test-stored");
    storeToken(env, "https://app.example.com/api", "test-staging");
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    await attempt({ env, fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe("Bearer test-stored");
  });

  it("HITCH_TOKEN wins over the stored token", async () => {
    s = scratch();
    const { storeToken } = await loadCredentials();
    const env = s.env({ HITCH_TOKEN: "test-from-env" });
    storeToken(env, API, "test-stored");
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    await attempt({ env, fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe("Bearer test-from-env");
  });

  it("never sends a staging token to production", async () => {
    s = scratch();
    const { storeToken } = await loadCredentials();
    const env = s.env();
    storeToken(env, "https://app.example.com/api", "test-staging");
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    const r = await attempt({ env, fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(fake.calls).toHaveLength(0);
    expect(r.error).toContain("hitch login");
  });

  it("with no token sends nothing and says to run hitch login, naming the API URL", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    const r = await attempt({ env: s.env(), fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(fake.calls).toHaveLength(0);
    expect(r.error).toContain("hitch login");
    expect(r.error).toContain(API);
  });

  it("an invalid credentials file with no HITCH_TOKEN sends nothing and names the file", async () => {
    s = scratch();
    const { credentialsFile } = await loadCredentials();
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    const env = s.env();
    const file = credentialsFile(env);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{ nope");
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    const r = await attempt({ env, fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(fake.calls).toHaveLength(0);
    expect(r.error).toContain(file);
  });

  it("an unsigned endpoint (loginStart, signedIn: false in API_ENDPOINTS) sends no Authorization header and needs no token", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { ok: true }));

    await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.loginStart,
    );

    expect(fake.calls[0]?.url).toBe(`${API}/login/start`);
    expect(fake.calls[0]?.init.method).toBe("POST");
    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBeNull();
  });

  it("sends a JSON body with content-type application/json", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { name: "A" }));

    await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretPut,
      {
        params: { name: "my-app" },
        json: { name: "A", value: "v" },
      },
    );

    expect(header(fake.calls[0]?.init ?? {}, "content-type")).toContain("application/json");
    expect(JSON.parse(String(fake.calls[0]?.init.body))).toEqual({ name: "A", value: "v" });
  });

  it("returns the body parsed by the schema on any 2xx, and undefined for a 204 with no schema", async () => {
    s = scratch();
    const io = (res: () => Response) => ({
      env: s.env({ HITCH_TOKEN: TOKEN }),
      fetch: fakeFetch(res).fetch,
    });

    const ok = await attempt(
      io(() => jsonResponse(201, { names: ["A", "B"] })),
      API_ENDPOINTS.secretList,
      list,
    );
    const none = await attempt(
      io(() => new Response(null, { status: 204 })),
      API_ENDPOINTS.logout,
    );

    expect(ok).toEqual({ value: { names: ["A", "B"] }, error: undefined });
    expect(none).toEqual({ value: undefined, error: undefined });
  });
});

describe("the API client, redirects (S12)", () => {
  it.each([301, 302, 307, 308])(
    "never follows a %i: redirect is manual and the result is an error",
    async (status) => {
      s = scratch();
      const fake = fakeFetch(
        () => new Response(null, { status, headers: { location: "https://evil.example/steal" } }),
      );

      const r = await attempt(
        { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
        API_ENDPOINTS.secretList,
        list,
      );

      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]?.init.redirect).toBe("manual");
      expect(r.error).toContain(String(status));
      expect(r.error).not.toContain(TOKEN);
    },
  );
});

describe("the API client, errors (S12)", () => {
  it("a 401 unauthorized with a stored token says to run hitch login", async () => {
    s = scratch();
    const { storeToken } = await loadCredentials();
    const env = s.env();
    storeToken(env, API, TOKEN);
    const fake = fakeFetch(() =>
      jsonResponse(401, { error: "unauthorized", message: "The API's own text." }),
    );

    const r = await attempt({ env, fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(r.error).toContain("hitch login");
    expect(r.error).not.toContain(TOKEN);
  });

  it("a 401 unauthorized with HITCH_TOKEN names HITCH_TOKEN", async () => {
    s = scratch();
    const fake = fakeFetch(() =>
      jsonResponse(401, { error: "unauthorized", message: "The API's own text." }),
    );

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toContain("HITCH_TOKEN");
    expect(r.error).not.toContain(TOKEN);
  });

  it.each([
    [409, "name_taken"],
    [422, "check_failed"],
    [400, "some_future_code"],
  ])("a %i %s error prints the API's message as given", async (status, code) => {
    s = scratch();
    const message = `Plain language for ${code}: do this to fix it.`;
    const fake = fakeFetch(() => jsonResponse(status, { error: code, message }));

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBe(message);
  });

  it.each([
    ["a non-JSON body", () => new Response("<html>oops</html>", { status: 200 })],
    ["JSON that fails the schema", () => jsonResponse(200, { unexpected: true })],
    ["a non-JSON error body", () => new Response("Bad Gateway", { status: 502 })],
    ["an error body that isn't { error, message }", () => jsonResponse(500, { oops: 1 })],
  ])(
    "%s names the API URL and the HTTP status and says to check HITCH_API_URL or update @hitchapps/sdk",
    async (_name, respond) => {
      s = scratch();
      const status = respond().status;
      const fake = fakeFetch(respond);

      const r = await attempt(
        { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
        API_ENDPOINTS.secretList,
        list,
      );

      expect(r.error).toContain(API);
      expect(r.error).toContain(String(status));
      expect(r.error).toContain("HITCH_API_URL");
      expect(r.error).toContain("@hitchapps/sdk");
    },
  );

  it("a network failure names the API URL and says to check the connection or HITCH_API_URL, without the token", async () => {
    s = scratch();
    const fake = fakeFetch(() => {
      throw new TypeError(`fetch failed (Authorization: Bearer ${TOKEN})`);
    });

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toContain(API);
    expect(r.error).toContain("HITCH_API_URL");
    expect(r.error).not.toContain(TOKEN);
  });

  it("a response body that echoes the token never reaches the message", async () => {
    s = scratch();
    const fake = fakeFetch(() => new Response(`Bearer ${TOKEN}`, { status: 500 }));

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBeDefined();
    expect(r.error).not.toContain(TOKEN);
  });

  it("an invalid HITCH_API_URL fails before any request", async () => {
    s = scratch();
    const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

    const r = await attempt(
      {
        env: s.env({ HITCH_TOKEN: TOKEN, HITCH_API_URL: "http://example.com/api" }),
        fetch: fake.fetch,
      },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(fake.calls).toHaveLength(0);
    expect(r.error).toContain("HITCH_API_URL");
  });
});

describe("the API client, a bad parameter (L39 C1)", () => {
  it.each([
    ["an empty value", { name: "" }],
    ["a . value", { name: "." }],
    ["a .. value", { name: ".." }],
    ["a missing parameter", {}],
  ])(
    "%s is a CliError naming the parameter, sent as no request, never a raw TypeError",
    async (_n, params) => {
      s = scratch();
      const { callApi } = await loadApiClient();
      const { CliError } = await loadErrors();
      const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

      let thrown: unknown;
      try {
        await callApi(
          { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch, stderr: { write: () => true } },
          API_ENDPOINTS.secretList,
          {
            params,
            schema: secretListResponseSchema,
          },
        );
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(CliError);
      expect((thrown as Error).message).toContain("name");
      expect(fake.calls).toHaveLength(0);
    },
  );
});

describe("the API client, the token in a message (L39 C2)", () => {
  it("replaces the HITCH_TOKEN in an API { error, message } with [token]", async () => {
    s = scratch();
    const fake = fakeFetch(() =>
      jsonResponse(409, { error: "name_taken", message: `Value ${TOKEN} is taken (${TOKEN}).` }),
    );

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBe("Value [token] is taken ([token]).");
  });

  it("replaces the stored token in an API { error, message } with [token]", async () => {
    s = scratch();
    const { storeToken } = await loadCredentials();
    const env = s.env();
    storeToken(env, API, TOKEN);
    const fake = fakeFetch(() =>
      jsonResponse(422, { error: "check_failed", message: `Bad ${TOKEN} here.` }),
    );

    const r = await attempt({ env, fetch: fake.fetch }, API_ENDPOINTS.secretList, list);

    expect(r.error).toBe("Bad [token] here.");
  });

  // Native review of cd7d929 (L42): control characters are removed before the token is replaced,
  // so one inside the token can't make the replacement miss it.
  it("replaces a token split by a control character", async () => {
    s = scratch();
    const split = `${TOKEN.slice(0, 5)}\x1b${TOKEN.slice(5)}`;
    const fake = fakeFetch(() =>
      jsonResponse(409, { error: "name_taken", message: `Value ${split} is taken.` }),
    );

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBe("Value [token] is taken.");
    expect(r.error).not.toContain(TOKEN);
  });
});

describe("the API client, messages the developer reads (L39 C8, C9)", () => {
  it("a network failure also says to check the connection", async () => {
    s = scratch();
    const fake = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toMatch(/check your connection/i);
  });

  it("prints an API message without control characters, keeping its newlines", async () => {
    s = scratch();
    const message = "Line one\x1b[2Jcleared\x07 bell\x9b csi\r\nLine two";
    const fake = fakeFetch(() => jsonResponse(409, { error: "name_taken", message }));

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBe("Line one[2Jcleared bell csi\nLine two");
  });

  it("reads a body of up to 64 KiB", async () => {
    s = scratch();
    const names = Array.from({ length: 1500 }, (_, i) => `NAME_${String(i).padStart(5, "0")}`);
    const body = JSON.stringify({ names });
    expect(body.length).toBeLessThan(64 * 1024);
    const fake = fakeFetch(() => new Response(body, { status: 200 }));

    const r = await attempt(
      { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
      API_ENDPOINTS.secretList,
      list,
    );

    expect(r.error).toBeUndefined();
    expect(r.value).toEqual({ names });
  });

  it.each([
    ["200", 200, { names: ["A"] }],
    ["500", 500, { error: "oops", message: "x" }],
  ])(
    "stops reading a huge %s response body: a CliError after at most about 64 KiB",
    async (_n, status, shape) => {
      s = scratch();
      const prefix = `${JSON.stringify(shape).slice(0, -1)},"padding":"`;
      const chunk = new TextEncoder().encode("x".repeat(1024));
      let pulled = 0;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(prefix));
        },
        pull(controller) {
          if (pulled >= 8 * 1024 * 1024) {
            controller.close();
            return;
          }
          pulled += chunk.length;
          controller.enqueue(chunk);
        },
      });
      const fake = fakeFetch(() => new Response(stream, { status }));

      const r = await attempt(
        { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
        API_ENDPOINTS.secretList,
        list,
      );

      expect(r.error).toContain(API);
      expect(pulled).toBeLessThan(512 * 1024);
    },
  );
});

describe("the API client, HITCH_TOKEN validation (D9, L45)", () => {
  it.each([
    ["a newline", "test-token\nsecret"],
    ["a non-ASCII letter", "test-tokén-secret"],
  ])(
    "refuses a HITCH_TOKEN with %s, naming it, without a request or the token",
    async (_label, token) => {
      s = scratch();
      const fake = fakeFetch(() => jsonResponse(200, { names: [] }));

      const r = await attempt(
        { env: s.env({ HITCH_TOKEN: token }), fetch: fake.fetch },
        API_ENDPOINTS.secretList,
        list,
      );

      expect(r.error, "callApi must throw a CliError").toBeDefined();
      expect(r.error).toContain("HITCH_TOKEN");
      expect(r.error).not.toContain(token);
      expect(fake.calls).toHaveLength(0);
    },
  );

  // E5 (L53): every request has a timeout, observable as an AbortSignal on the request init.
  it.each([
    ["loginStart (unsigned)", API_ENDPOINTS.loginStart],
    ["logout (signed)", API_ENDPOINTS.logout],
  ])("%s is sent with an AbortSignal that has not fired", async (_n, endpoint) => {
    s = scratch();
    const fake = fakeFetch(() => new Response(null, { status: 204 }));

    await attempt({ env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch }, endpoint);

    const signal = fake.calls[0]?.init.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(false);
  });

  it.each([
    ["TimeoutError", () => new DOMException("The operation timed out.", "TimeoutError")],
    ["AbortError", () => new DOMException("This operation was aborted.", "AbortError")],
  ])(
    "a request that fails with a %s is the network failure naming the API URL",
    async (_n, make) => {
      s = scratch();
      const fake = fakeFetch(() => Promise.reject(make()));

      const r = await attempt(
        { env: s.env({ HITCH_TOKEN: TOKEN }), fetch: fake.fetch },
        API_ENDPOINTS.secretList,
        list,
      );

      expect(r.error).toContain(API);
      expect(r.error).toContain("HITCH_API_URL");
      expect(r.error).not.toContain(TOKEN);
    },
  );
});
