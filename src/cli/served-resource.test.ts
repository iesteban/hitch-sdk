import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { run } from "./index";

let project: Project;
beforeEach(() => {
  project = createProject();
});
afterEach(() => project.remove());

type Worker = { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> };

/** Builds the fixture, imports the built worker.mjs and reads one widget resource through MCP. */
async function readWidget(name: string) {
  const io = capture();
  const code = await run(["build", "--out-dir", project.outDir], { cwd: project.dir, ...io });
  expect(io.err()).toBe("");
  expect(code).toBe(0);

  const file = join(project.outDir, "worker.mjs");
  const worker = (await import(pathToFileURL(file).href)).default as Worker;
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} };
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: (url, init) => worker.fetch(new Request(url, init), {}, ctx),
    }),
  );
  const result = await client.readResource({ uri: `ui://hello/${name}` });
  await client.close();
  return { content: result.contents[0], built: readFileSync(file, "utf8") };
}

describe("the built worker serves its widgets", { timeout: 60_000 }, () => {
  it("answers resources/read with the ext-apps MIME type and the built widget HTML", async () => {
    const { content } = await readWidget("greeting");

    expect(content?.mimeType).toBe(RESOURCE_MIME_TYPE);
    const html = (content as { text: string }).text;
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("WIDGET_MARKER_GREETING");
    expect(html).not.toMatch(/<script[^>]*\ssrc=/);
  });

  it("gives a script-entry page a language, a title and a viewport (WCAG 2.2 SC 3.1.1)", async () => {
    const { content } = await readWidget("greeting");
    const html = (content as { text: string }).text;

    expect(html).toContain('<html lang="en">');
    expect(html).toMatch(/<title>[^<]*greeting[^<]*<\/title>/);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1"');
  });

  it("a built widget whose app.widget declares displayModes is served with the hitch-display-modes element, as hitch dev and hitch deploy serve it (S4)", async () => {
    project.write(
      "src/server.ts",
      project
        .read("src/server.ts")
        .replace(
          'app.widget("greeting", { entry: "widgets/greeting.ts" })',
          'app.widget("greeting", { entry: "widgets/greeting.ts", displayModes: ["inline", "fullscreen"] })',
        ),
    );
    const element = '<meta name="hitch-display-modes" content="inline fullscreen">';

    const greeting = (await readWidget("greeting")).content as { text: string };
    const card = (await readWidget("card")).content as { text: string };

    expect(greeting.text).toMatch(/^<!doctype html>/i);
    const head = /<head(\s[^>]*)?>/i.exec(greeting.text);
    expect(head).not.toBeNull();
    // Right after the <head> start tag, once.
    expect(greeting.text.slice((head?.index ?? 0) + (head?.[0].length ?? 0))).toMatch(
      new RegExp(`^${element}`),
    );
    expect(greeting.text.split("hitch-display-modes")).toHaveLength(2);
    expect(greeting.text).toContain("WIDGET_MARKER_GREETING");
    expect(card.text).not.toContain("hitch-display-modes");
  });

  it("includes no modulepreload polyfill in the built pages", async () => {
    const greeting = (await readWidget("greeting")).content as { text: string };
    const card = (await readWidget("card")).content as { text: string };

    expect(greeting.text).not.toContain("modulepreload");
    expect(card.text).not.toContain("modulepreload");
  });

  it("serves a widget named __proto__, which an ordinary object would drop", async () => {
    project.write(
      "src/server.ts",
      project.read("src/server.ts").replace('app.widget("card",', 'app.widget("__proto__",'),
    );
    const { content } = await readWidget("__proto__");

    expect(content?.mimeType).toBe(RESOURCE_MIME_TYPE);
    expect((content as { text: string }).text).toMatch(/^<!doctype html>/i);
    const built = JSON.parse(readFileSync(join(project.outDir, "build.json"), "utf8"));
    expect(built.widgets).toEqual(["__proto__", "greeting"]);
  });
});
