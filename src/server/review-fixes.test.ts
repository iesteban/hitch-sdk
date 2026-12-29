// T2r: PR2 close-review corrections (items C, E, F, J1-J3).
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, ToolError, z } from "./index";

const ORIGIN = "http://localhost";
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

type Store = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
};
type Log = { info(m: string, f?: unknown): void };
const DEV = { HITCH_ENVIRONMENT: "development", HITCH_APP_NAME: "probe" };
const DEPLOYED = { HITCH_ENVIRONMENT: "staging", HITCH_APP_NAME: "probe" };
const hitch = (extra: Record<string, unknown> = {}) => ({
  hitch: { version: 1, requestId: "r_42", userId: "probe.u1", ...extra },
});

function spyConsole() {
  return {
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
    info: vi.spyOn(console, "info").mockImplementation(() => {}),
    warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
    debug: vi.spyOn(console, "debug").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
  };
}
function hitchLines(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls
    .filter((a) => typeof a[0] === "string" && a[0].includes('"type":"log"'))
    .map((a) => a[0] as string);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("C: ctx.user survives spreading", () => {
  const spreadProbe: Probe = async (ctx) => {
    const u = { ...(ctx.user as { store: Store }) };
    await u.store.set("k", 1);
    return { got: await u.store.get("k") };
  };

  it("works on a spread copy of ctx.user (deployed, fake capability)", async () => {
    const data = new Map<string, unknown>();
    const capability = {
      get: async (s: string, k: string) => data.get(`${s}:${k}`),
      set: async (s: string, k: string, v: unknown) => void data.set(`${s}:${k}`, v),
      delete: async () => false,
      list: async () => ({ keys: [] }),
    };
    const client = await connect(probeApp(spreadProbe), {
      env: DEPLOYED,
      props: hitch({ storage: capability }),
    });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual({ got: 1 });
  });

  it("works on a spread copy of ctx.user (development)", async () => {
    const client = await connect(probeApp(spreadProbe), { env: DEV });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual({ got: 1 });
  });

  it("serialises ctx.user as exactly { id }", async () => {
    const app = probeApp(async (ctx) => ({ json: JSON.stringify(ctx.user) }));
    const client = await connect(app, { env: DEPLOYED, props: hitch({ storage: {} }) });

    const out = await call(client);

    expect(JSON.parse(out.text)).toEqual({ json: '{"id":"probe.u1"}' });
  });
});

describe("E: a store failure writes one ctx.log error line", () => {
  it("logs the error with the tool name; the model sees only the generic message", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      await (ctx.app as { store: Store }).store.set("", 1);
    });
    const client = await connect(app, { env: DEV });

    const out = await call(client);

    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/^Tool `run` failed \(request .+\)$/);
    expect(out.text).not.toContain("Store keys");
    const lines = hitchLines(spies.error);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] as string);
    expect(line).toMatchObject({ hitch: 1, type: "log", level: "error" });
    expect(line.message).toBe("Store keys must be strings of 1 to 512 bytes (UTF-8)");
    expect(line.fields.tool).toBe("run");
    expect(typeof line.requestId).toBe("string");
    expect(out.text).toContain(line.requestId);
    if ("stack" in line.fields) expect(typeof line.fields.stack).toBe("string");
  });

  it("redacts an env secret inside the error message", async () => {
    const spies = spyConsole();
    const app = probeApp(async () => {
      throw new Error("upstream rejected key sk-test-123456");
    });
    const client = await connect(app, { env: { ...DEV, API_KEY: "sk-test-123456" } });

    const out = await call(client);

    expect(out.isError).toBe(true);
    const lines = hitchLines(spies.error);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] as string);
    expect(line.message).toBe("upstream rejected key [REDACTED]");
    expect(lines[0]).not.toContain("sk-test-123456");
  });

  it("a ToolError is an expected outcome: its message reaches the model, no error line", async () => {
    const spies = spyConsole();
    const app = probeApp(async () => {
      throw new ToolError("Nothing to do");
    });
    const client = await connect(app, { env: DEV });

    const out = await call(client);

    expect(out.isError).toBe(true);
    expect(out.text).toBe("Nothing to do");
    expect(hitchLines(spies.error)).toHaveLength(0);
  });
});

describe("F: ctx.log never throws", () => {
  it("writes [unserializable] fields for a circular object", async () => {
    const spies = spyConsole();
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    const app = probeApp(async (ctx) => {
      (ctx.log as Log).info("x", circular as never);
      return "done";
    });
    const client = await connect(app, { env: DEV });

    const out = await call(client);

    expect(out.isError).toBe(false);
    const lines = hitchLines(spies.info);
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] as string);
    expect(line.message).toBe("x");
    expect(line.fields).toBe("[unserializable]");
  });

  it("writes [unserializable] fields for a BigInt", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      (ctx.log as Log).info("big", { n: 10n } as never);
      return "done";
    });
    const client = await connect(app, { env: DEV });

    const out = await call(client);

    expect(out.isError).toBe(false);
    const lines = hitchLines(spies.info);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string).fields).toBe("[unserializable]");
  });
});

describe("J: redaction boundaries and development fallback", () => {
  it("J1: redacts a secret of exactly 6 characters", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      (ctx.log as Log).info("pw abc123 end");
    });
    const client = await connect(app, { env: { ...DEV, PW: "abc123" } });

    await call(client);

    expect(JSON.parse(hitchLines(spies.info)[0] as string).message).toBe("pw [REDACTED] end");
  });

  it("J2: redacts the longest secret first, leaving no fragment", async () => {
    const spies = spyConsole();
    const app = probeApp(async (ctx) => {
      (ctx.log as Log).info("key abcdef-long");
    });
    const client = await connect(app, {
      env: { ...DEV, A: "abcdef", B: "abcdef-long" },
    });

    await call(client);

    expect(JSON.parse(hitchLines(spies.info)[0] as string).message).toBe("key [REDACTED]");
  });

  it("J3: development with props.hitch but no storage rejects every store call", async () => {
    const message = "Hitch storage is unavailable: this app must run behind the Hitch gateway";
    const app = probeApp(async (ctx) => {
      const s = (ctx.app as { store: Store }).store;
      const results = await Promise.allSettled([s.get("k"), s.set("k", 1)]);
      return results.map((r) => (r.status === "rejected" ? String(r.reason.message) : "ok"));
    });
    const client = await connect(app, { env: DEV, props: hitch() });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual([message, message]);
  });
});
