import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import assets from "../../test/fixtures/assets";
import { type App, createApp, type WidgetDefinition, z } from "./index";

const ORIGIN = "http://localhost";
const MIME = "text/html;profile=mcp-app";
const BASE = "https://cdn.example.com/a_7f3k/";
const production = { HITCH_ENVIRONMENT: "production" };
const props = { hitch: { version: 1, requestId: "r_1" } };

interface GatewayProps {
  hitch?: { version: number; requestId: string };
}

function executionContext(p?: GatewayProps) {
  if (p === undefined) return createExecutionContext();
  return { waitUntil() {}, passThroughOnException() {}, props: p };
}

async function connect(app: App, options: { env?: unknown; props?: GatewayProps } = {}) {
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      app.fetch(new Request(url, init), options.env ?? {}, executionContext(options.props)),
  });
  await client.connect(transport);
  return client;
}

function rawMcp(app: App, body: unknown, env: unknown = {}, p?: GatewayProps) {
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
    executionContext(p),
  );
}

const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

function widgetApp(lesson: Partial<WidgetDefinition> = {}, extra: string[] = []) {
  const app = createApp({ name: "lingo" });
  app.widget("lesson", { entry: "widgets/lesson.tsx", ...lesson });
  app.widget("card", { entry: "widgets/card.tsx" });
  for (const name of extra) app.widget(name, { entry: `widgets/${name}.tsx` });
  return app;
}

interface Ui {
  csp?: Record<string, string[] | undefined>;
  permissions?: Record<string, unknown>;
  prefersBorder?: boolean;
  domain?: string;
  preferredDisplayMode?: string;
  availableDisplayModes?: string[];
}
const uiOf = (meta: unknown) => (meta as { ui?: Ui } | undefined)?.ui;

async function read(client: Client, name: string) {
  const { contents } = await client.readResource({ uri: `ui://lingo/${name}` });
  return contents;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("S4 widget resources", () => {
  const declared: Partial<WidgetDefinition> = {
    csp: {
      connectDomains: ["https://api.example.com"],
      resourceDomains: ["https://fonts.example.com"],
      frameDomains: ["https://frames.example.com"],
      baseUriDomains: ["https://base.example.com"],
    },
    permissions: { camera: {} },
    prefersBorder: true,
  };

  it("lists each widget as ui://<app>/<widget> with the MCP Apps MIME type", async () => {
    const client = await connect(widgetApp());
    const { resources } = await client.listResources();

    const lesson = resources.find((r) => r.uri === "ui://lingo/lesson");
    const card = resources.find((r) => r.uri === "ui://lingo/card");
    expect(lesson?.mimeType).toBe(MIME);
    expect(card?.mimeType).toBe(MIME);
  });

  it("omits _meta.ui.csp on the list entry when nothing is declared", async () => {
    const client = await connect(widgetApp());
    const { resources } = await client.listResources();
    const entry = resources.find((r) => r.uri === "ui://lingo/lesson");

    expect(uiOf(entry?._meta)).not.toHaveProperty("csp");
  });

  it("repeats _meta.ui (csp, permissions, prefersBorder) on the list entry when declared", async () => {
    const client = await connect(widgetApp(declared));
    const { resources } = await client.listResources();
    const ui = uiOf(resources.find((r) => r.uri === "ui://lingo/lesson")?._meta);

    expect(ui?.csp?.connectDomains).toEqual(["https://api.example.com"]);
    expect(ui?.csp?.resourceDomains).toEqual(["https://fonts.example.com"]);
    expect(ui?.permissions).toEqual({ camera: {} });
    expect(ui?.prefersBorder).toBe(true);
  });

  it("reads a widget as its asset map html, byte for byte", async () => {
    const client = await connect(widgetApp());
    const contents = await read(client, "lesson");

    expect(contents).toHaveLength(1);
    const item = contents[0] as { uri: string; mimeType?: string; text?: string };
    expect(item.uri).toBe("ui://lingo/lesson");
    expect(item.mimeType).toBe(MIME);
    expect(item.text).toBe(assets.widgets.lesson.html);
  });

  it("lists exactly the declared resourceDomains on the list entry and read item, with HITCH_ASSET_BASE set", async () => {
    const client = await connect(widgetApp(declared), { env: { HITCH_ASSET_BASE: BASE } });
    const { resources } = await client.listResources();
    const entry = resources.find((r) => r.uri === "ui://lingo/lesson");
    const [item] = await read(client, "lesson");

    expect(entry).toBeDefined();
    expect(uiOf(entry?._meta)?.csp?.resourceDomains).toEqual(["https://fonts.example.com"]);
    expect(uiOf(item?._meta)?.csp?.resourceDomains).toEqual(["https://fonts.example.com"]);
  });

  it("serves an inline widget's html as-is, with no CDN origin even when HITCH_ASSET_BASE is set", async () => {
    const withDomain = widgetApp();
    const client = await connect(withDomain, { env: { HITCH_ASSET_BASE: BASE } });
    const [item] = await read(client, "card");

    expect(item?.uri).toBe("ui://lingo/card");
    expect(item?.mimeType).toBe(MIME);
    expect((item as { text?: string }).text).toBe(assets.widgets.card.html);
    const domains = uiOf(item?._meta)?.csp?.resourceDomains ?? [];
    expect(domains).not.toContain("https://cdn.example.com");
    expect(domains).toEqual([]);
  });

  it("keeps only declared resourceDomains on an inline widget", async () => {
    const app = createApp({ name: "lingo" });
    app.widget("lesson", { entry: "widgets/lesson.tsx" });
    app.widget("card", {
      entry: "widgets/card.tsx",
      csp: { resourceDomains: ["https://fonts.example.com"] },
    });
    const client = await connect(app, { env: { HITCH_ASSET_BASE: BASE } });
    const [item] = await read(client, "card");

    expect(uiOf(item?._meta)?.csp?.resourceDomains).toEqual(["https://fonts.example.com"]);
  });

  it("puts declared csp, permissions and prefersBorder on the read content item, and never domain", async () => {
    const client = await connect(widgetApp(declared));
    const [item] = await read(client, "lesson");
    const ui = uiOf(item?._meta);

    expect(ui?.csp?.connectDomains).toEqual(["https://api.example.com"]);
    expect(ui?.csp?.frameDomains).toEqual(["https://frames.example.com"]);
    expect(ui?.csp?.baseUriDomains).toEqual(["https://base.example.com"]);
    expect(ui?.permissions).toEqual({ camera: {} });
    expect(ui?.prefersBorder).toBe(true);
    expect(ui).not.toHaveProperty("domain");
  });

  it("omits what the widget doesn't declare, without empty arrays", async () => {
    const client = await connect(widgetApp());
    const [item] = await read(client, "lesson");
    const ui = uiOf(item?._meta);

    expect(ui).not.toHaveProperty("csp");
    expect(ui).not.toHaveProperty("permissions");
    expect(ui).not.toHaveProperty("prefersBorder");
    expect(ui).not.toHaveProperty("domain");
  });

  describe("preferredDisplayMode (S12)", () => {
    async function readAndList(app: App) {
      const client = await connect(app);
      const [item] = await read(client, "lesson");
      const { resources } = await client.listResources();
      const entry = resources.find((r) => r.uri === "ui://lingo/lesson");
      return { item, entry };
    }

    it("preferredDisplayMode fullscreen puts Claude's _meta.ui.preferredDisplayMode and ChatGPT's _meta[\"openai/ui\"] on the read content item, and neither on the list entry", async () => {
      const { item, entry } = await readAndList(widgetApp({ preferredDisplayMode: "fullscreen" }));

      expect(uiOf(item?._meta)?.preferredDisplayMode).toBe("fullscreen");
      expect(item?._meta?.["openai/ui"]).toEqual({ preferredDisplayMode: "fullscreen" });
      expect(entry?._meta).not.toHaveProperty("openai/ui");
      expect(uiOf(entry?._meta)).not.toHaveProperty("preferredDisplayMode");
    });

    it("preferredDisplayMode with csp, permissions and prefersBorder keeps the declared csp, permissions and prefersBorder", async () => {
      const { item, entry } = await readAndList(
        widgetApp({ ...declared, preferredDisplayMode: "fullscreen" }),
      );

      expect(item?._meta?.ui).toEqual({ ...declared, preferredDisplayMode: "fullscreen" });
      expect(item?._meta?.["openai/ui"]).toEqual({ preferredDisplayMode: "fullscreen" });
      expect(entry?._meta).toEqual({ ui: declared });
    });

    it('app.widget throws for preferredDisplayMode "inline" or "pip", naming the widget, the app and the value', () => {
      for (const value of ["inline", "pip"]) {
        const app = createApp({ name: "lingo" });
        const definition = {
          entry: "widgets/lesson.tsx",
          preferredDisplayMode: value,
        } as unknown as WidgetDefinition;

        expect(() => app.widget("lesson", definition)).toThrow(
          `Widget "lesson" in app "lingo": preferredDisplayMode must be "fullscreen" or left out, not "${value}".`,
        );
      }
    });

    it("without preferredDisplayMode, neither the read content item nor the list entry carries either key", async () => {
      const { item, entry } = await readAndList(widgetApp(declared));

      expect(item?._meta).not.toHaveProperty("openai/ui");
      expect(uiOf(item?._meta)).not.toHaveProperty("preferredDisplayMode");
      expect(entry?._meta).not.toHaveProperty("openai/ui");
      expect(uiOf(entry?._meta)).not.toHaveProperty("preferredDisplayMode");
      expect(item?._meta).toEqual({ ui: declared });
      expect(entry?._meta).toEqual({ ui: declared });
    });
  });
});

describe("displayModes (S2, S3)", () => {
  const declared: Partial<WidgetDefinition> = {
    csp: { connectDomains: ["https://api.example.com"] },
    permissions: { camera: {} },
    prefersBorder: true,
  };

  async function readAndList(app: App) {
    const client = await connect(app);
    const [item] = await read(client, "lesson");
    const { resources } = await client.listResources();
    const entry = resources.find((r) => r.uri === "ui://lingo/lesson");
    return { item, entry };
  }

  it('displayModes puts the list in _meta.ui.availableDisplayModes and _meta["openai/ui"].availableDisplayModes on the read content item, and neither on the list entry', async () => {
    const { item, entry } = await readAndList(
      widgetApp({ displayModes: ["inline", "fullscreen"] }),
    );

    expect(item?._meta?.ui).toEqual({ availableDisplayModes: ["inline", "fullscreen"] });
    expect(item?._meta?.["openai/ui"]).toEqual({ availableDisplayModes: ["inline", "fullscreen"] });
    expect(entry?._meta).not.toHaveProperty("openai/ui");
    expect(uiOf(entry?._meta)).not.toHaveProperty("availableDisplayModes");
  });

  it("displayModes with preferredDisplayMode writes both fields in both keys, keeping csp, permissions and prefersBorder", async () => {
    const { item, entry } = await readAndList(
      widgetApp({
        ...declared,
        displayModes: ["inline", "fullscreen"],
        preferredDisplayMode: "fullscreen",
      }),
    );

    expect(item?._meta?.ui).toEqual({
      ...declared,
      availableDisplayModes: ["inline", "fullscreen"],
      preferredDisplayMode: "fullscreen",
    });
    expect(item?._meta?.["openai/ui"]).toEqual({
      availableDisplayModes: ["inline", "fullscreen"],
      preferredDisplayMode: "fullscreen",
    });
    expect(entry?._meta).toEqual({ ui: declared });
  });

  it("pip stays in _meta.ui.availableDisplayModes and is left out of openai/ui's list, and openai/ui is absent when only pip is declared", async () => {
    const both = await readAndList(widgetApp({ displayModes: ["inline", "pip", "fullscreen"] }));
    expect(uiOf(both.item?._meta)).toEqual({
      availableDisplayModes: ["inline", "pip", "fullscreen"],
    });
    expect(both.item?._meta?.["openai/ui"]).toEqual({
      availableDisplayModes: ["inline", "fullscreen"],
    });

    const onlyPip = await readAndList(widgetApp({ displayModes: ["pip"] }));
    expect(uiOf(onlyPip.item?._meta)).toEqual({ availableDisplayModes: ["pip"] });
    expect(onlyPip.item?._meta).not.toHaveProperty("openai/ui");
  });

  it("preferredDisplayMode without displayModes writes no list in either key (S3)", async () => {
    const { item, entry } = await readAndList(widgetApp({ preferredDisplayMode: "fullscreen" }));

    expect(item?._meta?.ui).toEqual({ preferredDisplayMode: "fullscreen" });
    expect(item?._meta?.["openai/ui"]).toEqual({ preferredDisplayMode: "fullscreen" });
    expect(uiOf(item?._meta)).not.toHaveProperty("availableDisplayModes");
    expect(item?._meta?.["openai/ui"]).not.toHaveProperty("availableDisplayModes");
    expect(entry?._meta).not.toHaveProperty("openai/ui");
  });

  it("app.widget throws for displayModes that is empty, holds an unknown mode or repeats one, naming the widget, the app and the value", () => {
    const values: unknown[] = [[], ["inline", "sideways"], ["inline", "inline"], "inline"];
    for (const value of values) {
      const app = createApp({ name: "lingo" });
      const definition = {
        entry: "widgets/lesson.tsx",
        displayModes: value,
      } as unknown as WidgetDefinition;

      expect(() => app.widget("lesson", definition)).toThrow(
        `Widget "lesson" in app "lingo": displayModes must be a non-empty list of distinct modes, each "inline", "fullscreen" or "pip", not ${JSON.stringify(value)}.`,
      );
    }
  });

  it("app.widget throws when preferredDisplayMode is not in displayModes, naming both (S3)", () => {
    const app = createApp({ name: "lingo" });

    expect(() =>
      app.widget("lesson", {
        entry: "widgets/lesson.tsx",
        displayModes: ["inline", "pip"],
        preferredDisplayMode: "fullscreen",
      }),
    ).toThrow(
      'Widget "lesson" in app "lingo": preferredDisplayMode is "fullscreen" but displayModes is ["inline","pip"]. Add it to displayModes or remove preferredDisplayMode.',
    );
  });

  it("the list written is a copy: changing the developer's array after app.widget changes nothing served", async () => {
    const modes: ("inline" | "fullscreen" | "pip")[] = ["inline", "fullscreen"];
    const app = createApp({ name: "lingo" });
    app.widget("lesson", { entry: "widgets/lesson.tsx", displayModes: modes });
    app.widget("card", { entry: "widgets/card.tsx" });
    modes.push("pip");
    modes[0] = "pip";

    const { item } = await readAndList(app);

    expect(uiOf(item?._meta)).toEqual({ availableDisplayModes: ["inline", "fullscreen"] });
    expect(item?._meta?.["openai/ui"]).toEqual({ availableDisplayModes: ["inline", "fullscreen"] });
  });

  it("the definition stored is a copy: keys added to the developer's object after app.widget are neither validated nor served", async () => {
    const definition: { entry: string; displayModes?: string[] } = { entry: "widgets/lesson.tsx" };
    const app = createApp({ name: "lingo" });
    app.widget("lesson", definition as { entry: string });
    app.widget("card", { entry: "widgets/card.tsx" });
    definition.displayModes = ['x"><script>alert(1)</script>'];

    const { item } = await readAndList(app);

    expect(uiOf(item?._meta)).toEqual({});
    expect(item?._meta?.["openai/ui"]).toBeUndefined();
    expect((item as { text?: string } | undefined)?.text).toBe(assets.widgets.lesson.html);
  });

  it("a widget with displayModes is read with the hitch-display-modes element in its HTML; a widget without them is read byte for byte as the asset map holds it (S4)", async () => {
    const client = await connect(widgetApp({ displayModes: ["inline", "fullscreen"] }));
    const [lesson] = await read(client, "lesson");
    const [card] = await read(client, "card");

    // Right after the <head> start tag, nothing else changed, in the declared order.
    expect((lesson as { text?: string }).text).toBe(
      assets.widgets.lesson.html.replace(
        "<head>",
        '<head><meta name="hitch-display-modes" content="inline fullscreen">',
      ),
    );
    expect((card as { text?: string }).text).toBe(assets.widgets.card.html);

    const reordered = await connect(widgetApp({ displayModes: ["fullscreen", "inline"] }));
    const [again] = await read(reordered, "lesson");
    expect((again as { text?: string }).text).toContain(
      '<meta name="hitch-display-modes" content="fullscreen inline">',
    );
  });
});

describe("S6 request-time checks outside development", () => {
  it("answers 500 naming a registered widget that the asset map lacks", async () => {
    const app = widgetApp({}, ["ghost"]);
    const response = await rawMcp(app, ping, production, props);

    expect(response.status).toBe(500);
    expect(await response.text()).toContain("ghost");
  });

  it("needs no HITCH_ASSET_BASE: a production request without it is served", async () => {
    const client = await connect(widgetApp(), { env: production, props });
    const [item] = await read(client, "lesson");

    expect((item as { text?: string }).text).toBe(assets.widgets.lesson.html);
  });

  it.each([
    ["without a trailing slash", "https://cdn.example.com/a_7f3k"],
    ["not absolute", "/a_7f3k/"],
    ["http", "http://cdn.example.com/a/"],
  ])("ignores a HITCH_ASSET_BASE that is %s", async (_label, value) => {
    const client = await connect(widgetApp(), {
      env: { ...production, HITCH_ASSET_BASE: value },
      props,
    });
    const [item] = await read(client, "lesson");

    expect((item as { text?: string }).text).toBe(assets.widgets.lesson.html);
  });

  it("needs no HITCH_ASSET_BASE when every widget is inline", async () => {
    const app = createApp({ name: "lingo" });
    app.widget("card", { entry: "widgets/card.tsx" });
    const client = await connect(app, {
      env: { HITCH_ENVIRONMENT: "production" },
      props,
    });
    const [item] = await read(client, "card");

    expect((item as { text?: string }).text).toBe(assets.widgets.card.html);
  });

  it("answers 500 naming both names when HITCH_APP_NAME differs from createApp({ name })", async () => {
    const response = await rawMcp(
      widgetApp(),
      ping,
      { ...production, HITCH_APP_NAME: "other" },
      props,
    );
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(text).toContain("other");
    expect(text).toContain("lingo");
  });

  it("accepts a HITCH_APP_NAME equal to createApp({ name })", async () => {
    const client = await connect(widgetApp(), {
      env: { ...production, HITCH_APP_NAME: "lingo" },
      props,
    });
    const { resources } = await client.listResources();

    expect(resources.map((r) => r.uri).sort()).toEqual(
      ["ui://lingo/card", "ui://lingo/lesson"].sort(),
    );
  });
});

describe("S6 request-time checks in development", () => {
  it("answers 500 naming both names on a HITCH_APP_NAME mismatch", async () => {
    const response = await rawMcp(widgetApp(), ping, {
      HITCH_ASSET_BASE: BASE,
      HITCH_APP_NAME: "other",
    });
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(text).toContain("other");
    expect(text).toContain("lingo");
  });

  it("warns about a widget missing from the asset map, leaves it out of the list and fails its read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = await connect(widgetApp({}, ["ghost"]));
    const { resources } = await client.listResources();

    expect(resources.map((r) => r.uri)).not.toContain("ui://lingo/ghost");
    expect(resources.map((r) => r.uri)).toContain("ui://lingo/lesson");
    expect(warn.mock.calls.some((call) => call.join(" ").includes("ghost"))).toBe(true);
    await expect(read(client, "ghost")).rejects.toThrow();
  });

  it("serves every widget in development without HITCH_ASSET_BASE and without warnings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = await connect(widgetApp(), { env: {} });
    const { resources } = await client.listResources();
    const [item] = await read(client, "lesson");

    expect(resources.map((r) => r.uri).sort()).toEqual(
      ["ui://lingo/card", "ui://lingo/lesson"].sort(),
    );
    expect(warn).not.toHaveBeenCalled();
    expect((item as { text?: string }).text).toBe(assets.widgets.lesson.html);
  });
});

describe("T5 review fixes", () => {
  it("rejects a widget name that isn't URI-safe, at registration", () => {
    const app = createApp({ name: "lingo" });

    expect(() => app.widget("my widget", { entry: "widgets/x.tsx" })).toThrow(/widget name/i);
    expect(() => app.widget("my widget", { entry: "widgets/x.tsx" })).toThrow(/"my widget"/);
  });

  it.each(["My App", "my_app", "-app", "app-", "", "a".repeat(64)])(
    "rejects the app name %j, which isn't a lowercase DNS label",
    (name) => {
      expect(() => createApp({ name })).toThrow(/app name/i);
    },
  );

  it.each(["lingo", "my-app2", "a"])("accepts the app name %j", (name) => {
    expect(createApp({ name }).name).toBe(name);
  });

  it("drops resourceUri from a tool whose widget isn't served in development", async () => {
    const app = widgetApp({}, ["ghost"]);
    app.tool(
      "open_lesson",
      { description: "Opens the lesson", input: z.object({}), widget: "ghost" },
      () => ({ text: "ok" }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = await connect(app);
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "open_lesson");

    expect(uiOf(tool?._meta)?.["resourceUri" as keyof Ui]).toBeUndefined();
  });

  it("ignores any HITCH_ASSET_BASE in development: html as-is, no base in the content", async () => {
    const client = await connect(widgetApp(), {
      env: { HITCH_ASSET_BASE: 'http://localhost:5173/a"b/' },
    });
    const [item] = await read(client, "lesson");
    const text = (item as { text?: string }).text ?? "";

    expect(text).toBe(assets.widgets.lesson.html);
    expect(text).not.toContain("localhost:5173");
  });

  it("adds no CDN origin to the list entry's csp when HITCH_ASSET_BASE is set", async () => {
    const client = await connect(widgetApp(), { env: { HITCH_ASSET_BASE: BASE } });
    const { resources } = await client.listResources();

    expect(JSON.stringify(resources)).not.toContain("cdn.example.com");
  });

  it("does not advertise resources.listChanged, because widgets are fixed per deployment", async () => {
    const client = await connect(widgetApp());

    expect(client.getServerCapabilities()?.resources).toBeDefined();
    expect(client.getServerCapabilities()?.resources?.listChanged).not.toBe(true);
  });

  it("runs the request-time checks once per env: one warning for two requests", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = widgetApp({}, ["ghost"]);
    const env = { HITCH_ASSET_BASE: BASE };
    await (await connect(app, { env })).listResources();
    await (await connect(app, { env })).listResources();

    expect(warn.mock.calls.filter((call) => call.join(" ").includes("ghost"))).toHaveLength(1);
  });

  it("names the widget in the missing-from-asset-map 500", async () => {
    const response = await rawMcp(widgetApp({}, ["ghost"]), ping, production, props);

    expect(await response.text()).toContain('"ghost"');
  });

  it("repeats the whole declared _meta.ui on the list entry", async () => {
    const declaredUi = {
      csp: {
        connectDomains: ["https://api.example.com"],
        resourceDomains: ["https://fonts.example.com"],
        frameDomains: ["https://frames.example.com"],
        baseUriDomains: ["https://base.example.com"],
      },
      permissions: { camera: {} },
      prefersBorder: true,
    };
    const client = await connect(widgetApp(declaredUi));
    const { resources } = await client.listResources();
    const entry = resources.find((r) => r.uri === "ui://lingo/lesson");

    expect(uiOf(entry?._meta)).toEqual({
      ...declaredUi,
      csp: declaredUi.csp,
    });
  });

  it("answers the malformed-props 500 for a non-object ctx.props.hitch", async () => {
    const response = await rawMcp(widgetApp(), ping, production, {
      hitch: "r_1",
    } as unknown as GatewayProps);

    expect(await response.text()).toContain("ctx.props.hitch is malformed");
  });
});
