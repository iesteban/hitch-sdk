// S3: `ctx.env` and `ctx.log` (docs/sdk-design.md §3.3, §3.4, §9; ADR 0020 D5).
// Choice: when `fields` is omitted the line has no `fields` key (JSON.stringify drops undefined).
// Existing coverage of unchanged behavior: `ctx-store.test.ts` (ctx.user.id, requestId, ctx.app.store)
// and `ctx-user.test.ts` (ctx.user), so no extra preservation test here.
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeSecretNames, HITCH_BINDINGS } from "./contract";
import { createApp, z } from "./index";

const ORIGIN = "http://localhost";
type Level = "debug" | "info" | "warn" | "error";
const LEVELS: Level[] = ["debug", "info", "warn", "error"];

type Probe = (ctx: Record<string, unknown>) => Promise<unknown>;

function probeApp(run: Probe) {
  const app = createApp({ name: "probe" });
  app.tool("run", { description: "Runs the probe", input: z.object({}) }, async (_i, ctx) => ({
    text: JSON.stringify((await run(ctx as unknown as Record<string, unknown>)) ?? null),
  }));
  return app;
}

function connect(
  app: { fetch: (r: Request, e: unknown, c: never) => Promise<Response> },
  options: { env: unknown; props?: unknown },
) {
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      app.fetch(
        new Request(url, init),
        options.env,
        (options.props === undefined
          ? createExecutionContext()
          : { waitUntil() {}, passThroughOnException() {}, props: options.props }) as never,
      ),
  });
  return client.connect(transport).then(() => client);
}

async function call(client: Client) {
  const result = await client.callTool({ name: "run", arguments: {} });
  const text = (result.content as { text: string }[])[0]?.text ?? "";
  return { isError: result.isError === true, text };
}

const hitchProps = { hitch: { version: 1, requestId: "r_42", userId: "probe.u1" } };
const DEPLOYED = { HITCH_ENVIRONMENT: "staging", HITCH_APP_NAME: "probe" };

type Log = {
  debug(m: string, f?: unknown): void;
  info(m: string, f?: unknown): void;
  warn(m: string, f?: unknown): void;
  error(m: string, f?: unknown): void;
};
const logOf = (ctx: Record<string, unknown>) => ctx.log as Log;

function spyConsole() {
  const spies = {
    debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
    info: vi.spyOn(console, "info").mockImplementation(() => {}),
    warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
  };
  return spies;
}

/** The hitch log lines a console method received (ignores unrelated output). */
function hitchLines(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter(
    (args) => typeof args[0] === "string" && args[0].includes('"type":"log"'),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("S3 ctx.env", () => {
  it("is the Worker env without any HITCH_* key, and frozen (deployed)", async () => {
    const app = probeApp(async (ctx) => {
      const env = ctx.env as Record<string, unknown>;
      return {
        keys: Object.keys(env).sort(),
        frozen: Object.isFrozen(env),
        key: env.OPENAI_API_KEY,
      };
    });
    const client = await connect(app, {
      env: { ...DEPLOYED, OPENAI_API_KEY: "sk-test-123", REGION: "eu" },
      props: hitchProps,
    });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual({
      keys: ["OPENAI_API_KEY", "REGION"],
      frozen: true,
      key: "sk-test-123",
    });
  });

  it("is the Worker env without HITCH_* keys, and frozen (development)", async () => {
    const app = probeApp(async (ctx) => {
      const env = ctx.env as Record<string, unknown>;
      return { keys: Object.keys(env).sort(), frozen: Object.isFrozen(env) };
    });
    const client = await connect(app, {
      env: {
        HITCH_APP_NAME: "probe",
        HITCH_ENVIRONMENT: "development",
        OPENAI_API_KEY: "k-1234567",
      },
    });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual({ keys: ["OPENAI_API_KEY"], frozen: true });
  });

  it("does not let tool code change it", async () => {
    const app = probeApp(async (ctx) => {
      const env = ctx.env as Record<string, unknown>;
      try {
        env.OPENAI_API_KEY = "changed";
        env.NEW = 1;
      } catch {
        // strict-mode TypeError on a frozen object is fine
      }
      return { key: env.OPENAI_API_KEY, added: "NEW" in env };
    });
    const client = await connect(app, {
      env: { ...DEPLOYED, OPENAI_API_KEY: "sk-test-123" },
      props: hitchProps,
    });

    const out = await call(client);

    expect(JSON.parse(out.text)).toEqual({ key: "sk-test-123", added: false });
  });
});

describe("S3 ctx.log", () => {
  for (const level of LEVELS) {
    it(`${level} writes one JSON line through console.${level}, not console.log`, async () => {
      const spies = spyConsole();
      const app = probeApp(async (ctx) => {
        logOf(ctx)[level]("lesson served", { level: 3, tags: ["a", { b: null }] });
        return { requestId: ctx.requestId };
      });
      const client = await connect(app, { env: DEPLOYED, props: hitchProps });

      const out = await call(client);

      expect(out.isError).toBe(false);
      const lines = hitchLines(spies[level]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toHaveLength(1);
      expect(typeof lines[0]?.[0]).toBe("string");
      expect(JSON.parse(lines[0]?.[0] as string)).toEqual({
        hitch: 1,
        type: "log",
        requestId: "r_42",
        level,
        message: "lesson served",
        fields: { level: 3, tags: ["a", { b: null }] },
      });
      expect(JSON.parse(out.text)).toEqual({ requestId: "r_42" });
      for (const other of LEVELS.filter((l) => l !== level)) {
        expect(hitchLines(spies[other])).toHaveLength(0);
      }
      expect(hitchLines(spies.log)).toHaveLength(0);
    });
  }

  it("omits the fields key when fields is not given", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      logOf(ctx).info("plain");
    });
    const client = await connect(app, { env: DEPLOYED, props: hitchProps });

    await call(client);

    const lines = hitchLines(spies.info);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]?.[0] as string);
    expect(parsed).toEqual({
      hitch: 1,
      type: "log",
      requestId: "r_42",
      level: "info",
      message: "plain",
    });
    expect("fields" in parsed).toBe(false);
  });

  it("works in development mode too", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      logOf(ctx).warn("dev", { a: 1 });
      return { requestId: ctx.requestId };
    });
    const client = await connect(app, { env: {} });

    const out = await call(client);

    const lines = hitchLines(spies.warn);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]?.[0] as string);
    expect(parsed).toMatchObject({
      hitch: 1,
      type: "log",
      level: "warn",
      message: "dev",
      fields: { a: 1 },
    });
    expect(parsed.requestId).toBe(JSON.parse(out.text).requestId);
  });
});

describe("S3 D5 redaction", () => {
  it("replaces every occurrence of a secret in message and nested fields", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      logOf(ctx).error("key sk-secret-123 and again sk-secret-123", {
        plain: "using sk-secret-123 here",
        nested: { deep: ["x", "sk-secret-123", { more: "pre-sk-secret-123-post" }] },
        n: 7,
        ok: true,
        nothing: null,
      });
    });
    const client = await connect(app, {
      env: { ...DEPLOYED, API_KEY: "sk-secret-123" },
      props: hitchProps,
    });

    await call(client);

    const lines = hitchLines(spies.error);
    expect(lines).toHaveLength(1);
    const raw = lines[0]?.[0] as string;
    expect(raw).not.toContain("sk-secret-123");
    expect(JSON.parse(raw)).toEqual({
      hitch: 1,
      type: "log",
      requestId: "r_42",
      level: "error",
      message: "key [REDACTED] and again [REDACTED]",
      fields: {
        plain: "using [REDACTED] here",
        nested: { deep: ["x", "[REDACTED]", { more: "pre-[REDACTED]-post" }] },
        n: 7,
        ok: true,
        nothing: null,
      },
    });
  });

  it("does not treat a HITCH_* value as a secret", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      logOf(ctx).info("running in staging", { app: "staging" });
    });
    const client = await connect(app, {
      env: { HITCH_ENVIRONMENT: "staging", HITCH_APP_NAME: "probe" },
      props: hitchProps,
    });

    await call(client);

    const lines = hitchLines(spies.info);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]?.[0] as string)).toMatchObject({
      message: "running in staging",
      fields: { app: "staging" },
    });
  });

  it("does not redact values shorter than 6 characters (documented limit, R1)", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      logOf(ctx).info("pin abc12", { pin: "abc12" });
    });
    const client = await connect(app, {
      env: { ...DEPLOYED, PIN: "abc12" },
      props: hitchProps,
    });

    await call(client);

    const lines = hitchLines(spies.info);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]?.[0] as string)).toMatchObject({
      message: "pin abc12",
      fields: { pin: "abc12" },
    });
  });
});

describe("S6: redaction by the declared names (ADR 0023 D6)", () => {
  const NAMES = HITCH_BINDINGS.secretNames;

  async function logOnce(env: Record<string, unknown>, message: string, fields: unknown) {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      logOf(ctx).info(message, fields);
    });
    const client = await connect(app, { env: { ...DEPLOYED, ...env }, props: hitchProps });

    const out = await call(client);

    expect(out.isError).toBe(false);
    const lines = hitchLines(spies.info);
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]?.[0] as string);
  }

  it("with HITCH_SECRET_NAMES, redacts the named secrets' values, whatever their length", async () => {
    const parsed = await logOnce(
      { PIN: "abc12", [NAMES]: encodeSecretNames(["PIN"]) },
      "pin abc12",
      { pin: "abc12", nested: ["x", "pre-abc12-post"] },
    );

    expect(parsed).toEqual({
      hitch: 1,
      type: "log",
      requestId: "r_42",
      level: "info",
      message: "pin [REDACTED]",
      fields: { pin: "[REDACTED]", nested: ["x", "pre-[REDACTED]-post"] },
    });
  });

  // L192: the 6-character rule is a backstop that always applies, so only strings under 6 characters stay.
  it("with HITCH_SECRET_NAMES, leaves short strings that aren't named secrets", async () => {
    const parsed = await logOnce(
      { PIN: "abc12", ZONE: "eu-1", [NAMES]: encodeSecretNames(["PIN"]) },
      "zone eu-1",
      { zone: "eu-1" },
    );

    expect(parsed).toEqual({
      hitch: 1,
      type: "log",
      requestId: "r_42",
      level: "info",
      message: "zone eu-1",
      fields: { zone: "eu-1" },
    });
  });

  it("with HITCH_SECRET_NAMES, still redacts a held secret the list misses when it has 6 or more characters (the backstop, L192)", async () => {
    const parsed = await logOnce(
      {
        ROTATED: "rotated-value-123",
        REGION: "europe-west",
        PIN: "abc12",
        [NAMES]: encodeSecretNames(["PIN"]),
      },
      "rotated rotated-value-123 pin abc12 region europe-west",
      { rotated: "rotated-value-123", pin: "abc12", region: "europe-west" },
    );

    expect(parsed).toMatchObject({
      message: "rotated [REDACTED] pin [REDACTED] region [REDACTED]",
      fields: { rotated: "[REDACTED]", pin: "[REDACTED]", region: "[REDACTED]" },
    });
  });

  it("an empty HITCH_SECRET_NAMES list still redacts by the 6-character rule", async () => {
    const parsed = await logOnce(
      { API_KEY: "sk-secret-123", PIN: "abc12", [NAMES]: encodeSecretNames([]) },
      "key sk-secret-123 pin abc12",
      { key: "sk-secret-123", pin: "abc12" },
    );

    expect(parsed).toMatchObject({
      message: "key [REDACTED] pin abc12",
      fields: { key: "[REDACTED]", pin: "abc12" },
    });
  });

  // Both named values are under 6 characters, so the backstop can't hide a list that stops at its first name.
  it("every listed name is honored, longest value first when one contains another", async () => {
    const parsed = await logOnce(
      { SHORT: "123", LONG: "x1234", [NAMES]: encodeSecretNames(["SHORT", "LONG"]) },
      "a 123 b x1234",
      { a: "123", b: "x1234" },
    );

    expect(parsed).toMatchObject({
      message: "a [REDACTED] b [REDACTED]",
      fields: { a: "[REDACTED]", b: "[REDACTED]" },
    });
  });

  it("a named value inside a longer value the backstop catches is redacted longest first", async () => {
    const parsed = await logOnce(
      {
        TOKEN: "abc",
        TOKEN_LONG: "abcdef-long",
        [NAMES]: encodeSecretNames(["TOKEN", "TOKEN_LONG"]),
      },
      "a abc b abcdef-long",
      { a: "abc", b: "abcdef-long" },
    );

    expect(parsed).toMatchObject({
      message: "a [REDACTED] b [REDACTED]",
      fields: { a: "[REDACTED]", b: "[REDACTED]" },
    });
  });

  it("an empty named value is skipped without garbling the line", async () => {
    const parsed = await logOnce(
      { EMPTY: "", PIN: "abc12", [NAMES]: encodeSecretNames(["EMPTY", "PIN"]) },
      "pin abc12 end",
      { pin: "abc12" },
    );

    expect(parsed).toMatchObject({ message: "pin [REDACTED] end", fields: { pin: "[REDACTED]" } });
  });

  it("a HITCH_SECRET_NAMES list of the wrong shape falls back to the 6-character rule", async () => {
    const parsed = await logOnce(
      { API_KEY: "sk-secret-123", PIN: "abc12", [NAMES]: JSON.stringify(["PIN", 7]) },
      "key sk-secret-123 pin abc12",
      { key: "sk-secret-123", pin: "abc12" },
    );

    expect(parsed).toMatchObject({
      message: "key [REDACTED] pin abc12",
      fields: { key: "[REDACTED]", pin: "abc12" },
    });
  });

  // Pin: a list that doesn't decode is ignored, so only the 6-character rule applies.
  it("a HITCH_SECRET_NAMES that doesn't decode falls back to the 6-character rule", async () => {
    const parsed = await logOnce(
      { API_KEY: "sk-secret-123", PIN: "abc12", [NAMES]: "not json" },
      "key sk-secret-123 pin abc12",
      { key: "sk-secret-123", pin: "abc12" },
    );

    expect(parsed).toMatchObject({
      message: "key [REDACTED] pin abc12",
      fields: { key: "[REDACTED]", pin: "abc12" },
    });
  });

  // A listed name the Worker doesn't hold, or holds as a non-string, is skipped: no throw, nothing redacted for it.
  it("a named secret the Worker doesn't hold is skipped", async () => {
    const parsed = await logOnce(
      { PIN: "abc12", COUNT: 123456, [NAMES]: encodeSecretNames(["PIN", "MISSING", "COUNT"]) },
      "pin abc12 count 123456",
      { pin: "abc12", count: "123456" },
    );

    expect(parsed).toMatchObject({
      message: "pin [REDACTED] count 123456",
      fields: { pin: "[REDACTED]", count: "123456" },
    });
  });
});
