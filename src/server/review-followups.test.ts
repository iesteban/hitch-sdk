// sdk-context T6f (L21): the development store's `list` checks `prefix` and `cursor` like the
// gateway's HitchStorage and orders keys by UTF-8 bytes like SQLite; a tool that throws a value
// whose string conversion fails still gets the generic tool error and one log line.
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type Store, z } from "./index";

const ORIGIN = "http://localhost";
const PREFIX_ERROR = "Store list prefix must be a string of at most 512 bytes (UTF-8)";
const CURSOR_ERROR = "Store list cursor must be a string of at most 512 bytes (UTF-8)";

type Ctx = { app: { store: Store } };

async function connect(app: ReturnType<typeof createApp>) {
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
}

/** Runs `probe` in a development-mode tool and returns its JSON result. */
async function inTool(probe: (ctx: Ctx) => Promise<unknown>): Promise<unknown> {
  const app = createApp({ name: "probe" });
  app.tool("run", { description: "Runs the probe", input: z.object({}) }, async (_i, ctx) => ({
    text: JSON.stringify((await probe(ctx as unknown as Ctx)) ?? null),
  }));
  const client = await connect(app);
  const out = (await client.callTool({ name: "run", arguments: {} })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  expect(out.isError ?? false).toBe(false);
  return JSON.parse(out.content[0]?.text ?? "null") as unknown;
}

async function rejection(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "resolved";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("development store list matches the gateway", () => {
  it("refuses a prefix or a cursor that isn't a string of at most 512 bytes", async () => {
    const result = await inTool(async (ctx) => {
      const list = (options: unknown) => ctx.app.store.list(options as never);
      return {
        prefixType: await rejection(() => list({ prefix: 1 })),
        prefixLong: await rejection(() => list({ prefix: "é".repeat(257) })),
        cursorType: await rejection(() => list({ cursor: 1 })),
        cursorLong: await rejection(() => list({ cursor: "x".repeat(513) })),
        prefixAtLimit: await rejection(() => list({ prefix: "x".repeat(512) })),
        emptyPrefix: await rejection(() => list({ prefix: "" })),
      };
    });
    expect(result).toEqual({
      prefixType: PREFIX_ERROR,
      prefixLong: PREFIX_ERROR,
      cursorType: CURSOR_ERROR,
      cursorLong: CURSOR_ERROR,
      prefixAtLimit: "resolved",
      emptyPrefix: "resolved",
    });
  });

  it("orders keys by UTF-8 bytes, as SQLite does, and pages by that order", async () => {
    // U+FFFD sorts before U+1F600 in UTF-8 (EF.. < F0..) but after it in UTF-16 (FFFD > D83D).
    const result = await inTool(async (ctx) => {
      for (const key of ["😀", "�", "a"]) await ctx.app.store.set(key, true);
      const all = await ctx.app.store.list();
      const first = await ctx.app.store.list({ limit: 2 });
      const rest = await ctx.app.store.list({ cursor: first.cursor });
      return { all, first, rest };
    });
    expect(result).toEqual({
      all: { keys: ["a", "�", "😀"] },
      first: { keys: ["a", "�"], cursor: "�" },
      rest: { keys: ["😀"] },
    });
  });
});

describe("a tool that throws a value that can't be turned into a string", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [
      "an object whose toString throws",
      () => ({
        toString() {
          throw new Error("no string");
        },
      }),
    ],
    ["a null-prototype object", () => Object.create(null) as object],
  ])("returns the generic tool error and logs one line for %s", async (_label, value) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp({ name: "probe" });
    app.tool("boom", { description: "Throws", input: z.object({}) }, () => {
      throw value();
    });
    const client = await connect(app);
    const out = (await client.callTool({ name: "boom", arguments: {} })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(out.isError).toBe(true);
    expect(out.content[0]?.text).toMatch(/^Tool `boom` failed \(request r_[0-9a-f-]+\)$/);
    const lines = errors.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes('"type":"log"'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      level: "error",
      message: "A non-Error value was thrown",
      fields: { tool: "boom" },
    });
  });

  it("still logs a thrown string as its own message", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createApp({ name: "probe" });
    app.tool("boom", { description: "Throws", input: z.object({}) }, () => {
      throw "plain failure";
    });
    const client = await connect(app);
    await client.callTool({ name: "boom", arguments: {} });
    const line = errors.mock.calls.map(([l]) => String(l)).find((l) => l.includes('"type":"log"'));
    expect(JSON.parse(line ?? "{}")).toMatchObject({ message: "plain failure" });
  });
});
