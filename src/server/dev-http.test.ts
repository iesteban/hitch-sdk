import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "./index";

const MCP = "http://localhost/mcp";
const LIST = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/list",
  params: {
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  },
};

function app() {
  return createApp({ name: "probe" });
}

function post(url: string, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(LIST),
  });
}

describe("development-mode Host and Origin check", () => {
  it("development mode answers 403 to Host evil.example", async () => {
    const request = post(MCP);
    request.headers.set("host", "evil.example");

    const response = await app().fetch(request, {}, createExecutionContext());

    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(await response.text()).not.toContain('"result"');
  });

  it("development mode answers 403 to Origin https://evil.example", async () => {
    const response = await app().fetch(
      post(MCP, { origin: "https://evil.example" }),
      { HITCH_ENVIRONMENT: "development" },
      createExecutionContext(),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("a request without Origin from localhost passes", async () => {
    const response = await app().fetch(post(MCP), {}, createExecutionContext());

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"result"');
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("a built Request with no Host is checked by its URL", async () => {
    const outside = post("https://evil.example/mcp");
    expect(outside.headers.get("host")).toBeNull();

    const rejected = await app().fetch(outside, {}, createExecutionContext());
    const accepted = await app().fetch(
      post("http://127.0.0.1:8787/mcp"),
      {},
      createExecutionContext(),
    );

    expect(rejected.status).toBe(403);
    expect(accepted.status).toBe(200);
  });

  it("OPTIONS from http://localhost:6274 gets 204 with the CORS headers, and the response echoes that origin", async () => {
    const origin = "http://localhost:6274";
    const preflight = await app().fetch(
      new Request(MCP, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type, x-custom-probe",
        },
      }),
      {},
      createExecutionContext(),
    );

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-methods")).toBe(
      "GET, POST, DELETE, OPTIONS",
    );
    const allowed = (preflight.headers.get("access-control-allow-headers") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase());
    for (const name of [
      "content-type",
      "accept",
      "authorization",
      "mcp-protocol-version",
      "mcp-session-id",
      "mcp-method",
      "mcp-name",
      "x-custom-probe",
    ]) {
      expect(allowed).toContain(name);
    }
    expect(new Set(allowed).size).toBe(allowed.length);
    expect(preflight.headers.get("access-control-expose-headers")).toBe("mcp-session-id");
    expect(preflight.headers.get("vary")?.toLowerCase()).toContain("origin");

    const actual = await app().fetch(post(MCP, { origin }), {}, createExecutionContext());
    expect(actual.status).toBe(200);
    expect(actual.headers.get("access-control-allow-origin")).toBe(origin);
    expect(actual.headers.get("vary")?.toLowerCase()).toContain("origin");
    expect(actual.headers.get("access-control-expose-headers")).toBe("mcp-session-id");
  });

  it("an OPTIONS preflight from a non-loopback Origin gets 403, never a CORS answer", async () => {
    const response = await app().fetch(
      new Request(MCP, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
      }),
      {},
      createExecutionContext(),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("a deployed app (HITCH_ENVIRONMENT=production with props) is unchanged", async () => {
    const props = { hitch: { version: 1, requestId: "r_prod" } };
    const ctx = { waitUntil() {}, passThroughOnException() {}, props } as never;
    const env = { HITCH_ENVIRONMENT: "production" };

    const outsideHost = await app().fetch(
      post("https://probe.example.com/mcp", { origin: "https://evil.example" }),
      env,
      ctx,
    );
    const preflight = await app().fetch(
      new Request("https://probe.example.com/mcp", {
        method: "OPTIONS",
        headers: { origin: "http://localhost:6274" },
      }),
      env,
      ctx,
    );

    expect(outsideHost.status).toBe(200);
    expect(await outsideHost.text()).toContain('"result"');
    expect(outsideHost.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.status).toBe(405);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("props.hitch present with HITCH_ENVIRONMENT unset is a deployed app, whatever the Origin", async () => {
    const props = { hitch: { version: 1, requestId: "r_gateway" } };
    const ctx = { waitUntil() {}, passThroughOnException() {}, props } as never;

    const response = await app().fetch(
      post("https://probe.example.com/mcp", { origin: "https://evil.example" }),
      {},
      ctx,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("in development a configuration error still carries the CORS headers of a loopback Origin", async () => {
    const origin = "http://localhost:6274";

    const response = await app().fetch(
      post(MCP, { origin }),
      { HITCH_APP_NAME: "another-app" },
      createExecutionContext(),
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
  });

  it("an empty Origin is treated as absent", async () => {
    const actual = await app().fetch(post(MCP, { origin: "" }), {}, createExecutionContext());
    const preflight = await app().fetch(
      new Request(MCP, {
        method: "OPTIONS",
        headers: { origin: "", "access-control-request-method": "POST" },
      }),
      {},
      createExecutionContext(),
    );

    expect(actual.status).toBe(200);
    expect(actual.headers.get("access-control-allow-origin")).toBeNull();
    expect(actual.headers.get("vary")?.toLowerCase() ?? "").not.toContain("origin");
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.headers.get("access-control-allow-methods")).toBeNull();
  });

  it("an OPTIONS without Origin gets 204 and no CORS answer", async () => {
    const response = await app().fetch(
      new Request(MCP, { method: "OPTIONS" }),
      {},
      createExecutionContext(),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  describe("loopback edge cases in development", () => {
    const cases: {
      name: string;
      headers: Record<string, string>;
      status: number;
      echo?: string;
    }[] = [
      { name: "Origin null", headers: { origin: "null" }, status: 403 },
      { name: "Origin file://", headers: { origin: "file://" }, status: 403 },
      {
        name: "Origin http://localhost.evil.example",
        headers: { origin: "http://localhost.evil.example" },
        status: 403,
      },
      { name: "Origin http://127.0.0.2", headers: { origin: "http://127.0.0.2" }, status: 403 },
      {
        name: "Origin http://[::1]:3000",
        headers: { origin: "http://[::1]:3000" },
        status: 200,
        echo: "http://[::1]:3000",
      },
      {
        name: "Host localhost.evil.example",
        headers: { host: "localhost.evil.example" },
        status: 403,
      },
      { name: "Host localhost.", headers: { host: "localhost." }, status: 403 },
      {
        name: "rebinding pair Host and Origin evil.example:8787",
        headers: { host: "evil.example:8787", origin: "http://evil.example:8787" },
        status: 403,
      },
    ];

    for (const c of cases) {
      it(`${c.name} answers ${c.status}`, async () => {
        const request = post(MCP);
        for (const [name, value] of Object.entries(c.headers)) request.headers.set(name, value);

        const response = await app().fetch(request, {}, createExecutionContext());

        expect(response.status).toBe(c.status);
        expect(response.headers.get("access-control-allow-origin")).toBe(c.echo ?? null);
      });
    }
  });
});
