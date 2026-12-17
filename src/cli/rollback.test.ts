import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fakeFetch,
  header,
  jsonResponse,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { run } from "./index";

const API = "https://app.hitchhub.org/api";
const TOKEN = "test-deploy-token-value";
const URL_OUT = "https://hello.hitchhub.org/mcp";

let project: Project;
let s: Scratch;
beforeEach(() => {
  project = createProject();
  s = scratch();
});
afterEach(() => {
  project.remove();
  s.remove();
});

const rolledBack = (previousAuth: string | null = "hitch", auth = "hitch") =>
  jsonResponse(201, {
    url: URL_OUT,
    deploymentId: "dep-9",
    previousAuth,
    rolledBackTo: "dep-3",
    auth,
  });

async function rollback(
  argv: string[],
  respond: () => Response = () => rolledBack(),
  env: Record<string, string | undefined> = s.env({ HITCH_TOKEN: TOKEN }),
) {
  const io = capture();
  const fake = fakeFetch(respond);
  const code = await run(["rollback", ...argv], {
    ...io,
    cwd: project.dir,
    env,
    fetch: fake.fetch,
  });
  return { code, out: io.out(), err: io.err(), calls: fake.calls };
}

describe("hitch rollback (S7)", () => {
  it("hitch rollback posts to /apps/:name/rollbacks and warns when the auth mode changes", async () => {
    const r = await rollback(["dep-3"], () => rolledBack("none", "hitch"));

    expect(r.calls).toHaveLength(1);
    const call = r.calls[0];
    expect(call?.url).toBe(`${API}/apps/hello/rollbacks`);
    expect(call?.init.method).toBe("POST");
    expect(header(call?.init ?? {}, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(call?.init.redirect).toBe("manual");
    expect(JSON.parse(String(call?.init.body))).toEqual({ deploymentId: "dep-3" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Rolled back to dep-3 as dep-9.");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
    expect(r.err).toMatch(/every user has to reconnect/i);
    expect(r.err).toContain('"none"');
    expect(r.err).toContain('"hitch"');
  });

  it("without a deploymentId sends an empty body, and prints no warning when the auth mode is the same", async () => {
    const r = await rollback([]);

    expect(JSON.parse(String(r.calls[0]?.init.body))).toEqual({});
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it("sends the JSON content type and addresses the app by hitch.json's name", async () => {
    project.write(
      "hitch.json",
      JSON.stringify({ name: "other-app", entry: "src/server.ts", secrets: ["GREETING_SECRET"] }),
    );

    const r = await rollback([]);

    expect(r.calls[0]?.url).toBe(`${API}/apps/other-app/rollbacks`);
    expect(header(r.calls[0]?.init ?? {}, "content-type")).toBe("application/json");
  });

  it("hitch rollback with more than one argument exits 1 with the usage, before any request", async () => {
    const r = await rollback(["dep-1", "dep-2"]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("Usage: hitch");
  });

  it("hitch rollback with an unknown option exits 1 with the usage, before any request", async () => {
    const r = await rollback(["--force"]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("Usage: hitch");
  });

  it("rolls back when hitch.json's entry no longer exists: only the app's name is needed", async () => {
    project.write("hitch.json", JSON.stringify({ name: "hello", entry: "src/renamed.ts" }));

    const r = await rollback(["dep-3"]);

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.url).toBe(`${API}/apps/hello/rollbacks`);
    expect(r.out).toContain(URL_OUT);
  });

  it("an invalid app name in hitch.json still fails before any request", async () => {
    project.write("hitch.json", JSON.stringify({ name: "Not A Name", entry: "src/server.ts" }));

    const r = await rollback([]);

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("hitch.json");
  });

  it("without hitch.json it says so and sends nothing", async () => {
    const r = await (async () => {
      const io = capture();
      const fake = fakeFetch(() => rolledBack());
      const code = await run(["rollback"], {
        ...io,
        cwd: "/nonexistent-hitch-folder",
        env: s.env({ HITCH_TOKEN: TOKEN }),
        fetch: fake.fetch,
      });
      return { code, err: io.err(), calls: fake.calls };
    })();

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("hitch.json");
  });

  it("without a token tells the user to log in and sends nothing", async () => {
    const r = await rollback([], () => rolledBack(), s.env());

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("hitch login");
  });

  it("an API error prints its message on stderr, exits 1 and prints no URL", async () => {
    const r = await rollback(["dep-3"], () =>
      jsonResponse(409, {
        error: "rollback_unavailable",
        message: "That deployment's bundle is no longer stored.",
      }),
    );

    expect(r.code).toBe(1);
    expect(r.err).toContain("That deployment's bundle is no longer stored.");
    expect(r.out).not.toContain(URL_OUT);
  });

  it("a rejected token never prints the token", async () => {
    const r = await rollback([], () =>
      jsonResponse(401, { error: "unauthorized", message: "Unauthorized." }),
    );

    expect(r.code).toBe(1);
    expect(r.err).toContain("HITCH_TOKEN");
    expect(r.err).not.toContain(TOKEN);
  });

  it("an answer for another app's connector or a malformed one is not understood", async () => {
    const r = await rollback([], () => jsonResponse(201, { url: URL_OUT, deploymentId: "dep-9" }));

    expect(r.code).toBe(1);
    expect(r.err).toMatch(/doesn't understand/);
    expect(r.out).not.toContain("Rolled back");
  });

  it("a rollback that times out says it may still finish and to check the Deployments page, not that the API was unreachable", async () => {
    const r = await rollback(["dep-3"], () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });

    expect(r.code).toBe(1);
    expect(r.err).not.toContain("Couldn't reach");
    expect(r.err).toMatch(/may still finish/);
    expect(r.err).toMatch(/Deployments page/);
    expect(r.err).toMatch(/hitch rollback/);
    expect(r.err).toContain(API);
    expect(r.out).not.toContain("Rolled back");
  });

  it.each([
    ["another label", "https://other.hitchhub.org/mcp"],
    ["another path", "https://hello.hitchhub.org/"],
    ["a port", "https://hello.hitchhub.org:8443/mcp"],
    ["an ESC sequence", "https://hello.hitchhub.org/mcp\u001b[2K"],
  ])("an answer whose url has %s is not understood: exit 1, no URL printed", async (_n, url) => {
    const r = await rollback([], () =>
      jsonResponse(201, {
        url,
        deploymentId: "dep-9",
        previousAuth: "hitch",
        rolledBackTo: "dep-3",
        auth: "hitch",
      }),
    );

    expect(r.code).toBe(1);
    expect(r.err).toMatch(/doesn't understand/);
    expect(r.err).not.toContain("\u001b");
    expect(r.out).not.toContain("Rolled back");
    expect(r.out).not.toContain("/mcp");
  });

  it("the usage lists rollback", async () => {
    const io = capture();

    const code = await run(["--help"], { ...io, cwd: process.cwd(), env: {} });

    expect(code).toBe(0);
    expect(io.out()).toContain("rollback [deploymentId]");
    // Where the ID comes from, and what no ID means.
    expect(io.out()).toMatch(/Deployments page/);
    expect(io.out()).toMatch(/before the (current|live) one|live before/);
  });
});
