import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  fakeFetch,
  header,
  jsonResponse,
  loadCredentials,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { capture } from "../../test/fixtures/cli-project";
import { run } from "./index";

const API = "https://app.hitchhub.org/api";
const STAGING = "https://app.example.com/api";
const STORED = "test-stored-hitch-token";
const OTHER = "test-staging-hitch-token";
const ENV_TOKEN = "test-env-token-value";

let s: Scratch;
afterEach(() => s?.remove());

async function logout(
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
  argv: string[] = ["logout"],
) {
  const io = capture();
  const code = await run(argv, { ...io, cwd: process.cwd(), env, fetch: fetchImpl });
  return { code, out: io.out(), err: io.err() };
}

const noContent = () => new Response(null, { status: 204 });

/** A scratch HOME with a token for the default API and one for staging. */
async function signedIn() {
  s = scratch();
  const creds = await loadCredentials();
  creds.storeToken(s.env(), API, STORED);
  creds.storeToken(s.env(), STAGING, OTHER);
  chmodSync(creds.credentialsFile(s.env()), 0o644);
  return creds;
}

describe("hitch logout (S1, S12 Logout, CLI side)", () => {
  it("revokes the stored token with POST /logout, removes only this API URL's entry, keeps the file 0600 and exits 0", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(noContent);

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(0);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe(`${API}/logout`);
    expect(fake.calls[0]?.init.method).toBe("POST");
    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${STORED}`);
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
    expect(creds.readStoredToken(s.env(), STAGING)).toBe(OTHER);
    expect(statSync(creds.credentialsFile(s.env())).mode & 0o777).toBe(0o600);
    expect(r.out).toMatch(/signed out/i);
    expect(r.out + r.err).not.toContain(STORED);
  });

  it("uses HITCH_API_URL: signs out of that API only", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(noContent);

    const r = await logout(s.env({ HITCH_API_URL: STAGING }), fake.fetch);

    expect(r.code).toBe(0);
    expect(fake.calls[0]?.url).toBe(`${STAGING}/logout`);
    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${OTHER}`);
    expect(creds.readStoredToken(s.env(), STAGING)).toBeUndefined();
    expect(creds.readStoredToken(s.env(), API)).toBe(STORED);
  });

  it("a 401 also removes the entry (it was no longer valid) and exits 0", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(() =>
      jsonResponse(401, { error: "unauthorized", message: "The API's own text." }),
    );

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(0);
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
    expect(creds.readStoredToken(s.env(), STAGING)).toBe(OTHER);
    expect(r.out + r.err).not.toContain(STORED);
  });

  it("a network failure keeps the entry, names the API URL and exits 1", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(() => Promise.reject(new Error("offline")));

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(API);
    expect(creds.readStoredToken(s.env(), API)).toBe(STORED);
    expect(creds.readStoredToken(s.env(), STAGING)).toBe(OTHER);
  });

  it("any other API error keeps the entry, prints the API's message and exits 1", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(() =>
      jsonResponse(500, { error: "unexpected", message: "Something broke on our side." }),
    );

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain("Something broke on our side.");
    expect(creds.readStoredToken(s.env(), API)).toBe(STORED);
  });

  it("with no stored token says so, makes no request and exits 0", async () => {
    s = scratch();
    const fake = fakeFetch(noContent);

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(0);
    expect(fake.calls).toHaveLength(0);
    expect(r.out + r.err).toMatch(/not signed in/i);
    expect(r.out + r.err).toContain(API);
  });

  it("never revokes HITCH_TOKEN: with only HITCH_TOKEN set it makes no request, exits 0 and says a CI token is revoked in the dashboard", async () => {
    s = scratch();
    const fake = fakeFetch(noContent);

    const r = await logout(s.env({ HITCH_TOKEN: ENV_TOKEN }), fake.fetch);

    expect(r.code).toBe(0);
    expect(fake.calls).toHaveLength(0);
    expect(r.out + r.err).toMatch(/dashboard/i);
    expect(r.out + r.err).toContain("HITCH_TOKEN");
    expect(r.out + r.err).not.toContain(ENV_TOKEN);
  });

  it("with both, revokes the stored token (never HITCH_TOKEN) and removes the stored entry", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(noContent);

    const r = await logout(s.env({ HITCH_TOKEN: ENV_TOKEN }), fake.fetch);

    expect(r.code).toBe(0);
    expect(header(fake.calls[0]?.init ?? {}, "authorization")).toBe(`Bearer ${STORED}`);
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
    expect(r.out + r.err).not.toContain(ENV_TOKEN);
  });

  it("is no longer the 'not available yet' placeholder, and --help still lists it", async () => {
    s = scratch();
    const r = await logout(s.env(), fakeFetch(noContent).fetch);
    const io = capture();
    await run(["--help"], { ...io, cwd: process.cwd() });

    expect(r.err).not.toContain("not available yet");
    expect(io.out()).toContain("logout");
  });

  // E1 (L53): extra arguments are refused before any request or file change.
  it.each([
    ["--help", ["logout", "--help"]],
    ["a positional", ["logout", "extra"]],
  ])(
    "logout with %s exits 1 with the usage, makes no request and keeps the stored token",
    async (_n, argv) => {
      const creds = await signedIn();
      const fake = fakeFetch(noContent);

      const r = await logout(s.env(), fake.fetch, argv);

      expect(r.code).toBe(1);
      expect(r.err).toContain("Usage: hitch");
      expect(fake.calls).toHaveLength(0);
      expect(creds.readStoredToken(s.env(), API)).toBe(STORED);
      expect(creds.readStoredToken(s.env(), STAGING)).toBe(OTHER);
    },
  );

  // E4 (L53): only a real 401 says the token is already dead.
  it("a 500 whose body says unauthorized keeps the entry and exits 1", async () => {
    const creds = await signedIn();
    const fake = fakeFetch(() => jsonResponse(500, { error: "unauthorized", message: "Oops." }));

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(1);
    expect(creds.readStoredToken(s.env(), API)).toBe(STORED);
    expect(r.out).not.toMatch(/signed out/i);
  });

  // E6 (L53): a failed logout says the developer is still signed in.
  it.each([
    ["a network failure", () => Promise.reject(new Error("offline"))],
    ["another API error", () => jsonResponse(500, { error: "unexpected", message: "Broke." })],
  ])(
    "%s says the developer is still signed in and to run hitch logout again",
    async (_n, respond) => {
      await signedIn();

      const r = await logout(s.env(), fakeFetch(respond).fetch);

      expect(r.code).toBe(1);
      expect(r.err).toMatch(/still signed in/i);
      expect(r.err).toContain("hitch logout");
    },
  );

  // E11 (L53): an invalid credentials file is never rewritten or sent anywhere.
  it("an invalid credentials file exits 1 naming the file, makes no request and leaves the file unchanged", async () => {
    s = scratch();
    const creds = await loadCredentials();
    const file = creds.credentialsFile(s.env());
    mkdirSync(dirname(file), { recursive: true });
    const content = JSON.stringify({ version: 1, tokens: { [API]: "bad\ntoken" } });
    writeFileSync(file, content, { mode: 0o600 });
    const fake = fakeFetch(noContent);

    const r = await logout(s.env(), fake.fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(file);
    expect(fake.calls).toHaveLength(0);
    expect(readFileSync(file, "utf8")).toBe(content);
  });
});
