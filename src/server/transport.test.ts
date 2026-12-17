import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { type App, createApp, ToolError, z } from "./index";

const ORIGIN = "http://localhost";

interface GatewayProps {
  hitch?: { version: number; requestId: string };
}

function executionContext(props?: GatewayProps) {
  if (props === undefined) return createExecutionContext();
  return { waitUntil() {}, passThroughOnException() {}, props };
}

async function connect(
  app: App,
  options: {
    env?: unknown;
    props?: GatewayProps;
    headers?: Record<string, string>;
    capabilities?: Record<string, unknown>;
  } = {},
) {
  const client = new Client(
    { name: "test", version: "1" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      ...(options.capabilities ? { capabilities: options.capabilities } : {}),
    },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) => {
      const request = new Request(url, init);
      for (const [key, value] of Object.entries(options.headers ?? {})) {
        request.headers.set(key, value);
      }
      return app.fetch(request, options.env ?? {}, executionContext(options.props));
    },
  });
  await client.connect(transport);
  return client;
}

function rawMcp(app: App, body: unknown, env: unknown = {}, props?: GatewayProps) {
  return app.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    }),
    env,
    executionContext(props),
  );
}

// The capabilities the hosts send (S11, L17).
const UI_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
};
const NO_UI_CAPABILITIES = { elicitation: { form: {}, url: {} }, roots: { listChanged: true } };
const HTML_ONLY_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html"] } },
};

function demoApp(options: { version?: string } = {}) {
  const app = createApp({ name: "lingo", ...options });
  app.widget("lesson", { entry: "widgets/lesson.tsx" });
  app.tool(
    "next_lesson",
    {
      title: "Next lesson",
      description: "Opens the lesson card",
      input: z.object({ language: z.string(), level: z.number().optional() }),
      output: z.object({ language: z.string() }),
      annotations: { readOnlyHint: true },
      widget: "lesson",
    },
    ({ language }) => ({ text: `Lesson in ${language}`, data: { language } }),
  );
  app.tool(
    "refresh",
    {
      description: "Refreshes the card",
      input: z.object({}),
      widget: "lesson",
      visibility: ["app"],
    },
    () => ({ text: "refreshed" }),
  );
  app.tool(
    "bad_output",
    { description: "Returns wrong data", input: z.object({}), output: z.object({ n: z.number() }) },
    () => ({
      text: "x",
      // Deliberately violates `output`.
      data: { n: "not a number" } as unknown as { n: number },
    }),
  );
  app.tool("missing", { description: "Not found", input: z.object({}) }, () => {
    throw new ToolError("No lesson found");
  });
  app.tool("boom", { description: "Crashes", input: z.object({}) }, () => {
    throw new Error("database password is hunter2");
  });
  app.tool(
    "whoami",
    { description: "Echoes the request id", input: z.object({}) },
    (_input, ctx) => ({
      text: `request ${ctx.requestId}`,
    }),
  );
  return app;
}

function textOf(result: { content?: unknown }) {
  return (result.content as { type: string; text: string }[])[0]?.text ?? "";
}

describe("S1 transport", () => {
  it("serves tools/list to a 2026-07-28 client", async () => {
    const client = await connect(demoApp(), { capabilities: UI_CAPABILITIES });
    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual(
      ["bad_output", "boom", "missing", "next_lesson", "refresh", "whoami"].sort(),
    );
  });

  it("answers 404 on paths other than /mcp", async () => {
    const app = demoApp();
    const post = await app.fetch(
      new Request(`${ORIGIN}/other`, { method: "POST", body: "{}" }),
      {},
      createExecutionContext(),
    );
    const root = await app.fetch(new Request(`${ORIGIN}/`), {}, createExecutionContext());

    expect(post.status).toBe(404);
    expect(root.status).toBe(404);
  });

  it("rejects a 2025-era initialize with an unsupported-protocol-version error and no session", async () => {
    const response = await rawMcp(demoApp(), {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "old", version: "1" },
      },
    });
    const text = await response.text();

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    expect(text.toLowerCase()).toMatch(/unsupported|protocol version/);
    expect(text).not.toContain('"serverInfo"');
  });

  it("reports the app name and the build ID as serverInfo", async () => {
    const client = await connect(demoApp());

    expect(client.getServerVersion()).toMatchObject({ name: "lingo", version: "b_test" });
  });

  it("reports createApp({ version }) as serverInfo.version when given", async () => {
    const client = await connect(demoApp({ version: "9.9.9" }));

    expect(client.getServerVersion()).toMatchObject({ name: "lingo", version: "9.9.9" });
  });
});

describe("S2 tool wire mapping", () => {
  async function listed() {
    const client = await connect(demoApp(), { capabilities: UI_CAPABILITIES });
    const { tools } = await client.listTools();
    const byName = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`tool ${name} not listed`);
      return tool;
    };
    return byName;
  }

  it("maps name, title, description and annotations", async () => {
    const tool = (await listed())("next_lesson");

    expect(tool.name).toBe("next_lesson");
    expect(tool.title).toBe("Next lesson");
    expect(tool.description).toBe("Opens the lesson card");
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("maps input to the JSON Schema inputSchema", async () => {
    const schema = (await listed())("next_lesson").inputSchema as {
      type: string;
      properties: Record<string, { type?: string }>;
      required?: string[];
    };

    expect(schema.type).toBe("object");
    expect(schema.properties.language?.type).toBe("string");
    expect(schema.properties.level?.type).toBe("number");
    expect(schema.required).toEqual(["language"]);
  });

  it("maps output to outputSchema, and leaves it out when not declared", async () => {
    const byName = await listed();
    const schema = byName("next_lesson").outputSchema as {
      properties: Record<string, { type?: string }>;
    };

    expect(schema.properties.language?.type).toBe("string");
    expect(byName("whoami").outputSchema).toBeUndefined();
  });

  it("maps widget to _meta.ui.resourceUri", async () => {
    const tool = (await listed())("next_lesson");
    const ui = (tool._meta as { ui?: { resourceUri?: string } } | undefined)?.ui;

    expect(ui?.resourceUri).toBe("ui://lingo/lesson");
  });

  it("maps visibility to _meta.ui.visibility", async () => {
    const tool = (await listed())("refresh");
    const ui = (tool._meta as { ui?: { visibility?: string[] } } | undefined)?.ui;

    expect(ui?.visibility).toEqual(["app"]);
  });
});

describe("S3 results and errors", () => {
  async function call(name: string, args: Record<string, unknown> = {}) {
    const client = await connect(demoApp(), {
      props: { hitch: { version: 1, requestId: "r_123" } },
    });
    return client.callTool({ name, arguments: args });
  }

  it("returns text as the only content item and data as structuredContent", async () => {
    const result = await call("next_lesson", { language: "es" });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "Lesson in es" }]);
    expect(result.structuredContent).toEqual({ language: "es" });
  });

  it("answers a generic error when data does not match output", async () => {
    const result = await call("bad_output");

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Tool `bad_output` failed (request r_123)");
    expect(textOf(result)).not.toContain("Invalid structured content");
  });

  it("answers an error naming the invalid input field", async () => {
    const result = await call("next_lesson", { language: 42 });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("language");
  });

  it("shows a ToolError message as written", async () => {
    const result = await call("missing");

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "No lesson found" }]);
  });

  it("answers the generic error for any other throw, without leaking its message", async () => {
    const result = await call("boom");

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Tool `boom` failed (request r_123)");
    expect(textOf(result)).not.toContain("hunter2");
  });
});

describe("S11 app-only tools", () => {
  async function listedNames(capabilities?: Record<string, unknown>) {
    const client = await connect(demoApp(), capabilities ? { capabilities } : {});
    const { tools } = await client.listTools();
    return { tools, names: tools.map((t) => t.name) };
  }

  it("lists the app-only tool, with _meta.ui.visibility, to a client with the UI extension", async () => {
    const { tools, names } = await listedNames(UI_CAPABILITIES);
    const ui = (
      tools.find((t) => t.name === "refresh")?._meta as
        | { ui?: { visibility?: string[] } }
        | undefined
    )?.ui;

    expect(names).toContain("refresh");
    expect(ui?.visibility).toEqual(["app"]);
  });

  it("leaves the app-only tool out for a client without the UI extension, and lists the model-visible ones", async () => {
    const { tools, names } = await listedNames(NO_UI_CAPABILITIES);
    const ui = (
      tools.find((t) => t.name === "next_lesson")?._meta as
        | { ui?: { resourceUri?: string } }
        | undefined
    )?.ui;

    expect(names).not.toContain("refresh");
    expect(names.sort()).toEqual(["bad_output", "boom", "missing", "next_lesson", "whoami"]);
    expect(ui?.resourceUri).toBe("ui://lingo/lesson");
  });

  it("counts the UI extension with only text/html as no UI support", async () => {
    const { names } = await listedNames(HTML_ONLY_CAPABILITIES);

    expect(names).not.toContain("refresh");
    expect(names).toContain("next_lesson");
  });

  it("keeps listing tools whose visibility includes model to a client without the UI extension", async () => {
    const app = createApp({ name: "visibility" });
    const input = z.object({});
    const handler = () => ({ text: "ok" });
    app.tool("model_only", { description: "Model only.", input, visibility: ["model"] }, handler);
    app.tool("both", { description: "Both.", input, visibility: ["model", "app"] }, handler);
    app.tool("app_only", { description: "App only.", input, visibility: ["app"] }, handler);
    const client = await connect(app, { capabilities: NO_UI_CAPABILITIES });
    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual(["both", "model_only"]);
  });

  it("still rejects a tools/list without client capabilities with the envelope error", async () => {
    const response = await demoApp().fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
            },
          },
        }),
      }),
      {},
      createExecutionContext(),
    );
    const body = (await response.json()) as { error?: { code?: number } };

    expect(response.status).toBe(400);
    expect(body.error?.code).toBe(-32602);
  });

  it("lets a client without the UI extension call the app-only tool", async () => {
    const client = await connect(demoApp(), { capabilities: NO_UI_CAPABILITIES });
    const result = await client.callTool({ name: "refresh", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe("refreshed");
  });
});

describe("S7 gateway contract", () => {
  it("takes ctx.requestId from ctx.props.hitch.requestId", async () => {
    const client = await connect(demoApp(), {
      props: { hitch: { version: 1, requestId: "r_123" } },
    });
    const result = await client.callTool({ name: "whoami", arguments: {} });

    expect(textOf(result)).toBe("request r_123");
  });

  it("answers 500 outside development when ctx.props.hitch is missing", async () => {
    const response = await rawMcp(
      demoApp(),
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        HITCH_ENVIRONMENT: "production",
      },
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toContain("this app must run behind the Hitch gateway");
  });

  it("answers 500 naming the supported range for an unsupported contract version", async () => {
    const response = await rawMcp(
      demoApp(),
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { HITCH_ENVIRONMENT: "production" },
      { hitch: { version: 2, requestId: "r_123" } },
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toMatch(/version 2.*1|1.*version 2|supported.*1/i);
  });

  it("works in development without props and generates a request ID", async () => {
    const client = await connect(demoApp());
    const result = await client.callTool({ name: "whoami", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toMatch(/^request \S+$/);
  });

  it("ignores a hitch-request-id request header", async () => {
    const withProps = await connect(demoApp(), {
      props: { hitch: { version: 1, requestId: "r_123" } },
      headers: { "hitch-request-id": "forged" },
    });
    const dev = await connect(demoApp(), { headers: { "hitch-request-id": "forged" } });

    expect(textOf(await withProps.callTool({ name: "whoami", arguments: {} }))).toBe(
      "request r_123",
    );
    expect(textOf(await dev.callTool({ name: "whoami", arguments: {} }))).not.toContain("forged");
  });
});

describe("S1/S3 output and capabilities (review fixes)", () => {
  function outputApp() {
    const app = createApp({ name: "lingo" });
    app.tool(
      "extra_keys",
      {
        description: "Returns more than output",
        input: z.object({}),
        output: z.object({ n: z.number() }),
      },
      () => ({ text: "x", data: { n: 1, secret: "s" } as unknown as { n: number } }),
    );
    app.tool(
      "no_data",
      {
        description: "Returns no data although output accepts undefined (untyped JS)",
        input: z.object({}),
        output: z.object({ n: z.number() }).optional() as unknown as z.ZodType<{ n: number }>,
      },
      () => ({ text: "x" }),
    );
    return app;
  }

  it("sends structuredContent as parsed by output, without keys output doesn't declare", async () => {
    const client = await connect(outputApp());
    const result = await client.callTool({ name: "extra_keys", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ n: 1 });
  });

  it("answers the generic error when output is declared and the handler returns no data", async () => {
    const client = await connect(outputApp(), {
      props: { hitch: { version: 1, requestId: "r_123" } },
    });
    const result = await client.callTool({ name: "no_data", arguments: {} });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Tool `no_data` failed (request r_123)");
  });

  it("does not advertise tools.listChanged, because the tool list is fixed per deployment", async () => {
    const client = await connect(outputApp());

    expect(client.getServerCapabilities()?.tools?.listChanged).not.toBe(true);
  });
});

describe("S7 gateway contract (review fixes)", () => {
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  const production = { HITCH_ENVIRONMENT: "production" };

  it("serves a production request with valid props, taking ctx.requestId from them", async () => {
    const client = await connect(demoApp(), {
      env: production,
      props: { hitch: { version: 1, requestId: "r_123" } },
    });
    const result = await client.callTool({ name: "whoami", arguments: {} });

    expect(textOf(result)).toBe("request r_123");
  });

  it("treats HITCH_ENVIRONMENT=development as development", async () => {
    const client = await connect(demoApp(), { env: { HITCH_ENVIRONMENT: "development" } });
    const result = await client.callTool({ name: "whoami", arguments: {} });

    expect(result.isError).toBeFalsy();
  });

  it.each(["staging", ""])(
    "treats HITCH_ENVIRONMENT=%j as deployed: no props → 500",
    async (value) => {
      const response = await rawMcp(demoApp(), ping, { HITCH_ENVIRONMENT: value });

      expect(response.status).toBe(500);
      expect(await response.text()).toContain("this app must run behind the Hitch gateway");
    },
  );

  it("names the unsupported version and the supported one", async () => {
    const response = await rawMcp(demoApp(), ping, production, {
      hitch: { version: 2, requestId: "r_123" },
    });

    expect(await response.text()).toBe(
      "Unsupported Hitch gateway contract version 2; this SDK supports version 1.",
    );
  });

  it.each([
    ["no requestId", { version: 1 }],
    ["an empty requestId", { version: 1, requestId: "" }],
    ["a requestId with spaces", { version: 1, requestId: "r 1" }],
    ["a requestId over 128 characters", { version: 1, requestId: "r".repeat(129) }],
    ["an empty userId", { version: 1, requestId: "r_1", userId: "" }],
  ])("answers 500 for malformed props: %s", async (_label, hitch) => {
    const response = await rawMcp(demoApp(), ping, production, {
      hitch: hitch as unknown as { version: number; requestId: string },
    });

    expect(response.status).toBe(500);
    expect(await response.text()).toContain("ctx.props.hitch is malformed");
  });

  it("treats props.hitch = null as missing", async () => {
    const props = { hitch: null } as unknown as GatewayProps;
    const deployed = await rawMcp(demoApp(), ping, production, props);
    const dev = await connect(demoApp(), { props });

    expect(await deployed.text()).toContain("this app must run behind the Hitch gateway");
    expect((await dev.callTool({ name: "whoami", arguments: {} })).isError).toBeFalsy();
  });

  it("generates a distinct r_-prefixed request ID per request in development", async () => {
    const client = await connect(demoApp());
    const first = textOf(await client.callTool({ name: "whoami", arguments: {} }));
    const second = textOf(await client.callTool({ name: "whoami", arguments: {} }));

    expect(first).toMatch(/^request r_\S+$/);
    expect(second).toMatch(/^request r_\S+$/);
    expect(first).not.toBe(second);
  });

  it("keeps the contexts of concurrent requests apart", async () => {
    const app = demoApp();
    const [a, b] = await Promise.all([
      connect(app, { props: { hitch: { version: 1, requestId: "r_a" } } }),
      connect(app, { props: { hitch: { version: 1, requestId: "r_b" } } }),
    ]);
    const [ra, rb] = await Promise.all([
      a.callTool({ name: "whoami", arguments: {} }),
      b.callTool({ name: "whoami", arguments: {} }),
    ]);

    expect(textOf(ra)).toBe("request r_a");
    expect(textOf(rb)).toBe("request r_b");
  });
});
