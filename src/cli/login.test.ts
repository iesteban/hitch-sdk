import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Call,
  fakeFetch,
  header,
  jsonResponse,
  loadCredentials,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { capture } from "../../test/fixtures/cli-project";
import { run } from "./index";

// A 70-character hostname, so the 64-character cut is actually exercised.
const LONG_HOSTNAME = vi.hoisted(() => "h".repeat(70));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  hostname: () => LONG_HOSTNAME,
}));

const API = "https://app.hitchhub.org/api";
const STAGING = "https://app.example.com/api";
const NEW_TOKEN = "test-new-hitch-token";
const OLD_TOKEN = "test-old-hitch-token";
const ENV_TOKEN = "test-env-token-value";
const START = {
  handle: "test-handle-1",
  userCode: "WDJB-MJHT",
  verificationUri: "https://github.com/login/device",
  expiresIn: 900,
  interval: 5,
};

let s: Scratch;
afterEach(() => s?.remove());

/** A fake API: start answers `start`, each poll answers the next of `polls` (the last repeats). */
function api(polls: unknown[], opts: { start?: unknown; pollStatus?: number } = {}) {
  let polled = 0;
  const fake = fakeFetch((call: Call) => {
    if (call.url.endsWith("/login/start")) return jsonResponse(200, opts.start ?? START);
    if (call.url.endsWith("/login/poll")) {
      if (polled >= 100) throw new Error("test guard: login polled more than 100 times");
      const body = polls[Math.min(polled, polls.length - 1)];
      polled++;
      return jsonResponse(opts.pollStatus ?? 200, body);
    }
    throw new Error(`unexpected call to ${call.url}`);
  });
  return fake;
}

async function login(
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
  argv: string[] = ["login"],
): Promise<{ code: number; out: string; err: string; slept: number[] }> {
  const io = capture();
  const slept: number[] = [];
  const code = await run(argv, {
    ...io,
    cwd: process.cwd(),
    env,
    fetch: fetchImpl,
    sleep: (ms: number) => {
      // E11: a loop that sleeps without polling must fail fast, like the poll guard in api().
      if (slept.length >= 100) throw new Error("test guard: login slept more than 100 times");
      slept.push(ms);
      return Promise.resolve();
    },
  });
  return { code, out: io.out(), err: io.err(), slept };
}

const complete = { status: "complete", token: NEW_TOKEN };

describe("hitch login (S1, S12 Login, CLI side)", () => {
  it("starts with POST /login/start and no Authorization, even with a stored token and HITCH_TOKEN", async () => {
    s = scratch();
    (await loadCredentials()).storeToken(s.env(), API, OLD_TOKEN);
    const fake = api([complete]);

    const r = await login(s.env({ HITCH_TOKEN: ENV_TOKEN }), fake.fetch);

    expect(r.err).toBe("");
    expect(fake.calls[0]?.url).toBe(`${API}/login/start`);
    expect(fake.calls[0]?.init.method).toBe("POST");
    for (const call of fake.calls) {
      expect(header(call.init, "authorization")).toBeNull();
    }
  });

  it("prints the user code and the verification URL", async () => {
    s = scratch();
    const r = await login(s.env(), api([complete]).fetch);

    expect(r.out).toContain("WDJB-MJHT");
    expect(r.out).toContain("https://github.com/login/device");
  });

  it("polls POST /login/poll with the handle, sleeping interval seconds before each poll, until complete", async () => {
    s = scratch();
    const fake = api([{ status: "pending" }, { status: "pending" }, complete]);

    const r = await login(s.env(), fake.fetch);

    expect(r.code).toBe(0);
    const polls = fake.calls.filter((c) => c.url.endsWith("/login/poll"));
    expect(polls).toHaveLength(3);
    for (const poll of polls) {
      expect(poll.url).toBe(`${API}/login/poll`);
      expect(poll.init.method).toBe("POST");
      // The poll also names the terminal (S2): the hostname, at most 64 characters.
      expect(JSON.parse(String(poll.init.body))).toEqual({
        handle: "test-handle-1",
        name: "h".repeat(64),
      });
    }
    expect(r.slept).toEqual([5000, 5000, 5000]);
  });

  it("stores the token for the current API URL (credentials file 0600), says the developer is signed in, exits 0 and never prints the token", async () => {
    s = scratch();
    const creds = await loadCredentials();

    const r = await login(s.env(), api([complete]).fetch);

    expect(r.code).toBe(0);
    expect(creds.readStoredToken(s.env(), API)).toBe(NEW_TOKEN);
    expect(statSync(creds.credentialsFile(s.env())).mode & 0o777).toBe(0o600);
    expect(r.out).toMatch(/signed in/i);
    expect(r.out + r.err).not.toContain(NEW_TOKEN);
  });

  it("replaces an earlier token for the same API URL and keeps the other URLs' tokens", async () => {
    s = scratch();
    const creds = await loadCredentials();
    creds.storeToken(s.env(), API, OLD_TOKEN);
    creds.storeToken(s.env(), STAGING, "test-staging-token");

    const r = await login(s.env(), api([complete]).fetch);

    expect(r.code).toBe(0);
    expect(creds.readStoredToken(s.env(), API)).toBe(NEW_TOKEN);
    expect(creds.readStoredToken(s.env(), STAGING)).toBe("test-staging-token");
  });

  it("with HITCH_API_URL set, calls that API and stores the token under its URL", async () => {
    s = scratch();
    const creds = await loadCredentials();
    const fake = api([complete]);

    const r = await login(s.env({ HITCH_API_URL: STAGING }), fake.fetch);

    expect(r.code).toBe(0);
    expect(fake.calls[0]?.url).toBe(`${STAGING}/login/start`);
    expect(creds.readStoredToken(s.env(), STAGING)).toBe(NEW_TOKEN);
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  it("never reads HITCH_TOKEN: a set (even invalid) one neither prevents login nor is stored or printed", async () => {
    s = scratch();
    const creds = await loadCredentials();

    const r = await login(s.env({ HITCH_TOKEN: "not a valid token" }), api([complete]).fetch);

    expect(r.code).toBe(0);
    expect(creds.readStoredToken(s.env(), API)).toBe(NEW_TOKEN);
    expect(r.out + r.err).not.toContain("not a valid token");
    expect(r.err).toBe("");
  });

  it.each([
    ["denied", { status: "denied" }],
    ["expired", { status: "expired" }],
  ])("%s fails with exit 1, says how to try again and stores nothing", async (status, body) => {
    s = scratch();
    const creds = await loadCredentials();

    const r = await login(s.env(), api([{ status: "pending" }, body]).fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(status === "denied" ? "denied" : "expired");
    expect(r.err).toContain("hitch login");
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  it("stops once expiresIn has passed (the slept intervals add up) and fails as expired", async () => {
    s = scratch();
    const creds = await loadCredentials();
    const fake = api([{ status: "pending" }], { start: { ...START, expiresIn: 35, interval: 10 } });

    const r = await login(s.env(), fake.fetch);

    const total = r.slept.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(35_000);
    expect(total).toBeLessThanOrEqual(45_000);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/expired/i);
    expect(r.err).toContain("hitch login");
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  it("an unknown poll status fails as an unparseable response naming the API URL and HITCH_API_URL (S12 item 8)", async () => {
    s = scratch();
    const creds = await loadCredentials();

    const r = await login(s.env(), api([{ status: "slow_down" }]).fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(API);
    expect(r.err).toContain("HITCH_API_URL");
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  it("a network failure on start names the API URL and exits 1 without polling", async () => {
    s = scratch();
    const fake = fakeFetch(() => Promise.reject(new Error("offline")));

    const r = await login(s.env(), fake.fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(API);
    expect(fake.calls).toHaveLength(1);
  });

  it("is no longer the 'not available yet' placeholder, and --help still lists it", async () => {
    s = scratch();
    const r = await login(s.env(), api([complete]).fetch);
    const io = capture();
    await run(["--help"], { ...io, cwd: process.cwd() });

    expect(r.err).not.toContain("not available yet");
    expect(io.out()).toContain("login");
  });

  // E1 (L53): the same parseArgs path as build: a message plus the usage, before any request.
  it.each([
    ["--help", ["login", "--help"]],
    ["--with-token", ["login", "--with-token"]],
    ["a positional", ["login", "extra"]],
  ])("login with %s exits 1 with the usage and makes no request", async (_n, argv) => {
    s = scratch();
    const creds = await loadCredentials();
    const fake = api([complete]);

    const r = await login(s.env(), fake.fetch, argv);

    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage: hitch");
    expect(fake.calls).toHaveLength(0);
    expect(r.out).toBe("");
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  // E2 (L53): the interval is clamped to 1-60 s and expiresIn capped at 1800 s.
  it.each([
    ["0 sleeps 1000 ms", 0, 1000],
    ["3000000 sleeps 60000 ms", 3_000_000, 60_000],
  ])("an interval of %s per poll", async (_n, interval, sleepMs) => {
    s = scratch();
    const fake = api([{ status: "pending" }, { status: "pending" }, complete], {
      start: { ...START, interval },
    });

    const r = await login(s.env(), fake.fetch);

    expect(r.code).toBe(0);
    expect(r.slept).toEqual([sleepMs, sleepMs, sleepMs]);
    expect(fake.calls.filter((c) => c.url.endsWith("/login/poll"))).toHaveLength(3);
  });

  it("an expiresIn far above 1800 s stops at the 1800 s cap: 30 polls of 60 s, then expired", async () => {
    s = scratch();
    const creds = await loadCredentials();
    const fake = api([{ status: "pending" }], {
      start: { ...START, expiresIn: 1_000_000_000, interval: 60 },
    });

    const r = await login(s.env(), fake.fetch);

    expect(r.code).toBe(1);
    expect(r.err).toMatch(/expired/i);
    expect(r.slept).toHaveLength(30);
    expect(new Set(r.slept)).toEqual(new Set([60_000]));
    expect(fake.calls.filter((c) => c.url.endsWith("/login/poll"))).toHaveLength(30);
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  // E11 (L53): an expiresIn that is a multiple of interval. Pinned rule: the code polls while
  // waited < expiresIn, so 30 s / 10 s is exactly three sleeps and three polls, and none after expiry.
  it("an expiresIn that is a multiple of interval: sleeps [10000 x3], three polls, no poll after expiry, then expired", async () => {
    s = scratch();
    const creds = await loadCredentials();
    const fake = api([{ status: "pending" }], { start: { ...START, expiresIn: 30, interval: 10 } });

    const r = await login(s.env(), fake.fetch);

    expect(r.slept).toEqual([10_000, 10_000, 10_000]);
    expect(fake.calls.filter((c) => c.url.endsWith("/login/poll"))).toHaveLength(3);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/expired/i);
    expect(r.err).toContain("hitch login");
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  // E3 (L53): what the start response may print is pinned in the schema.
  it.each([
    ["another host", { verificationUri: "https://evil.example/login/device" }],
    ["a look-alike host", { verificationUri: "https://github.com.evil.example/login/device" }],
    ["plain http", { verificationUri: "http://github.com/login/device" }],
    [
      "control characters in the URL",
      { verificationUri: "https://github.com/login/device\u001b[2J" },
    ],
    ["control characters in the code", { userCode: "WDJB\u001b[2J-MJHT" }],
    ["a newline in the code", { userCode: "WDJB\nMJHT" }],
    ["a lowercase code", { userCode: "wdjb-mjht" }],
    ["a code with a space", { userCode: "WDJB MJHT" }],
  ])(
    "a start response with %s is refused as not understood: nothing printed, no poll",
    async (_n, patch) => {
      s = scratch();
      const fake = api([complete], { start: { ...START, ...patch } });

      const r = await login(s.env(), fake.fetch);

      expect(r.code).toBe(1);
      expect(r.err).toContain(API);
      expect(r.out).toBe("");
      expect(r.out + r.err).not.toContain("evil.example");
      expect(r.out + r.err).not.toContain("\u001b");
      expect(fake.calls.filter((c) => c.url.endsWith("/login/poll"))).toHaveLength(0);
    },
  );

  // E7 (L53): a token that breaks the token rule gets a login-specific message.
  it("a complete token that breaks the token rule fails naming the API URL, says to run hitch login again and stores nothing", async () => {
    s = scratch();
    const creds = await loadCredentials();

    const r = await login(s.env(), api([{ status: "complete", token: "bad token\nvalue" }]).fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(API);
    expect(r.err).toContain("hitch login");
    expect(r.err).not.toContain("bad token");
    expect(r.out).not.toMatch(/signed in/i);
    expect(creds.readStoredToken(s.env(), API)).toBeUndefined();
  });

  // Native review R3-login-store-error-misattributed (L56): only a bad token blames the API; a
  // credentials file hitch can't read keeps its own message, which names the file.
  it("a credentials file that can't be read keeps its own message naming the file, not blaming the API", async () => {
    s = scratch();
    const creds = await loadCredentials();
    const file = creds.credentialsFile(s.env());
    mkdirSync(join(file, "inside"), { recursive: true });

    const r = await login(s.env(), api([{ status: "complete", token: "good-token-123" }]).fetch);

    expect(r.code).toBe(1);
    expect(r.err).toContain(file);
    expect(r.err).not.toMatch(/sent a token/i);
    expect(r.err).not.toContain("good-token-123");
    expect(r.out).not.toMatch(/signed in/i);
  });
});
