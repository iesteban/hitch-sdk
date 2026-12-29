// logs-and-observability T4: `ctx.log` moves onto the SDK's internal writer; its lines don't change.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, z } from "./index";

const LEVELS = ["debug", "info", "warn", "error"] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ctx.log output", () => {
  it("each level writes the same text, as one argument, through the console method of that level", async () => {
    const written: { method: string; args: unknown[] }[] = [];
    for (const method of [...LEVELS, "log"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        // Only `ctx.log` lines: other SDK lines of the same call have another type.
        if (typeof args[0] === "string" && args[0].includes('"type":"log"')) {
          written.push({ method, args });
        }
      });
    }
    const app = createApp({ name: "probe" });
    app.tool("run", { description: "Logs", input: z.object({}) }, async (_i, ctx) => {
      for (const level of LEVELS) ctx.log[level]("key sk-secret-123", { n: 1 });
      return { text: "done" };
    });
    const client = new Client(
      { name: "test", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL("https://app.example/mcp"), {
        fetch: (url, init) =>
          app.fetch(
            new Request(url, init),
            { HITCH_ENVIRONMENT: "staging", API_KEY: "sk-secret-123" },
            {
              waitUntil() {},
              passThroughOnException() {},
              props: { hitch: { version: 1, requestId: "r_42" } },
            } as never,
          ),
      }),
    );

    await client.callTool({ name: "run", arguments: {} });

    expect(written.map(({ method }) => method)).toEqual([...LEVELS]);
    for (const { method, args } of written) {
      expect(args).toEqual([
        `{"hitch":1,"type":"log","requestId":"r_42","level":"${method}","message":"key [REDACTED]","fields":{"n":1}}`,
      ]);
    }
  });
});
