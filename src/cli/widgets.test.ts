import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { run } from "./index";

let project: Project;
beforeEach(() => {
  project = createProject();
});
afterEach(() => project.remove());

const CARD = 'app.widget("card", { entry: "widgets/card.html" });';

async function build() {
  const io = capture();
  const code = await run(["build", "--out-dir", project.outDir], { cwd: project.dir, ...io });
  return { code, out: io.out(), err: io.err() };
}
const widgetsBuilt = (): string[] =>
  JSON.parse(readFileSync(join(project.outDir, "build.json"), "utf8")).widgets;
const withServer = (replace: (source: string) => string) =>
  project.write("src/server.ts", replace(project.read("src/server.ts")));

describe("hitch build, widget scan edge cases (ADR 0023 D9)", { timeout: 60_000 }, () => {
  it("finds a widget whose options have nested braces before entry", async () => {
    withServer((s) =>
      s.replace(
        CARD,
        'app.widget("card", { csp: { resourceDomains: ["https://cdn.example.com"] }, entry: "widgets/card.html" });',
      ),
    );
    const r = await build();

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(widgetsBuilt()).toEqual(["card", "greeting"]);
  });

  it("counts a backtick literal without interpolation as a literal", async () => {
    withServer((s) => s.replace(CARD, "app.widget(`card`, { entry: `widgets/card.html` });"));
    const r = await build();

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(widgetsBuilt()).toEqual(["card", "greeting"]);
  });

  it("refuses the same widget name registered twice, naming both lines", async () => {
    withServer((s) => s.replace(CARD, `${CARD}\n${CARD}`));
    const lines = project
      .read("src/server.ts")
      .split("\n")
      .flatMap((line, i) => (line.includes(CARD) ? [i + 1] : []));
    const r = await build();

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain('"card"');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(r.err).toContain(`src/server.ts:${line}`);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  });

  it("refuses a widget name that breaks the widget name rule before using it in a path", async () => {
    withServer((s) =>
      s.replace(CARD, `${CARD}\napp.widget("../x", { entry: "widgets/greeting.ts" });`),
    );
    const r = await build();

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("../x");
    expect(r.err).toMatch(/widget name/i);
    expect(existsSync(join(project.dir, ".hitch", "x.html"))).toBe(false);
    expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
  });
});
