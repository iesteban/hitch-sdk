import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { APP_NAME_MESSAGES } from "../server/contract";
import { deployManifestSchema } from "../server/contract-api";
import { run } from "./index";

let project: Project;
beforeEach(() => {
  project = createProject();
});
afterEach(() => project.remove());

async function build() {
  const io = capture();
  const code = await run(["build", "--out-dir", project.outDir], { cwd: project.dir, ...io });
  return { code, out: io.out(), err: io.err() };
}

/** Every refusal is exit code 1, a message on stderr, nothing on stdout and nothing written. */
function expectRefused(r: { code: number; out: string; err: string }) {
  expect(r.code).toBe(1);
  expect(r.out).toBe("");
  expect(existsSync(join(project.outDir, "worker.mjs"))).toBe(false);
}

const manifestWith = (patch: Record<string, unknown>) =>
  JSON.stringify({ name: "hello", entry: "src/server.ts", auth: "hitch", ...patch }, null, 2);

describe("hitch build validates hitch.json", { timeout: 60_000 }, () => {
  it("refuses a missing hitch.json", async () => {
    rmSync(join(project.dir, "hitch.json"));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("hitch.json");
    expect(r.err).toMatch(/not found|missing|no hitch\.json/i);
  });

  it("refuses invalid JSON", async () => {
    project.write("hitch.json", '{ "name": "hello", ');
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("hitch.json");
    expect(r.err).toMatch(/valid JSON/i);
  });

  it("refuses a name that fails the contract's name rule, with the contract's message", async () => {
    project.write("hitch.json", manifestWith({ name: "Bad_Name" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain(APP_NAME_MESSAGES.invalid("Bad_Name"));
  });

  it("refuses a reserved name, with the contract's message", async () => {
    project.write("hitch.json", manifestWith({ name: "api" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain(APP_NAME_MESSAGES.reserved("api"));
  });

  it('refuses "auth": "app"', async () => {
    project.write("hitch.json", manifestWith({ auth: "app" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain('"auth": "app"');
    expect(r.err).toMatch(/not (yet )?(supported|accepted)|later feature/i);
  });

  it('refuses a "build" field (ADR 0023 D10)', async () => {
    project.write("hitch.json", manifestWith({ build: "npm run build" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain('hitch.json has "build", which Hitch doesn\'t run.');
    expect(r.err).toContain("predeploy");
  });

  it('refuses "auth": "app" with the deploy contract\'s own message', async () => {
    const contract = deployManifestSchema.safeParse({
      name: "hello",
      auth: "app",
      secrets: [],
      contractVersion: 1,
      sdkVersion: "1",
    });
    const expected = contract.success ? "" : (contract.error.issues[0]?.message ?? "");
    expect(expected).toContain('"app"');
    project.write("hitch.json", manifestWith({ auth: "app" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain(expected);
  });

  it('builds without "auth" and defaults it to "hitch"', async () => {
    project.write(
      "hitch.json",
      JSON.stringify({ name: "hello", entry: "src/server.ts", secrets: ["GREETING_SECRET"] }),
    );
    const r = await build();

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const manifest = JSON.parse(readFileSync(join(project.outDir, "manifest.json"), "utf8"));
    expect(manifest.auth).toBe("hitch");
  });

  it('refuses "auth": null instead of defaulting it', async () => {
    project.write("hitch.json", manifestWith({ auth: null }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("hitch.json");
    expect(r.err).toContain('"auth"');
  });

  it('names both auth modes when it refuses "auth": null', async () => {
    project.write("hitch.json", manifestWith({ auth: null }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain('"hitch"');
    expect(r.err).toContain('"none"');
  });

  it.each([
    ["an array", "[]"],
    ["a string", '"hello"'],
    ["null", "null"],
  ])("refuses a hitch.json that is %s, without asking for an auth mode", async (_label, text) => {
    project.write("hitch.json", text);
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("hitch.json");
    expect(r.err).toMatch(/JSON object/);
    expect(r.err).not.toMatch(/auth mode/i);
  });

  it("refuses an unknown top-level key, naming it", async () => {
    project.write("hitch.json", manifestWith({ secret: ["GREETING_SECRET"] }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain('"secret"');
  });

  it("names the field when a value has the wrong type", async () => {
    project.write("hitch.json", manifestWith({ secrets: "KEY" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("secrets");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
  ])("refuses an entry that is %s", async (_label, entry) => {
    const json = JSON.parse(manifestWith({}));
    if (entry === undefined) delete json.entry;
    else json.entry = entry;
    project.write("hitch.json", JSON.stringify(json));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("hitch.json");
    expect(r.err).toContain('"entry"');
  });

  it("refuses an entry that points to a file that doesn't exist, naming the path", async () => {
    project.write("hitch.json", manifestWith({ entry: "src/nope.ts" }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("src/nope.ts");
  });

  it.each([
    ["lower_case", "must be upper case"],
    ["HITCH_TOKEN", "HITCH_"],
    ["A".repeat(65), "longer than"],
  ])("refuses the invalid secret name %s", async (secret, message) => {
    project.write("hitch.json", manifestWith({ secrets: [secret] }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain(message);
    expect(r.err).toContain("secrets");
  });

  it("refuses a secret declared twice", async () => {
    project.write("hitch.json", manifestWith({ secrets: ["KEY", "KEY"] }));
    const r = await build();

    expectRefused(r);
    expect(r.err).toContain("declared twice");
  });
});
