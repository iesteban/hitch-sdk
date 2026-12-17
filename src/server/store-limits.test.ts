// sdk-context T2f (S2, L10): the development store behaves like the gateway's (ADR 0020, D2): it
// copies values, accepts only JSON within the limits, and pages `list` with a cursor. A present
// `props.hitch.storage` that is not a capability is malformed props.
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { createApp, type Store, z } from "./index";

const ORIGIN = "http://localhost";
const KEY_ERROR = "Store keys must be strings of 1 to 512 bytes (UTF-8)";
const VALUE_ERROR = "Store values must be JSON-serialisable and at most 131072 bytes";
const LIMIT_ERROR = "Store list limit must be an integer from 1 to 1000";

type Ctx = { app: { store: Store } };

/** One dev-mode app instance; each call runs `probe` inside a tool and returns its JSON result. */
function devApp() {
  let probe: (ctx: Ctx) => Promise<unknown> = async () => null;
  const app = createApp({ name: "probe" });
  app.tool("run", { description: "Runs the probe", input: z.object({}) }, async (_i, ctx) => ({
    text: JSON.stringify((await probe(ctx as unknown as Ctx)) ?? null),
  }));
  const clientPromise = (async () => {
    const client = new Client(
      { name: "test", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: (url, init) =>
          app.fetch(new Request(url, init), {}, createExecutionContext() as never),
      }),
    );
    return client;
  })();
  return async (run: (ctx: Ctx) => Promise<unknown>) => {
    probe = run;
    const client = await clientPromise;
    const out = (await client.callTool({ name: "run", arguments: {} })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(out.isError ?? false).toBe(false);
    return JSON.parse(out.content[0]?.text ?? "null") as unknown;
  };
}

/** Runs `fn` and returns the message it rejects with, or "resolved". */
async function rejection(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "resolved";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("development store copies values", () => {
  it("a value changed after set, or a value returned by get and then changed, leaves the store as it was", async () => {
    const run = devApp();
    const result = await run(async (ctx) => {
      const value = { items: ["a"] };
      await ctx.app.store.set("k", value);
      value.items.push("after-set");
      const read = (await ctx.app.store.get("k")) as { items: string[] };
      read.items.push("after-get");
      return ctx.app.store.get("k");
    });
    expect(result).toEqual({ items: ["a"] });
  });
});

describe("development store limits", () => {
  it("refuses a value that isn't JSON, and does not store the key", async () => {
    const run = devApp();
    const result = await run(async (ctx) => ({
      undefinedValue: await rejection(() => ctx.app.store.set("k", undefined as never)),
      functionValue: await rejection(() => ctx.app.store.set("f", (() => 1) as never)),
      keys: (await ctx.app.store.list()).keys,
    }));
    expect(result).toEqual({ undefinedValue: VALUE_ERROR, functionValue: VALUE_ERROR, keys: [] });
  });

  it("refuses a value over 128 KiB serialised and accepts one at the limit", async () => {
    const run = devApp();
    const result = await run(async (ctx) => {
      // JSON.stringify adds the two quotes around a string.
      const atLimit = "x".repeat(131072 - 2);
      return {
        over: await rejection(() => ctx.app.store.set("big", `${atLimit}x`)),
        atLimit: await rejection(() => ctx.app.store.set("ok", atLimit)),
        keys: (await ctx.app.store.list()).keys,
      };
    });
    expect(result).toEqual({ over: VALUE_ERROR, atLimit: "resolved", keys: ["ok"] });
  });

  it("refuses an empty key and a key over 512 bytes in UTF-8, in every method", async () => {
    const run = devApp();
    const result = await run(async (ctx) => {
      const long = "é".repeat(257); // 514 bytes, 257 characters
      const store = ctx.app.store;
      return {
        set: await rejection(() => store.set(long, 1)),
        get: await rejection(() => store.get(long)),
        delete: await rejection(() => store.delete(long)),
        empty: await rejection(() => store.set("", 1)),
        at512: await rejection(() => store.set("é".repeat(256), 1)),
      };
    });
    expect(result).toEqual({
      set: KEY_ERROR,
      get: KEY_ERROR,
      delete: KEY_ERROR,
      empty: KEY_ERROR,
      at512: "resolved",
    });
  });
});

describe("development store list", () => {
  it("pages with limit and cursor, keys sorted, and stops giving a cursor on the last page", async () => {
    const run = devApp();
    const result = await run(async (ctx) => {
      for (const key of ["c", "a", "b", "other"]) await ctx.app.store.set(key, true);
      const first = await ctx.app.store.list({ limit: 2 });
      const second = await ctx.app.store.list({ limit: 2, cursor: first.cursor as string });
      const prefixed = await ctx.app.store.list({ prefix: "o" });
      return { first, second, prefixed };
    });
    expect(result).toEqual({
      first: { keys: ["a", "b"], cursor: "b" },
      second: { keys: ["c", "other"] },
      prefixed: { keys: ["other"] },
    });
  });

  it("refuses a limit outside 1 to 1000", async () => {
    const run = devApp();
    const result = await run(async (ctx) => ({
      zero: await rejection(() => ctx.app.store.list({ limit: 0 })),
      over: await rejection(() => ctx.app.store.list({ limit: 1001 })),
      fraction: await rejection(() => ctx.app.store.list({ limit: 1.5 })),
      max: await rejection(() => ctx.app.store.list({ limit: 1000 })),
    }));
    expect(result).toEqual({
      zero: LIMIT_ERROR,
      over: LIMIT_ERROR,
      fraction: LIMIT_ERROR,
      max: "resolved",
    });
  });
});

describe("props.hitch.storage that is not a capability", () => {
  it.each([
    ["null", null],
    ["a string", "storage"],
    ["a number", 1],
  ])("answers the malformed-props 500 for %s", async (_label, storage) => {
    const app = createApp({ name: "probe" });
    const response = await app.fetch(
      new Request(`${ORIGIN}/mcp`, { method: "POST", body: "{}" }),
      { HITCH_ENVIRONMENT: "staging", HITCH_APP_NAME: "probe" },
      {
        waitUntil() {},
        passThroughOnException() {},
        props: { hitch: { version: 1, requestId: "r_1", userId: "probe.u1", storage } },
      } as never,
    );
    expect(response.status).toBe(500);
    expect(await response.text()).toContain("ctx.props.hitch is malformed");
  });
});
