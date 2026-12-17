import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { deployManifestSchema } from "../server/contract-api";
import { run } from "./index";

// Interface under test: `run(argv, { cwd, stdout, stderr }): Promise<number>` exported from
// src/cli/index.ts. `hitch build [--out-dir <dir>]` writes `<out>/worker.mjs` (the one ES module)
// and `<out>/manifest.json` (exactly the deploy contract's manifest, what `hitch deploy` uploads
// next to it) and `<out>/build.json` (`{ widgets, buildId }`); the default out dir is
// `.hitch/build` under cwd (L23).
let project: Project;
beforeEach(() => {
  project = createProject();
});
afterEach(() => project.remove());

async function build(args: string[] = ["--out-dir", project.outDir]) {
  const io = capture();
  const code = await run(["build", ...args], { cwd: project.dir, ...io });
  return { code, out: io.out(), err: io.err() };
}
const bundle = () => readFileSync(join(project.outDir, "worker.mjs"), "utf8");
const manifest = () => JSON.parse(readFileSync(join(project.outDir, "manifest.json"), "utf8"));
const buildInfo = () => JSON.parse(readFileSync(join(project.outDir, "build.json"), "utf8"));
const THREE_FILES = ["build.json", "manifest.json", "worker.mjs"];

describe("hitch build", { timeout: 60_000 }, () => {
  it("builds the hello fixture into one ES module with inline widgets and no import() chunks", async () => {
    const { code, out, err } = await build();

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(readdirSync(project.outDir).sort()).toEqual(THREE_FILES);
    const js = bundle();
    expect(js).toContain("WIDGET_MARKER_GREETING");
    expect(js).toContain("WIDGET_MARKER_CARD");
    expect(js).toContain("--marker-card-css");
    expect(js).not.toMatch(/<script[^>]*\ssrc=/);
    expect(js).not.toMatch(/<link[^>]*rel=["']?stylesheet/);
    expect(js).not.toMatch(/\bimport\s*\(/);
    expect(js).not.toMatch(/^import\s[^;]*from\s*["']\.{1,2}\//m);
    expect(out.trim().split("\n")).toHaveLength(1);
    expect(out).toMatch(/Built hello/);
  });

  it("writes a manifest with the app's name, auth and secrets, and build.json with the widgets and build ID", async () => {
    await build();

    const m = manifest();
    expect(m.name).toBe("hello");
    expect(m.auth).toBe("hitch");
    expect(m.secrets).toEqual(["GREETING_SECRET"]);
    const info = buildInfo();
    expect(info.widgets).toEqual(["card", "greeting"]);
    expect(info.buildId).toMatch(/^[0-9a-f]{12,}$/);
    expect(bundle()).toContain(info.buildId);
  });

  it("writes manifest.json in exactly the deploy contract's shape, and build.json with exactly widgets and buildId", async () => {
    await build();

    const parsed = deployManifestSchema.safeParse(manifest());
    expect(parsed.success).toBe(true);
    // hitch build writes no git fields: deploy adds commit, branch and dirty (S12).
    const gitFields = ["commit", "branch", "dirty"];
    expect(Object.keys(manifest()).sort()).toEqual(
      Object.keys(deployManifestSchema.shape)
        .filter((key) => !gitFields.includes(key))
        .sort(),
    );
    expect(Object.keys(buildInfo()).sort()).toEqual(["buildId", "widgets"]);
  });

  it("leaves other files in the out dir untouched and no .hitch/pages behind", async () => {
    mkdirSync(project.outDir, { recursive: true });
    writeFileSync(join(project.outDir, "notes.txt"), "keep me");
    const { code } = await build();

    expect(code).toBe(0);
    expect(readdirSync(project.outDir).sort()).toEqual([...THREE_FILES, "notes.txt"].sort());
    expect(readFileSync(join(project.outDir, "notes.txt"), "utf8")).toBe("keep me");
    expect(existsSync(join(project.dir, ".hitch", "pages"))).toBe(false);
  });

  it("keeps the same buildId when nothing changes and changes it when a widget changes", async () => {
    await build();
    const first = buildInfo().buildId;
    await build();
    expect(buildInfo().buildId).toBe(first);

    project.write("widgets/greeting.ts", 'document.body.textContent = "WIDGET_MARKER_CHANGED";\n');
    await build();
    expect(buildInfo().buildId).not.toBe(first);
    expect(bundle()).toContain("WIDGET_MARKER_CHANGED");
  });

  it("leaves node:* imports external", async () => {
    await build();

    expect(bundle()).toMatch(/from\s*["']node:async_hooks["']/);
  });

  it("writes to .hitch/build under the working directory by default", async () => {
    const { code, out, err } = await build([]);

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toMatch(/^Built hello into \.hitch[\\/]build /);
    expect(readdirSync(join(project.dir, ".hitch", "build")).sort()).toEqual(THREE_FILES);
    expect(existsSync(join(project.dir, ".hitch", "pages"))).toBe(false);
  });

  it("refuses a stylesheet url() into public/, which would become a broken relative URL", async () => {
    project.write("public/logo.png", "png");
    project.write("widgets/card.css", ".logo { background: url(/logo.png); }\n");
    const { code, out, err } = await build();

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("widgets/card.css");
    expect(err).toContain("/logo.png");
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  });

  it("names the widget and the command when a widget fails to build", async () => {
    project.write("widgets/greeting.ts", 'import "./does-not-exist";\n');
    const { code, out, err } = await build();

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("greeting");
    expect(err).toContain("hitch build");
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  });
});

describe("hitch build, widget discovery (ADR 0023 D9)", { timeout: 60_000 }, () => {
  async function expectLiteralError(source: string, needle: string) {
    project.write("src/server.ts", source);
    const { code, out, err } = await build();
    const line = source.split("\n").findIndex((l) => l.includes(needle)) + 1;

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("app.widget needs a literal name and entry");
    expect(err).toContain(`src/server.ts:${line}`);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  }

  it("fails with the file and line when a widget name is not a string literal", async () => {
    const source = project
      .read("src/server.ts")
      .replace(
        'app.widget("card", { entry: "widgets/card.html" });',
        'const cardName = "card";\napp.widget(cardName, { entry: "widgets/card.html" });',
      );
    await expectLiteralError(source, "app.widget(cardName");
  });

  it("fails with the file and line when a widget entry is not a string literal", async () => {
    const source = project
      .read("src/server.ts")
      .replace(
        'app.widget("card", { entry: "widgets/card.html" });',
        'const cardEntry = "widgets/card.html";\napp.widget("card", { entry: cardEntry });',
      );
    await expectLiteralError(source, 'app.widget("card", { entry: cardEntry');
  });
});

describe("hitch build, widget scan skips literals (F12)", { timeout: 60_000 }, () => {
  /** Adds `app.widget("extra", ...)` to the server and expects the build to find it. */
  async function expectFound(options: string) {
    project.write(
      "src/server.ts",
      `${project.read("src/server.ts")}\nconst c = "x";\napp.widget("extra", ${options});\n`,
    );
    const { code, out, err } = await build();

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toMatch(/Built hello/);
    expect(buildInfo().widgets).toEqual(["card", "extra", "greeting"]);
  }

  it("finds a widget whose options hold a regex literal with quotes and brackets", async () => {
    await expectFound('{ ...(/["\'(]/.test("a") ? {} : {}), entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose options hold a regex literal with // inside", async () => {
    await expectFound('{ ...(/\\/\\//.test("a") ? {} : {}), entry: "widgets/greeting.ts" }');
  });

  it("still treats a division as a division", async () => {
    await expectFound('{ ...{ n: 4 / 2 + 1 / 2 }, entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose options hold nested template literals", async () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: app source text the scanner reads
    await expectFound('{ ...{ t: `a ${`b ), ${c}`} d` }, entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose options hold a template expression with an object and a brace string", async () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: app source text the scanner reads
    await expectFound('{ ...{ t: `${ { a: "`" }.a } ), ` }, entry: "widgets/greeting.ts" }');
  });

  // D7 (L45): comments before a `/` are not the previous token.
  it("treats a division after a block comment as a division", async () => {
    await expectFound('{ ...{ n: 4 /* c */ / 2 }, entry: "widgets/greeting.ts" }');
  });

  it("treats a regex after a line comment as a regex", async () => {
    await expectFound('{ ...{ r: [ // list\n /[)]/ ] }, entry: "widgets/greeting.ts" }');
  });

  // tdd recheck of 32007a0 (L48): an escaped slash ending a regex is not a line comment, so a
  // division after it on the same line still divides (built at 239f0f4).
  it("finds a widget after a regex ending in an escaped slash and a division", async () => {
    await expectFound('{ ...{ r: /\\/\\//, n: f(4 / 2) }, entry: "widgets/greeting.ts" }');
  });

  // D8 (L45): each pins one scanner decision; the mutation that breaks it is in the Log (L46).
  it("finds a widget after a plain division (n: 4 / 2)", async () => {
    await expectFound('{ ...{ n: 4 / 2 }, entry: "widgets/greeting.ts" }');
  });

  it("finds a widget after a division following a closing parenthesis", async () => {
    await expectFound('{ ...{ n: (4) / 2 }, entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose options hold a regex after return", async () => {
    await expectFound('{ ...(function () { return /[(]/; })(), entry: "widgets/greeting.ts" }');
  });

  it("finds a widget after a division that is not closed on its line", async () => {
    await expectFound('{ ...{ n: [1][0]++ / 2 },\n entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose options hold a slash inside a regex class", async () => {
    await expectFound('{ ...{ r: /[/)]/ }, entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose template expression holds an object and a template", async () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: app source text the scanner reads
    await expectFound('{ ...{ t: `${ { a: 1 }.a + `)` }` }, entry: "widgets/greeting.ts" }');
  });

  it("finds a widget whose template holds a backslash-escaped backtick before a parenthesis", async () => {
    await expectFound('{ ...{ t: `a \\` ) b` }, entry: "widgets/greeting.ts" }');
  });
});

describe("hitch build, public/ URLs (F12, F13)", { timeout: 60_000 }, () => {
  async function expectRefusedUrl(file: string, url: string) {
    const { code, out, err } = await build();

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain(file);
    expect(err).toContain(url);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
    return err;
  }

  it("refuses an HTML widget's <img src> into public/", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><img src="/logo.png"></body></html>\n',
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  it("refuses an HTML widget's <link href> into public/", async () => {
    project.write("public/x.css", "a{}");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><head><link rel="icon" href="/x.css"></head><body></body></html>\n',
    );
    await expectRefusedUrl("widgets/card.html", "/x.css");
  });

  it("refuses a stylesheet url() with a ?query", async () => {
    project.write("public/logo.png", "png");
    project.write("widgets/card.css", ".logo { background: url(/logo.png?v=1); }\n");
    await expectRefusedUrl("widgets/card.css", "/logo.png");
  });

  it("refuses an HTML src with a #hash", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><img src="/logo.png#a"></body></html>\n',
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  // Native review R3-css-query-id-unscanned (L48): a stylesheet imported with a query still gets
  // checked; the module id then ends in "?inline", not ".css".
  it("refuses a url() into public/ in a stylesheet imported with ?inline", async () => {
    project.write("public/logo.png", "png");
    project.write("widgets/inline.css", ".logo { background: url(/logo.png); }\n");
    project.write(
      "widgets/greeting.ts",
      `import css from "./inline.css?inline";\n${project.read("widgets/greeting.ts")}\nvoid css;\n`,
    );
    await expectRefusedUrl("widgets/inline.css", "/logo.png");
  });

  it("keeps building when the URL is not a file in public/", async () => {
    project.write("widgets/card.css", ".logo { background: url(/missing.png?v=1); }\n");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><img src="/missing.png"></body></html>\n',
    );
    const { code, err } = await build();

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(true);
  });

  it("names the project-relative file and the URL, without the absolute path or a stack trace", async () => {
    project.write("public/logo.png", "png");
    project.write("widgets/card.css", ".logo { background: url(/logo.png); }\n");
    const err = await expectRefusedUrl("widgets/card.css", "/logo.png");

    expect(err).not.toContain(project.dir);
    expect(err).not.toMatch(/^\s+at /m);
  });

  // D1 (L45)
  it("refuses a url() in an HTML widget's inline <style>", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      "<!doctype html><html><head><style>.a { background: url(/logo.png); }</style></head><body></body></html>\n",
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  it("refuses a url() in an HTML widget's style attribute", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><div style="background:url(/logo.png)"></div></body></html>\n',
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  // D2 (L45)
  it("refuses an unquoted src", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      "<!doctype html><html><body><img src=/logo.png></body></html>\n",
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  it("refuses a srcset whose second candidate is in public/", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><img srcset="/a.png 1x, /logo.png 2x"></body></html>\n',
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  it("refuses a video poster", async () => {
    project.write("public/logo.png", "png");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><video poster="/logo.png"></video></body></html>\n',
    );
    await expectRefusedUrl("widgets/card.html", "/logo.png");
  });

  // D3 (L45)
  it.each([
    ["the site root with a hash", "/#top"],
    ["a folder in public/", "/docs/"],
  ])("keeps building when an href points at %s", async (_label, href) => {
    project.write("public/logo.png", "png");
    project.write("public/docs/index.txt", "x");
    project.write(
      "widgets/card.html",
      `<!doctype html><html><body><a href="${href}">link</a></body></html>\n`,
    );
    const { code, err } = await build();

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(true);
  });

  // D5 (L45)
  it("suggests the relative path from the referring file or removing the reference", async () => {
    project.write("public/vite.svg", "<svg/>");
    project.write(
      "widgets/card.html",
      '<!doctype html><html><body><img src="/vite.svg"></body></html>\n',
    );
    const err = await expectRefusedUrl("widgets/card.html", "/vite.svg");

    expect(err).toContain("../public/vite.svg");
    expect(err).toMatch(/remov/i);
    expect(err).not.toMatch(/import/i);
  });
});

describe("hitch build, ADR 0014 bans", { timeout: 60_000 }, () => {
  async function expectBan(extra: string, ...messages: RegExp[]) {
    project.write("src/server.ts", `${project.read("src/server.ts")}\n${extra}\n`);
    const { code, out, err } = await build();

    expect(code).toBe(1);
    expect(out).toBe("");
    for (const message of messages) expect(err).toMatch(message);
    expect(err).toContain("src/server.ts");
    expect(err).not.toContain(project.dir);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  }

  it("refuses a dynamic import()", async () => {
    project.write("src/lazy.ts", "export const lazy = 1;\n");
    await expectBan('export const load = () => import("./lazy.ts");', /dynamic import\(\)/i);
  });

  it("refuses a web worker", async () => {
    project.write("src/w.ts", "self.postMessage(1);\n");
    await expectBan(
      'export const w = () => new Worker(new URL("./w.ts", import.meta.url));',
      /web workers?/i,
      /instead/i,
    );
  });

  it("refuses a WebAssembly import", async () => {
    project.write("src/x.wasm", "\u0000asm\u0001\u0000\u0000\u0000");
    await expectBan(
      'import wasm from "./x.wasm";\nexport const m = wasm;',
      /WebAssembly/,
      /not supported/,
      /instead/i,
    );
  });
});

describe("hitch build, ADR 0014 bans in widget code", { timeout: 60_000 }, () => {
  it("refuses a web worker started from a widget, naming the widget file", async () => {
    project.write("widgets/w.ts", "self.postMessage(1);\n");
    project.write(
      "widgets/greeting.ts",
      `${project.read("widgets/greeting.ts")}\nexport const w = () => new Worker(new URL("./w.ts", import.meta.url));\n`,
    );
    const { code, out, err } = await build();

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toMatch(/web workers?/i);
    expect(err).toContain("widgets/greeting.ts");
    expect(err).not.toContain(project.dir);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  });

  it("refuses a widget build that emits a file besides its one HTML page", async () => {
    project.write("widgets/big.bin", "x".repeat(16));
    project.write(
      "widgets/greeting.ts",
      `${project.read("widgets/greeting.ts")}\nexport const u = new URL("./big.bin?no-inline", import.meta.url).href;\n`,
    );
    const { code, out, err } = await build();

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain('"greeting"');
    expect(err).toMatch(/one self-contained HTML/i);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  });
});

describe("hitch build, out dir safety", () => {
  // The build replaces only its own three files in the out dir; it never deletes anything else.
  it.each([
    ["the project itself", "."],
    ["a source folder", "src"],
    ["a folder with its own hitch.json", "other"],
    ["the project's parent folder", ".."],
  ])("builds into %s and deletes nothing else", async (_label, outDir) => {
    mkdirSync(join(project.dir, "other"), { recursive: true });
    writeFileSync(join(project.dir, "other", "hitch.json"), "{}\n");
    const kept = ["hitch.json", "src/server.ts", "widgets/card.css", "other/hitch.json"];
    const before = kept.map((f) => readFileSync(join(project.dir, f), "utf8"));

    const r = await build(["--out-dir", outDir]);

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(kept.map((f) => readFileSync(join(project.dir, f), "utf8"))).toEqual(before);
    expect(existsSync(join(project.dir, outDir, "worker.mjs"))).toBe(true);
  });
});
