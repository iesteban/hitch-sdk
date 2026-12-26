import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

const created = (previousAuth: string | null = null) =>
  jsonResponse(201, { url: URL_OUT, deploymentId: "dep-1", previousAuth });

const apiError = (status: number, error: string, message: string) =>
  jsonResponse(status, { error, message });

async function deploy(
  respond: () => Response,
  opts: { argv?: string[]; env?: Record<string, string | undefined> } = {},
) {
  const io = capture();
  const fake = fakeFetch(respond);
  const code = await run(opts.argv ?? ["deploy"], {
    ...io,
    cwd: project.dir,
    env: opts.env ?? s.env({ HITCH_TOKEN: TOKEN }),
    fetch: fake.fetch,
  });
  return { code, out: io.out(), err: io.err(), calls: fake.calls };
}

const buildFile = (name: string) => readFileSync(join(project.dir, ".hitch", "build", name));

/** What the server would see: the request's multipart body, decoded. */
async function parts(init: RequestInit): Promise<FormData> {
  return new Request("http://hitch.test/", {
    method: "POST",
    headers: init.headers ?? {},
    body: init.body as NonNullable<RequestInit["body"]>,
  }).formData();
}

describe("hitch deploy (S3, S12 The deploy request)", () => {
  it("builds first, with the same output as hitch build, then sends the request", async () => {
    const io = capture();
    await run(["build"], { ...io, cwd: project.dir });
    const buildLine = io.out().split("\n")[0];

    const r = await deploy(() => created());

    expect(r.code).toBe(0);
    expect(r.out.split("\n")[0]).toBe(buildLine);
    expect(buildLine).toMatch(/^Built hello into \.hitch[\\/]build /);
    expect(r.calls).toHaveLength(1);
  });

  it("a build error stops before any request and exits 1", async () => {
    project.write("hitch.json", JSON.stringify({ name: "Bad_Name", entry: "src/server.ts" }));

    const r = await deploy(() => created());

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("hitch.json");
    expect(r.out).not.toContain(URL_OUT);
  });

  it("sends one multipart request with the manifest and worker.mjs parts, signed with the bearer token", async () => {
    const r = await deploy(() => created());

    expect(r.calls).toHaveLength(1);
    const call = r.calls[0];
    expect(call?.url).toBe(`${API}/apps/hello/deployments`);
    expect(call?.init.method).toBe("POST");
    expect(header(call?.init ?? {}, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(call?.init.redirect).toBe("manual");
    const form = await parts(call?.init ?? {});
    expect([...form.keys()].sort()).toEqual(["manifest", "worker"]);
    const manifest = form.get("manifest") as File;
    const worker = form.get("worker") as File;
    expect(manifest.type).toBe("application/json");
    expect(Buffer.from(await manifest.arrayBuffer()).equals(buildFile("manifest.json"))).toBe(true);
    expect(worker.type).toBe("application/javascript+module");
    expect(worker.name).toBe("worker.mjs");
    expect(Buffer.from(await worker.arrayBuffer()).equals(buildFile("worker.mjs"))).toBe(true);
    expect(existsSync(join(project.dir, ".hitch", "build", "build.json"))).toBe(true);
  });

  it("addresses the app by hitch.json's name", async () => {
    project.write(
      "hitch.json",
      JSON.stringify({ name: "other-app", entry: "src/server.ts", secrets: ["GREETING_SECRET"] }),
    );

    const r = await deploy(() => created());

    expect(r.calls[0]?.url).toBe(`${API}/apps/other-app/deployments`);
  });

  it("prints https://<name>.<domain>/mcp as the last stdout line, alone, and exits 0", async () => {
    const r = await deploy(() => created());

    expect(r.code).toBe(0);
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
    expect(r.err).toBe("");
  });

  it("uses the stored token when HITCH_TOKEN is not set", async () => {
    const { storeToken } = await import("./credentials");
    storeToken(s.env(), API, "test-stored-token-value");

    const r = await deploy(() => created(), { env: s.env() });

    expect(r.code).toBe(0);
    expect(header(r.calls[0]?.init ?? {}, "authorization")).toBe("Bearer test-stored-token-value");
  });
});

describe("hitch deploy: the reconnect warning (S3, ADR 0018)", () => {
  it("warns that every user has to reconnect when the auth mode changes, and still ends with the URL", async () => {
    const r = await deploy(() => created("none"));

    expect(r.code).toBe(0);
    expect(r.out + r.err).toMatch(/every user has to reconnect/i);
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it.each([
    ["null (first deploy)", null],
    ["equal to the manifest's auth", "hitch"],
  ])("prints no warning when previousAuth is %s", async (_n, previousAuth) => {
    const r = await deploy(() => created(previousAuth));

    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toMatch(/reconnect/i);
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });
});

describe("hitch deploy: refusals before any request (S3, D10, E1)", () => {
  it('refuses "auth": "app" with a clear message and makes no request', async () => {
    project.write(
      "hitch.json",
      JSON.stringify({ name: "hello", entry: "src/server.ts", auth: "app" }),
    );

    const r = await deploy(() => created());

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain('"auth": "app"');
    expect(r.err).not.toContain("not available yet");
  });

  it("not signed in: sends nothing and says to run hitch login", async () => {
    const r = await deploy(() => created(), { env: s.env() });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain('Run "hitch login"');
    expect(r.err).toContain(API);
  });

  it.each([
    ["--help", ["deploy", "--help"]],
    ["--out-dir", ["deploy", "--out-dir", "x"]],
    ["a positional", ["deploy", "extra"]],
  ])("deploy with %s exits 1 with the usage, before building or any request", async (_n, argv) => {
    const r = await deploy(() => created(), { argv });

    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage: hitch");
    expect(r.err).not.toContain("not available yet");
    expect(r.out).toBe("");
    expect(r.calls).toHaveLength(0);
    expect(existsSync(join(project.dir, ".hitch"))).toBe(false);
  });
});

describe("hitch deploy: API errors in plain language (S3 Clear errors, S12 Errors)", () => {
  it.each([
    [
      409,
      "name_taken",
      'The name "hello" belongs to another account. Change "name" in hitch.json.',
    ],
    [400, "reserved_name", '"hello" is reserved. Pick another "name" in hitch.json.'],
    [
      400,
      "invalid_manifest",
      "The manifest is not valid: secrets must be uppercase. Fix hitch.json.",
    ],
    [
      413,
      "too_large",
      "The bundle is 12 MiB, over the 10 MiB limit. Remove dependencies you don't use.",
    ],
    [
      409,
      "deploy_in_progress",
      "Another deploy of this app is in progress. Wait for it to finish and try again.",
    ],
    [
      422,
      "check_failed",
      "The new version failed its check: it threw on start. The previous version is still live.",
    ],
  ])("%i %s prints the API's message, exits 1 and prints no URL", async (status, code, message) => {
    const r = await deploy(() => apiError(status, code, message));

    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
    expect(r.out).not.toContain(URL_OUT);
    expect(r.calls).toHaveLength(1);
  });

  it("401 unauthorized with a stored token says to run hitch login", async () => {
    const { storeToken } = await import("./credentials");
    storeToken(s.env(), API, "test-stored-token-value");

    const r = await deploy(() => apiError(401, "unauthorized", "No."), { env: s.env() });

    expect(r.code).toBe(1);
    expect(r.err).toContain('Run "hitch login"');
    expect(r.out).not.toContain(URL_OUT);
  });

  it("401 unauthorized with HITCH_TOKEN names HITCH_TOKEN", async () => {
    const r = await deploy(() => apiError(401, "unauthorized", "No."));

    expect(r.code).toBe(1);
    expect(r.err).toContain("HITCH_TOKEN");
  });

  it("a 201 that deployResponseSchema rejects names the API URL and the status", async () => {
    const r = await deploy(() => jsonResponse(201, { url: "not a url" }));

    expect(r.code).toBe(1);
    expect(r.err).toContain(API);
    expect(r.err).toContain("201");
  });

  it("never prints the token, on success or on failure", async () => {
    const ok = await deploy(() => created("none"));
    const failed = await deploy(() => apiError(409, "name_taken", `Taken, said ${TOKEN}.`));

    for (const r of [ok, failed]) {
      expect(r.out).not.toContain(TOKEN);
      expect(r.err).not.toContain(TOKEN);
    }
    expect(ok.code).toBe(0);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("[token]");
  });
});

describe("hitch deploy: the printed URL is the response's (G1, L60)", () => {
  it("pin: prints the response's url, which the CLI could not build itself, as the last stdout line", async () => {
    const url = "https://hello.example.com/mcp";

    const r = await deploy(() =>
      jsonResponse(201, { url, deploymentId: "dep-1", previousAuth: null }),
    );

    expect(r.code).toBe(0);
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(url);
    expect(r.out).not.toContain(URL_OUT);
  });

  it.each([
    ["another label", "https://other.hitchhub.org/mcp"],
    ["another path", "https://hello.hitchhub.org/"],
    ["a port", "https://hello.hitchhub.org:8443/mcp"],
    ["user info", "https://user:pass@hello.hitchhub.org/mcp"],
    ["an ESC sequence", "https://hello.hitchhub.org/mcp\u001b[2K"],
    ["a BEL", "https://hello.hitchhub.org/mcp\u0007"],
    ["a C1 character", "https://hello.hitchhub.org/mcp\u009b"],
    ["an uppercase host", "https://HELLO.hitchhub.org/mcp"],
  ])(
    "a url with %s is not understood: exit 1, no URL printed, names the API URL and status",
    async (_n, url) => {
      const r = await deploy(() =>
        jsonResponse(201, { url, deploymentId: "dep-1", previousAuth: null }),
      );

      expect(r.code).toBe(1);
      expect(r.err).toContain(API);
      expect(r.err).toContain("201");
      expect(r.err).not.toContain("\u001b");
      expect(r.out).not.toContain("/mcp");
      expect(r.out).not.toContain("\u001b");
    },
  );
});

describe("hitch deploy: the timeout (G3, L60)", () => {
  it("gives the deploy request an AbortSignal that has not fired", async () => {
    const r = await deploy(() => created());

    const signal = r.calls[0]?.init.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it("a deploy fetch that times out says the API didn't answer in time and the deploy may still finish", async () => {
    const r = await deploy(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });

    expect(r.code).toBe(1);
    expect(r.err).toMatch(/didn't answer in time/);
    expect(r.err).toMatch(/may still finish/);
    expect(r.err).not.toContain("Couldn't reach");
    expect(r.err).toContain(API);
    expect(r.out).not.toContain(URL_OUT);
  });

  it("a deploy fetch that fails for another reason still says it couldn't reach the API", async () => {
    const r = await deploy(() => {
      throw new TypeError("fetch failed");
    });

    expect(r.code).toBe(1);
    expect(r.err).toContain("Couldn't reach");
    expect(r.err).not.toMatch(/may still finish/);
  });
});

describe("hitch deploy: the reconnect warning goes to stderr (G4, G8, L60)", () => {
  it("warns on stderr, starting with Warning:, naming both modes; stdout is the build line and the URL", async () => {
    const r = await deploy(() => created("none"));

    expect(r.code).toBe(0);
    expect(r.err.startsWith("Warning:")).toBe(true);
    expect(r.err).toContain('"none"');
    expect(r.err).toContain('"hitch"');
    expect(r.err).toMatch(/every user has to reconnect/);
    expect(r.err).toMatch(/remove the connector/i);
    expect(r.err).toMatch(/add it again/i);
    const lines = r.out.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Built hello into /);
    expect(lines[1]).toBe(URL_OUT);
  });

  it("pin: warns in the other direction too (live hitch, manifest none)", async () => {
    project.write(
      "hitch.json",
      JSON.stringify({
        name: "hello",
        entry: "src/server.ts",
        auth: "none",
        secrets: ["GREETING_SECRET"],
      }),
    );

    const r = await deploy(() => created("hitch"));

    expect(r.code).toBe(0);
    expect(r.out + r.err).toMatch(/every user has to reconnect/i);
    expect(r.out + r.err).toContain('"hitch"');
    expect(r.out + r.err).toContain('"none"');
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });
});

describe("hitch deploy: checks before building (G6, L60)", () => {
  it("with no token it makes no request and does not build", async () => {
    const r = await deploy(() => created(), { env: s.env() });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain('Run "hitch login"');
    expect(r.out).toBe("");
    expect(existsSync(join(project.dir, ".hitch", "build"))).toBe(false);
  });

  it("with an invalid HITCH_API_URL it makes no request and does not build", async () => {
    const r = await deploy(() => created(), {
      env: s.env({ HITCH_TOKEN: TOKEN, HITCH_API_URL: "ftp://example.com/api" }),
    });

    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err).toContain("HITCH_API_URL");
    expect(r.out).toBe("");
    expect(existsSync(join(project.dir, ".hitch", "build"))).toBe(false);
  });
});

describe("hitch deploy: the note about undeclared secrets (F23, L93, S12 Deploy output)", () => {
  const withUndeclared = (undeclaredSecrets?: string[]) => () =>
    jsonResponse(201, {
      url: URL_OUT,
      deploymentId: "dep-1",
      previousAuth: null,
      ...(undeclaredSecrets === undefined ? {} : { undeclaredSecrets }),
    });

  it("notes on stderr the secrets the app still holds that hitch.json doesn't declare, and how to delete them", async () => {
    const r = await deploy(withUndeclared(["OLD_KEY", "STRIPE_KEY"]));

    expect(r.code).toBe(0);
    expect(r.err).toContain("OLD_KEY");
    expect(r.err).toContain("STRIPE_KEY");
    expect(r.err).toContain("hitch.json");
    expect(r.err).toContain("hitch secret delete NAME");
    expect(r.err.trimEnd().split("\n")).toHaveLength(1);
    expect(r.err.trimEnd()).toBe(
      'Note: the app still holds secrets that hitch.json doesn\'t declare: OLD_KEY, STRIPE_KEY. If your code no longer reads one, remove it with "hitch secret delete NAME".',
    );
    // stdout is unchanged: the build line, then the URL alone, and no secret name.
    const lines = r.out.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Built hello into /);
    expect(lines[1]).toBe(URL_OUT);
    expect(r.out).not.toContain("OLD_KEY");
    expect(r.out + r.err).not.toContain(TOKEN);
  });

  it("puts the note after the reconnect warning, on stderr", async () => {
    const r = await deploy(() =>
      jsonResponse(201, {
        url: URL_OUT,
        deploymentId: "dep-1",
        previousAuth: "none",
        undeclaredSecrets: ["OLD_KEY"],
      }),
    );

    expect(r.code).toBe(0);
    expect(r.err.startsWith("Warning:")).toBe(true);
    expect(r.err.indexOf("OLD_KEY")).toBeGreaterThan(r.err.indexOf("reconnect"));
    const errLines = r.err.trimEnd().split("\n");
    expect(errLines).toHaveLength(2);
    expect(errLines[0]).toMatch(/^Warning:/);
    expect(errLines[1]).toMatch(/^Note:/);
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it("prints each name as `hitch secret list` does: a valid name bare, anything else quoted and escaped, on one line", async () => {
    const r = await deploy(withUndeclared(["OLD_KEY", "A\nB", "X\u202EY", "\u001b[2JNAME"]));

    expect(r.code).toBe(0);
    const errLines = r.err.trimEnd().split("\n");
    expect(errLines).toHaveLength(1);
    expect(r.err).toContain("OLD_KEY");
    expect(r.err).not.toContain('"OLD_KEY"');
    expect(r.err).toContain('"A\\nB"');
    expect(r.err).toContain('"X\\u{202e}Y"');
    expect(r.err).toContain('"\\u001b[2JNAME"');
    expect(r.err).not.toContain("\u202E");
    expect(r.err).not.toContain("\u001b");
    // The command hint keeps the literal placeholder: no name from the API is put in a command.
    expect(r.err).toContain('"hitch secret delete NAME"');
    const lines = r.out.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Built hello into /);
    expect(lines[1]).toBe(URL_OUT);
  });

  it("prints no note when undeclaredSecrets is empty or absent", async () => {
    for (const undeclared of [[], undefined]) {
      const r = await deploy(withUndeclared(undeclared));

      expect(r.code).toBe(0);
      expect(r.err).toBe("");
      expect(r.err).not.toMatch(/hitch secret delete/);
      const lines = r.out.trimEnd().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toBe(URL_OUT);
    }
  });
});

describe("hitch deploy: the quota pause warning (quotas T4b, S5)", () => {
  // 2027-01-01 00:00 UTC is still 2026-12-31 in the Americas: a local-time formatter fails here.
  const UNTIL = Date.UTC(2027, 0, 1);
  const paused =
    (quota: string, until = UNTIL) =>
    () =>
      jsonResponse(201, {
        url: URL_OUT,
        deploymentId: "dep-1",
        previousAuth: null,
        quotaPause: { quota, until },
      });
  const EFFECT =
    "They answer 503 until then and come back on their own; this deployment goes live then.";

  let tz: string | undefined;
  beforeEach(() => {
    tz = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
  });
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it("a deploy answer with quotaPause prints the warning on stderr before the URL", async () => {
    const requests = await deploy(paused("requests"));
    expect(requests.code).toBe(0);
    expect(requests.err.trimEnd().split("\n")).toEqual([
      `Warning: this account's apps are paused until 2027-01-01 00:00 UTC because the account used its plan's requests for this month. ${EFFECT}`,
    ]);
    expect(requests.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
    expect(requests.out).not.toContain("Warning");

    const storage = await deploy(paused("storage"));
    expect(storage.code).toBe(0);
    expect(storage.err.trimEnd().split("\n")).toEqual([
      `Warning: this account's apps are paused until 2027-01-01 00:00 UTC because the account reached its plan's storage limit. ${EFFECT}`,
    ]);
    expect(storage.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it("prints the date and time of until in UTC, whatever the local zone", async () => {
    const r = await deploy(paused("requests", Date.UTC(2027, 2, 1, 13, 5)));
    expect(r.err).toContain("paused until 2027-03-01 13:05 UTC because");
  });

  it("writes the warning to stderr before it writes the URL to stdout", async () => {
    const events: string[] = [];
    const io = capture();
    const fake = fakeFetch(paused("requests"));
    const code = await run(["deploy"], {
      ...io,
      stdout: {
        write: (text: string) => {
          events.push(text.includes(URL_OUT) ? "stdout:url" : "stdout:other");
          return io.stdout.write(text);
        },
      },
      stderr: {
        write: (text: string) => {
          events.push(
            text.startsWith("Warning: this account's apps are paused")
              ? "stderr:quota"
              : "stderr:other",
          );
          return io.stderr.write(text);
        },
      },
      cwd: project.dir,
      env: s.env({ HITCH_TOKEN: TOKEN }),
      fetch: fake.fetch,
    });

    expect(code).toBe(0);
    expect(events).toContain("stderr:quota");
    expect(events.indexOf("stderr:quota")).toBeLessThan(events.indexOf("stdout:url"));
    expect(events.at(-1)).toBe("stdout:url");
  });

  it("an unknown quota still warns, with the generic line and never the raw quota string", async () => {
    const r = await deploy(paused("seats_from_the_future"));

    expect(r.code).toBe(0);
    expect(r.err.trimEnd().split("\n")).toEqual([
      `Warning: this account's apps are paused by a quota until 2027-01-01 00:00 UTC. ${EFFECT}`,
    ]);
    expect(r.err).not.toContain("seats_from_the_future");
    expect(r.out).not.toContain("seats_from_the_future");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it("a deploy answer without quotaPause prints no quota warning and the same stdout", async () => {
    const r = await deploy(() => created());

    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.err).not.toContain("paused");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
    expect(r.out.split("\n")).toHaveLength(3);
  });

  it("a 409 app_limit prints the API's message and exits 1 (a guard: it passes today)", async () => {
    const message =
      "This account has reached its plan's limit of 2 apps. Delete an app or upgrade to deploy another.";
    const r = await deploy(() => apiError(409, "app_limit", message));

    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
    expect(r.out).not.toContain(URL_OUT);
    expect(r.calls).toHaveLength(1);
  });
});

describe("hitch deploy: the share pause warning (abuse T38, S17)", () => {
  // The start of the next UTC month, still the previous month in the Americas.
  const UNTIL = Date.UTC(2027, 0, 1);
  // Another app than the one being deployed ("hello"): the name must come from the answer.
  const sharePause = { app: "first-app", until: UNTIL };
  const answer = (extra: Record<string, unknown>) => () =>
    jsonResponse(201, {
      url: URL_OUT,
      deploymentId: "dep-1",
      previousAuth: null,
      ...extra,
    });
  // Confirmed copy (L21): the paused app, then the app just deployed ("hello").
  const SHARE_WARNING =
    "Warning: first-app is paused until 2027-01-01 00:00 UTC because it used its share of this month's requests. Deleting hello doesn't lift it; it comes back on its own then.";

  let tz: string | undefined;
  beforeEach(() => {
    tz = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
  });
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it("hitch deploy prints a warning naming the paused app and the date when the answer carries sharePause, and exits 0", async () => {
    const r = await deploy(answer({ sharePause }));

    expect(r.code).toBe(0);
    expect(r.err.trimEnd().split("\n")).toEqual([SHARE_WARNING]);
    expect(r.out).not.toContain("Warning");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
    expect(r.out.split("\n")).toHaveLength(3);
    expect(r.calls).toHaveLength(1);
  });

  it("prints the share pause warning beside the quota pause warning when the answer carries both", async () => {
    const quotaPause = { quota: "requests", until: UNTIL };

    const r = await deploy(answer({ quotaPause, sharePause }));

    expect(r.code).toBe(0);
    const lines = r.err.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines).toContain(SHARE_WARNING);
    expect(lines).toContainEqual(
      expect.stringMatching(/^Warning: this account's apps are paused until 2027-01-01 00:00 UTC /),
    );
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it("prints a sharePause app that isn't a valid app name quoted and escaped, never raw, and exits 0", async () => {
    // An ANSI clear-screen, a newline and a bidi override: each would act on the terminal if raw.
    const app = "evil\u001b[2J\nname\u202e";

    const r = await deploy(answer({ sharePause: { app, until: UNTIL } }));

    expect(r.code).toBe(0);
    const escaped = String.raw`"evil\u001b[2J\nname\u{202e}"`;
    expect(r.err).toBe(`${SHARE_WARNING.replace("first-app", () => escaped)}\n`);
    expect(r.err).not.toContain("\u001b");
    expect(r.err).not.toContain("\u202e");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
  });

  it("a deploy answer without sharePause prints no share warning and the same output", async () => {
    const r = await deploy(() => created());

    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(URL_OUT);
    expect(r.out.split("\n")).toHaveLength(3);
  });
});
