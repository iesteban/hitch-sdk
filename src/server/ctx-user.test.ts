// S5: `ctx.user` is built from the gateway contract (`props.hitch.userId`) and, in development
// without a gateway, falls back to `{ id: "dev-user" }` (docs/sdk-design.md §3.1, §7, §11).
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { createApp, z } from "./index";

const ORIGIN = "http://localhost";

interface GatewayProps {
  hitch?: { version: number; requestId: string; userId?: string };
}

function probeApp() {
  const app = createApp({ name: "probe" });
  app.tool(
    "inspect",
    { description: "Reports what ctx carries", input: z.object({}) },
    (_i, ctx) => {
      const seen = ctx as unknown as { user?: unknown; requestId: string };
      return {
        text: JSON.stringify({
          hasUser: "user" in seen && seen.user !== undefined,
          user: seen.user ?? null,
          requestId: seen.requestId,
        }),
      };
    },
  );
  return app;
}

async function inspect(options: { env?: unknown; props?: GatewayProps } = {}) {
  const app = probeApp();
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      app.fetch(
        new Request(url, init),
        options.env ?? {},
        options.props === undefined
          ? createExecutionContext()
          : { waitUntil() {}, passThroughOnException() {}, props: options.props },
      ),
  });
  await client.connect(transport);
  const result = await client.callTool({ name: "inspect", arguments: {} });
  const text = (result.content as { text: string }[])[0]?.text ?? "";
  return JSON.parse(text) as { hasUser: boolean; user: unknown; requestId: string };
}

describe("S5 ctx.user", () => {
  it("sets ctx.user from props.hitch.userId", async () => {
    const seen = await inspect({
      props: { hitch: { version: 1, requestId: "r_1", userId: "hello.abc123" } },
    });

    expect(seen.user).toEqual({ id: "hello.abc123" });
  });

  it("leaves ctx.user undefined when props.hitch has no userId, and does not use dev-user", async () => {
    const seen = await inspect({ props: { hitch: { version: 1, requestId: "r_1" } } });

    expect(seen.hasUser).toBe(false);
    expect(seen.user).toBeNull();
  });

  it("leaves ctx.user undefined with props.hitch present in development without userId", async () => {
    const seen = await inspect({
      env: { HITCH_ENVIRONMENT: "development" },
      props: { hitch: { version: 1, requestId: "r_1" } },
    });

    expect(seen.user).toBeNull();
  });

  it("uses { id: 'dev-user' } in development when there is no props.hitch", async () => {
    const seen = await inspect();

    expect(seen.user).toEqual({ id: "dev-user" });
  });

  it("uses dev-user when HITCH_ENVIRONMENT is explicitly development and there are no props", async () => {
    const seen = await inspect({ env: { HITCH_ENVIRONMENT: "development" } });

    expect(seen.user).toEqual({ id: "dev-user" });
  });

  it("never hands out dev-user outside development: no props.hitch is a 500 configuration error", async () => {
    const response = await probeApp().fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
      { HITCH_ENVIRONMENT: "production" },
      createExecutionContext(),
    );
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).toContain("this app must run behind the Hitch gateway");
    expect(body).not.toContain("dev-user");
  });

  it("keeps taking ctx.requestId from props.hitch.requestId alongside ctx.user", async () => {
    const seen = await inspect({
      props: { hitch: { version: 1, requestId: "r_123", userId: "hello.abc123" } },
    });

    expect(seen.requestId).toBe("r_123");
  });
});
