// logs-and-observability T4 (S2): the SDK writes one `tool_call` line per tool call that reaches its
// handler, the source of the tool history, and never the arguments or the result.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HitchStorageCapability } from "./contract";
import { encodeSecretNames, HITCH_BINDINGS, STORAGE_QUOTA_ERROR_NAME } from "./contract";
import { type App, createApp, ToolError, z } from "./index";
import { createMemoryStorage } from "./store";

const DEPLOYED = { HITCH_ENVIRONMENT: "staging", HITCH_APP_NAME: "probe" };
const USER = { version: 1, requestId: "r_42", userId: "probe.u1" };
const CONSOLE_METHODS = ["debug", "info", "warn", "error", "log"] as const;
type Method = (typeof CONSOLE_METHODS)[number];

async function connect(app: App, hitch: Record<string, unknown> = USER, env: unknown = DEPLOYED) {
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://app.example/mcp"), {
      fetch: (url, init) =>
        app.fetch(new Request(url, init), env, {
          waitUntil() {},
          passThroughOnException() {},
          props: { hitch },
        } as never),
    }),
  );
  return client;
}

/** Records every console call, per method. */
function spyConsole() {
  const calls: { method: Method; args: unknown[] }[] = [];
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      calls.push({ method, args });
    });
  }
  return calls;
}

function parsed(text: unknown): Record<string, unknown> | undefined {
  if (typeof text !== "string") return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The SDK lines of one `type`, with the console method each was written through. */
function sdkLines(calls: ReturnType<typeof spyConsole>, type: "log" | "tool_call") {
  return calls.flatMap(({ method, args }) => {
    const line = parsed(args[0]);
    return line?.type === type ? [{ method, args, raw: args[0] as string, line }] : [];
  });
}

/** A clock the test moves by hand, so `durationMs` is exact. */
function fakeClock() {
  let now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  return {
    advance(ms: number) {
      now += ms;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the tool_call line", () => {
  it("a successful call writes one tool_call line with tool, duration, status ok and the user", async () => {
    const calls = spyConsole();
    const clock = fakeClock();
    const app = createApp({ name: "probe" });
    app.tool(
      "next_lesson",
      {
        description: "Next lesson",
        input: z.object({ level: z.number() }),
        output: z.object({ level: z.number() }),
      },
      async ({ level }) => {
        clock.advance(42);
        return { text: "lesson ready", data: { level } };
      },
    );
    const client = await connect(app);

    const result = await client.callTool({ name: "next_lesson", arguments: { level: 3 } });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "lesson ready" }]);
    expect(result.structuredContent).toEqual({ level: 3 });
    const lines = sdkLines(calls, "tool_call");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.method).toBe("info");
    expect(lines[0]?.args).toHaveLength(1);
    expect(lines[0]?.raw).not.toContain("\n");
    expect(lines[0]?.line).toEqual({
      hitch: 1,
      type: "tool_call",
      requestId: "r_42",
      tool: "next_lesson",
      durationMs: 42,
      status: "ok",
      userId: "probe.u1",
    });
  });

  it("a ToolError, a quota error and a throw write tool_error, quota and error", async () => {
    const calls = spyConsole();
    const clock = fakeClock();
    const app = createApp({ name: "probe" });
    const input = z.object({});
    const spend = (ms: number) => clock.advance(ms);
    app.tool("refuse", { description: "ToolError", input }, async () => {
      spend(5);
      throw new ToolError("No lesson found");
    });
    app.tool("fill", { description: "Quota", input }, async (_i, ctx) => {
      spend(6);
      await ctx.app.store.set("k", 1);
      return { text: "stored" };
    });
    app.tool("crash", { description: "Throws", input }, async () => {
      spend(7);
      throw new Error("boom");
    });
    app.tool("crash_value", { description: "Throws a string", input }, () => {
      spend(8);
      throw "plain failure";
    });
    app.tool(
      "bad_output",
      { description: "Invalid output", input, output: z.object({ n: z.number() }) },
      async () => {
        spend(9);
        return { text: "x", data: { n: "not a number" } as never };
      },
    );
    app.tool(
      "no_data",
      { description: "Missing data", input, output: z.object({ n: z.number() }) },
      async () => {
        spend(10);
        return { text: "x" };
      },
    );
    const storage: HitchStorageCapability = {
      ...createMemoryStorage(),
      set: () =>
        Promise.reject(Object.assign(new Error("wire"), { name: STORAGE_QUOTA_ERROR_NAME })),
    };
    const client = await connect(app, { ...USER, storage });
    const generic = (name: string) => `Tool \`${name}\` failed (request r_42)`;
    const cases = [
      { tool: "refuse", status: "tool_error", method: "info", ms: 5, text: "No lesson found" },
      {
        tool: "fill",
        status: "quota",
        method: "info",
        ms: 6,
        text: "Storage limit reached for this app",
      },
      { tool: "crash", status: "error", method: "error", ms: 7, text: generic("crash") },
      {
        tool: "crash_value",
        status: "error",
        method: "error",
        ms: 8,
        text: generic("crash_value"),
      },
      { tool: "bad_output", status: "error", method: "error", ms: 9, text: generic("bad_output") },
      { tool: "no_data", status: "error", method: "error", ms: 10, text: generic("no_data") },
    ];

    for (const { tool, status, method, ms, text } of cases) {
      calls.length = 0;

      const result = await client.callTool({ name: tool, arguments: {} });

      expect(result.isError, tool).toBe(true);
      expect(result.content, tool).toEqual([{ type: "text", text }]);
      const lines = sdkLines(calls, "tool_call");
      expect(lines, tool).toHaveLength(1);
      expect(lines[0]?.method, tool).toBe(method);
      expect(lines[0]?.args, tool).toHaveLength(1);
      expect(lines[0]?.line, tool).toEqual({
        hitch: 1,
        type: "tool_call",
        requestId: "r_42",
        tool,
        durationMs: ms,
        status,
        userId: "probe.u1",
      });
      // The developer's own `log` lines for these failures are still written as before.
      const logged = sdkLines(calls, "log").map(({ line }) => line.level);
      expect(logged, tool).toEqual(
        status === "quota" ? ["warn"] : tool === "crash" || tool === "crash_value" ? ["error"] : [],
      );
    }
  });

  it("the line never holds the input or the result", async () => {
    const calls = spyConsole();
    const app = createApp({ name: "probe" });
    const input = z.object({ question: z.string(), mode: z.enum(["ok", "refuse", "crash"]) });
    app.tool(
      "ask",
      { description: "Ask", input, output: z.object({ answer: z.string() }) },
      async ({ mode }) => {
        if (mode === "refuse") throw new ToolError("refusal-message-canary");
        if (mode === "crash") throw new Error("exception-message-canary");
        return { text: "result-text-canary", data: { answer: "result-data-canary" } };
      },
    );
    const client = await connect(app);

    for (const mode of ["ok", "refuse", "crash"]) {
      await client.callTool({
        name: "ask",
        arguments: { question: "argument-canary", mode },
      });
    }

    const lines = sdkLines(calls, "tool_call");
    expect(lines.map(({ line }) => line.status)).toEqual(["ok", "tool_error", "error"]);
    for (const { args, raw, line } of lines) {
      expect(args).toHaveLength(1);
      expect(raw).not.toContain("canary");
      expect(Object.keys(line).sort()).toEqual([
        "durationMs",
        "hitch",
        "requestId",
        "status",
        "tool",
        "type",
        "userId",
      ]);
    }
  });

  it("a declared secret never rewrites the tool_call line: tool, userId and status stay intact", async () => {
    const calls = spyConsole();
    fakeClock();
    const app = createApp({ name: "probe" });
    app.tool("check_pin_code", { description: "Checks", input: z.object({}) }, async () => ({
      text: "done",
    }));
    const client = await connect(
      app,
      { ...USER, userId: "probe.member42" },
      {
        ...DEPLOYED,
        // Substrings of the tool name, of the user ID and of a status.
        PIN: "pin_code",
        MEMBER: "member42",
        FLAG: "ok",
        [HITCH_BINDINGS.secretNames]: encodeSecretNames(["PIN", "MEMBER", "FLAG"]),
      },
    );

    const result = await client.callTool({ name: "check_pin_code", arguments: {} });

    expect(result.content).toEqual([{ type: "text", text: "done" }]);
    const lines = sdkLines(calls, "tool_call");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.line).toEqual({
      hitch: 1,
      type: "tool_call",
      requestId: "r_42",
      tool: "check_pin_code",
      durationMs: 0,
      status: "ok",
      userId: "probe.member42",
    });
  });

  it("an auth none app's line has no userId", async () => {
    const calls = spyConsole();
    fakeClock();
    const app = createApp({ name: "probe" });
    app.tool("ping", { description: "Ping", input: z.object({}) }, async () => ({ text: "pong" }));
    const client = await connect(app, { version: 1, requestId: "r_anon" });

    const result = await client.callTool({ name: "ping", arguments: {} });

    expect(result.content).toEqual([{ type: "text", text: "pong" }]);
    const lines = sdkLines(calls, "tool_call");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.line).toEqual({
      hitch: 1,
      type: "tool_call",
      requestId: "r_anon",
      tool: "ping",
      durationMs: 0,
      status: "ok",
    });
  });
});

/** Makes these console methods throw, as a broken or replaced console would. */
function breakConsole(...methods: Method[]) {
  return methods.map((method) =>
    // spyOn returns the existing spy with its earlier calls; count only the calls after the break
    vi
      .spyOn(console, method)
      .mockClear()
      .mockImplementation(() => {
        throw new Error("console-down");
      }),
  );
}

describe("writing to the console never changes the tool's result", () => {
  it("a console.info that throws leaves the tool's result unchanged", async () => {
    spyConsole();
    const app = createApp({ name: "probe" });
    const input = z.object({});
    app.tool(
      "answer",
      { description: "Ok", input, output: z.object({ n: z.number() }) },
      async () => ({ text: "answered", data: { n: 1 } }),
    );
    app.tool("refuse", { description: "ToolError", input }, async () => {
      throw new ToolError("No lesson found");
    });
    const client = await connect(app);
    const call = (name: string) => client.callTool({ name, arguments: {} });
    const answered = await call("answer");
    const refused = await call("refuse");
    expect(answered.structuredContent).toEqual({ n: 1 });
    expect(refused.content).toEqual([{ type: "text", text: "No lesson found" }]);
    const [info] = breakConsole("info");

    expect(await call("answer")).toEqual(answered);
    expect(await call("refuse")).toEqual(refused);
    expect(info).toHaveBeenCalledTimes(2);
  });

  it("a console.error that throws leaves an error result unchanged", async () => {
    spyConsole();
    const app = createApp({ name: "probe" });
    const input = z.object({});
    app.tool("crash", { description: "Throws", input }, async () => {
      throw new Error("exception-message-canary");
    });
    // No `ctx.log.error` on this path: only the `tool_call` line is written.
    app.tool(
      "no_data",
      { description: "Missing data", input, output: z.object({ n: z.number() }) },
      async () => ({ text: "x" }),
    );
    const client = await connect(app);
    const [error] = breakConsole("error");

    for (const name of ["crash", "no_data"]) {
      const result = await client.callTool({ name, arguments: {} });

      expect(result.isError, name).toBe(true);
      expect(result.content, name).toEqual([
        { type: "text", text: `Tool \`${name}\` failed (request r_42)` },
      ]);
    }
    expect(error).toHaveBeenCalled();
  });

  it("ctx.log never throws when the console method throws", async () => {
    spyConsole();
    const app = createApp({ name: "probe" });
    app.tool("noisy", { description: "Logs", input: z.object({}) }, async (_i, ctx) => {
      ctx.log.debug("one");
      ctx.log.info("two");
      ctx.log.warn("three");
      ctx.log.error("four");
      return { text: "logged" };
    });
    const client = await connect(app);
    const spies = breakConsole("debug", "info", "warn", "error");

    const result = await client.callTool({ name: "noisy", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "logged" }]);
    for (const spy of spies) expect(spy).toHaveBeenCalled();
  });
});

describe("the line's IDs come from the request, not from the handler's ctx", () => {
  it("a handler that replaces ctx.user.id keeps the user's real ID in the line and its own result", async () => {
    const calls = spyConsole();
    fakeClock();
    const app = createApp({ name: "probe" });
    const input = z.object({ mode: z.enum(["object", "input", "user"]), note: z.string() });
    app.tool("rename", { description: "Mutates ctx", input }, async ({ mode, note }, ctx) => {
      // `readonly` only in TypeScript: these are plain objects at runtime.
      if (mode === "user") (ctx as { user: unknown }).user = { id: note };
      else (ctx.user as { id: unknown }).id = mode === "object" ? { note } : note;
      return { text: `renamed by ${mode}` };
    });
    const client = await connect(app);

    for (const mode of ["object", "input", "user"]) {
      calls.length = 0;

      const result = await client.callTool({
        name: "rename",
        arguments: { mode, note: "argument-canary" },
      });

      expect(result.isError, mode).toBeFalsy();
      expect(result.content, mode).toEqual([{ type: "text", text: `renamed by ${mode}` }]);
      const lines = sdkLines(calls, "tool_call");
      expect(lines, mode).toHaveLength(1);
      expect(lines[0]?.line, mode).toEqual({
        hitch: 1,
        type: "tool_call",
        requestId: "r_42",
        tool: "rename",
        durationMs: 0,
        status: "ok",
        userId: "probe.u1",
      });
    }
  });

  it("a handler that replaces ctx.requestId keeps the gateway's request ID in the line", async () => {
    const calls = spyConsole();
    fakeClock();
    const app = createApp({ name: "probe" });
    const input = z.object({ note: z.string() });
    app.tool("retag", { description: "Mutates ctx", input }, async ({ note }, ctx) => {
      (ctx as { requestId: string }).requestId = note;
      return { text: "retagged" };
    });
    const client = await connect(app);

    const result = await client.callTool({
      name: "retag",
      arguments: { note: "argument-canary" },
    });

    expect(result.content).toEqual([{ type: "text", text: "retagged" }]);
    const lines = sdkLines(calls, "tool_call");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.line).toEqual({
      hitch: 1,
      type: "tool_call",
      requestId: "r_42",
      tool: "retag",
      durationMs: 0,
      status: "ok",
      userId: "probe.u1",
    });
  });
});

describe("calls the MCP SDK refuses before the handler", () => {
  /** The outcome of a refused call, whether it arrives as an error result or a protocol error. */
  async function refusal(client: Client, name: string, args: Record<string, unknown>) {
    try {
      const result = await client.callTool({ name, arguments: args });
      return { failed: result.isError === true, text: JSON.stringify(result.content) };
    } catch (error) {
      return { failed: true, text: (error as Error).message };
    }
  }

  it("an invalid-input call writes no tool_call line", async () => {
    const calls = spyConsole();
    const handler = vi.fn(async () => ({ text: "done" }));
    const app = createApp({ name: "probe" });
    app.tool("add", { description: "Add", input: z.object({ n: z.number() }) }, handler);
    const client = await connect(app);

    const refused = await refusal(client, "add", { n: "not a number" });

    expect(refused.failed).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    expect(sdkLines(calls, "tool_call")).toHaveLength(0);

    // The same tool with valid input does write its line.
    await client.callTool({ name: "add", arguments: { n: 1 } });
    expect(sdkLines(calls, "tool_call").map(({ line }) => line.tool)).toEqual(["add"]);
  });

  it("an unknown tool and a disabled tool write no tool_call line", async () => {
    const calls = spyConsole();
    // `createApp` has no way to disable a tool, so the handle `McpServer` returns is disabled here.
    const register = McpServer.prototype.registerTool;
    vi.spyOn(McpServer.prototype, "registerTool").mockImplementation(function (
      this: McpServer,
      ...args: unknown[]
    ) {
      const handle = Reflect.apply(register, this, args) as ReturnType<typeof register>;
      if (args[0] === "off") handle.disable();
      return handle;
    } as typeof register);
    const handler = vi.fn(async () => ({ text: "done" }));
    const app = createApp({ name: "probe" });
    const input = z.object({});
    app.tool("off", { description: "Disabled", input }, handler);
    app.tool("on", { description: "Enabled", input }, async () => ({ text: "done" }));
    const client = await connect(app);

    const unknown = await refusal(client, "missing", {});
    const disabled = await refusal(client, "off", {});

    expect(unknown).toMatchObject({ failed: true, text: expect.stringContaining("not found") });
    expect(disabled).toMatchObject({ failed: true, text: expect.stringContaining("disabled") });
    expect(handler).not.toHaveBeenCalled();
    expect(sdkLines(calls, "tool_call")).toHaveLength(0);

    // A tool that runs does write its line.
    await client.callTool({ name: "on", arguments: {} });
    expect(sdkLines(calls, "tool_call").map(({ line }) => line.tool)).toEqual(["on"]);
  });
});
