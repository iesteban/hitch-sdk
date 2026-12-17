import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { WIDGET_NAME_MESSAGES } from "../server/contract";
import { run } from "./index";

let project: Project;
beforeEach(() => {
  project = createProject();
});
afterEach(() => project.remove());

// F12 (hitch-deploy L27): one widget-name message, shared with the server.
describe("hitch build with a bad widget name (F12)", { timeout: 60_000 }, () => {
  it("prints the shared contract message", async () => {
    project.write(
      "src/server.ts",
      project.read("src/server.ts").replace('app.widget("card",', 'app.widget("my widget",'),
    );
    const io = capture();

    const code = await run(["build", "--out-dir", project.outDir], { cwd: project.dir, ...io });

    const line =
      project
        .read("src/server.ts")
        .split("\n")
        .findIndex((l) => l.includes('app.widget("my widget",')) + 1;

    expect(code).toBe(1);
    expect(line).toBeGreaterThan(0);
    // sdk-api review of T4a (L35): the location follows the name, not the end of the sentence.
    expect(io.err()).toContain(
      WIDGET_NAME_MESSAGES.invalid("my widget", `(src/server.ts:${line})`),
    );
    expect(io.err()).toMatch(/^Invalid widget name "my widget" \(src\/server\.ts:\d+\): /m);
  });
});
