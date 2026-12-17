import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Call,
  fakeFetch,
  header,
  jsonResponse,
  loadSdkVersion,
  type Scratch,
  scratch,
} from "../../test/fixtures/cli-api";
import { capture, createProject } from "../../test/fixtures/cli-project";
import { run } from "./index";

// A 70-character hostname, so the 64-character cut is actually exercised.
const LONG_HOSTNAME = vi.hoisted(() => "h".repeat(70));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  hostname: () => LONG_HOSTNAME,
}));

// S2: the CLI names itself in User-Agent (the dashboard derives the device label from it) and
// sends the hostname as the sign-in's name (ADR 0027 D4).
const TOKEN = "test-deploy-token-value";
const START = {
  handle: "test-handle-1",
  userCode: "WDJB-MJHT",
  verificationUri: "https://github.com/login/device",
  expiresIn: 900,
  interval: 5,
};

let s: Scratch;
afterEach(() => s?.remove());

async function login() {
  s = scratch();
  const fake = fakeFetch((call: Call) =>
    call.url.endsWith("/login/start")
      ? jsonResponse(200, START)
      : jsonResponse(200, { status: "complete", token: "test-new-hitch-token" }),
  );
  const io = capture();
  const code = await run(["login"], { ...io, cwd: process.cwd(), env: s.env(), fetch: fake.fetch });
  return { code, out: io.out(), err: io.err(), calls: fake.calls };
}

describe("the CLI's User-Agent (S2)", () => {
  it("every request sends User-Agent hitch/<sdkVersion> (<platform>)", async () => {
    const version = (await loadSdkVersion()).sdkVersion();

    const r = await login();

    expect(r.calls).toHaveLength(2);
    for (const call of r.calls) {
      expect(header(call.init, "user-agent")).toBe(`hitch/${version} (${process.platform})`);
    }
  });

  it("a signed request sends it too, next to the bearer token", async () => {
    s = scratch();
    const project = createProject();
    try {
      const fake = fakeFetch(() =>
        jsonResponse(201, {
          url: "https://hello.hitchhub.org/mcp",
          deploymentId: "d",
          previousAuth: null,
        }),
      );
      const io = capture();
      await run(["deploy"], {
        ...io,
        cwd: project.dir,
        env: s.env({ HITCH_TOKEN: TOKEN }),
        fetch: fake.fetch,
      });

      const init = fake.calls[0]?.init ?? {};
      expect(header(init, "user-agent")).toMatch(/^hitch\/\S+ \(\S+\)$/);
      expect(header(init, "authorization")).toBe(`Bearer ${TOKEN}`);
    } finally {
      project.remove();
    }
  });
});

describe("hitch login and the terminal's name (S2)", () => {
  it("sends the hostname, at most 64 characters, as name in the poll", async () => {
    const r = await login();

    const poll = r.calls.find((c) => c.url.endsWith("/login/poll"));
    const body = JSON.parse(String(poll?.init.body)) as { handle: string; name?: string };
    expect(body.handle).toBe("test-handle-1");
    expect(body.name).toBe("h".repeat(64));
  });

  it("still signs in as before: prints the code, stores the token, exits 0", async () => {
    const r = await login();

    expect(r.code).toBe(0);
    expect(r.out).toContain("enter the code WDJB-MJHT");
    expect(r.out).toContain("You are signed in to https://app.hitchhub.org/api.");
    expect(r.err).toBe("");
    const start = r.calls.find((c) => c.url.endsWith("/login/start"));
    expect(header(start?.init ?? {}, "authorization")).toBeNull();
  });
});
