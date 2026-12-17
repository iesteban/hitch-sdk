// T7a of odd/tasks/developer-experience.md (S6): `hitch dev` on the real Miniflare, as a developer runs it.
// The CLI starts from bin/hitch.mjs in a scratch copy of the hello-app fixture, listens on a free
// loopback port, and a real MCP client and raw HTTP requests talk to it. Miniflare is the exact
// MINIFLARE_VERSION, a dev dependency of the package. Before that dependency and src/cli/dev-runtime.ts
// exist, these fail because `hitch dev` doesn't (the bin answers `Unknown command "dev"`).
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProject, type Project } from "../fixtures/cli-project";
import { sdkDir } from "./packed";

const SERVER = `import { createApp, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "hello" });
app.widget("greeting", { entry: "widgets/greeting.ts" });

export const sayHello = app.tool(
  "say_hello",
  {
    title: "Say hello",
    description: "Greets someone by name.",
    input: z.object({ name: z.string() }),
    output: z.object({ greeting: z.string() }),
    widget: "greeting",
  },
  ({ name }) => ({ text: \`Hello, \${name}!\`, data: { greeting: \`Hello, \${name}!\` } }),
);

export const countLetters = app.tool(
  "count_letters",
  {
    title: "Count letters",
    description: "Counts the letters of a name; only the widget calls it.",
    input: z.object({ name: z.string() }),
    output: z.object({ letters: z.number() }),
    visibility: ["app"],
  },
  ({ name }) => ({ text: String(name.length), data: { letters: name.length } }),
);

export const whoami = app.tool(
  "whoami",
  {
    title: "Who am I",
    description: "Returns the user ID of the caller.",
    input: z.object({}),
    output: z.object({ userId: z.string() }),
  },
  (_input, ctx) => {
    const userId = ctx.user?.id ?? "anonymous";
    return { text: userId, data: { userId } };
  },
);

export default app;
`;

const DUMMY_SECRET = "dummy-secret-value-123";

// `env` from cloudflare:workers is the raw Worker env, with the HITCH_* bindings ctx.env hides.
const LOGGING_SERVER = `import { env } from "cloudflare:workers";
import { createApp, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "hello" });

export const probe = app.tool(
  "probe",
  {
    title: "Probe",
    description: "Logs and reports what the app sees.",
    input: z.object({}),
    output: z.object({ development: z.boolean(), bound: z.boolean() }),
  },
  (_input, ctx) => {
    console.log("probe-plain-console-log");
    ctx.log.info(\`probe-ctx-log token \${ctx.env.GREETING_SECRET}\`);
    const data = {
      development: env.HITCH_ENVIRONMENT === "development",
      bound: ctx.env.GREETING_SECRET === "${DUMMY_SECRET}",
    };
    return { text: "probed", data };
  },
);

export default app;
`;

type Dev = {
  child: ChildProcess;
  url: URL;
  port: number;
  stderr: () => string;
  stdout: () => string;
  exit: Promise<number | null>;
};

// The app folder's secrets file, written by the tests below (dummy values only).
const SECRETS_FILE = [".dev", "vars"].join(".");

let project: Project;
const children: ChildProcess[] = [];
beforeEach(() => {
  project = createProject();
  project.write("src/server.ts", SERVER);
});
afterEach(async () => {
  // SIGINT first: the CLI stops its workerd child; a SIGKILL alone would orphan it.
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGINT");
      const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
      await exited;
      clearTimeout(timer);
    }),
  );
  project.remove();
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** Starts `hitch dev --port <free>` and resolves with the URL it prints as its last stdout line. */
async function startDev(nodeArgs: string[] = []): Promise<Dev> {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [...nodeArgs, join(sdkDir, "bin", "hitch.mjs"), "dev", "--port", String(port)],
    { cwd: project.dir, stdio: ["ignore", "pipe", "pipe"], env: process.env },
  );
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exit = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  const line = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`hitch dev printed no URL in 90 s. stderr:\n${stderr}`)),
      90_000,
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const url = stdout.split("\n").find((l) => l.startsWith("http://127.0.0.1:"));
      if (url !== undefined) {
        clearTimeout(timer);
        resolve(url);
      }
    });
    void exit.then((code) => {
      clearTimeout(timer);
      reject(new Error(`hitch dev exited with ${code} before printing a URL. stderr:\n${stderr}`));
    });
  });
  return { child, url: new URL(line), port, stderr: () => stderr, stdout: () => stdout, exit };
}

async function connect(url: URL): Promise<Client> {
  const client = new Client(
    { name: "test", version: "1" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      // An MCP Apps host: the SDK lists app-only tools only to clients with the UI extension.
      capabilities: {
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } },
      },
    },
  );
  await client.connect(new StreamableHTTPClientTransport(url));
  return client;
}

/** A raw POST /mcp to 127.0.0.1:<port>: Node's `fetch` can't set `Host`, `http.request` can. */
function post(port: number, headers: Record<string, string>): Promise<number> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  });
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/mcp",
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
          "content-length": String(Buffer.byteLength(body)),
          ...headers,
        },
      },
      (res) => {
        res.resume();
        res.once("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.once("error", reject);
    req.end(body);
  });
}

/** The pids of `workerd` processes below `root`, from `ps`. */
function workerdBelow(root: number): number[] {
  const rows = execFileSync("ps", ["-e", "-o", "pid=,ppid=,comm="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().split(/\s+/))
    .filter((cols) => cols.length >= 3)
    .map(([pid, ppid, comm]) => ({ pid: Number(pid), ppid: Number(ppid), comm: comm ?? "" }));
  const below = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (below.has(row.ppid) && !below.has(row.pid)) {
        below.add(row.pid);
        grew = true;
      }
    }
  }
  return rows.filter((row) => below.has(row.pid) && row.comm.includes("workerd")).map((r) => r.pid);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("hitch dev through Miniflare", { timeout: 180_000 }, () => {
  it("through Miniflare, a client with the UI extension lists the app-only tool, sees _meta.ui.resourceUri and reads the ui:// resource as RESOURCE_MIME_TYPE, as dev-user", async () => {
    const dev = await startDev();
    expect(dev.url.pathname).toBe("/mcp");

    const client = await connect(dev.url);
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(["count_letters", "say_hello", "whoami"]);
    expect(byName.say_hello?._meta?.ui).toMatchObject({ resourceUri: "ui://hello/greeting" });
    expect(byName.count_letters?._meta?.ui).toMatchObject({ visibility: ["app"] });

    const { contents } = await client.readResource({ uri: "ui://hello/greeting" });
    expect(contents[0]?.mimeType).toBe(RESOURCE_MIME_TYPE);

    const who = await client.callTool({ name: "whoami", arguments: {} });
    expect(who.structuredContent).toEqual({ userId: "dev-user" });
    await client.close();

    // Bound to the loopback interface only. The listening sockets of this port are read from `ss`, so
    // the check holds on a machine with no external address too: there must be one, on 127.0.0.1.
    const listeners = execFileSync("ss", ["-H", "-ltn"], { encoding: "utf8" })
      .split("\n")
      .map((row) => row.trim().split(/\s+/)[3] ?? "")
      .filter((local) => local.endsWith(`:${dev.port}`));
    expect(listeners).toEqual([`127.0.0.1:${dev.port}`]);

    // And no other address of this machine answers (skipped only where there is none; `ss` held above).
    const external = Object.values(networkInterfaces())
      .flat()
      .find((address) => address?.family === "IPv4" && !address.internal)?.address;
    if (external !== undefined) {
      const reached = await new Promise<boolean>((resolve) => {
        const req = request({ host: external, port: dev.port, path: "/mcp", timeout: 5_000 }, () =>
          resolve(true),
        );
        req.once("error", () => resolve(false));
        req.once("timeout", () => {
          req.destroy();
          resolve(false);
        });
        req.end();
      });
      expect(reached).toBe(false);
    }
  });

  it("Host evil.example and Origin https://evil.example get 403 through hitch dev", async () => {
    const dev = await startDev();

    // Control: the same request with loopback headers is served, so the 403s below come from the check.
    expect(await post(dev.port, { host: `127.0.0.1:${dev.port}` })).toBe(200);
    expect(await post(dev.port, { origin: `http://localhost:${dev.port}` })).toBe(200);
    expect(await post(dev.port, { host: "evil.example" })).toBe(403);
    expect(await post(dev.port, { origin: "https://evil.example" })).toBe(403);
  });

  it("SIGINT exits 0 and leaves no workerd process", async () => {
    const dev = await startDev();
    const pids = workerdBelow(dev.child.pid ?? -1);
    // The control: workerd ran under the CLI, so "none left" below is not vacuous.
    expect(pids.length).toBeGreaterThan(0);

    dev.child.kill("SIGINT");

    expect(await dev.exit).toBe(0);
    expect(pids.filter(alive)).toEqual([]);
  });

  it("app logs go to stderr, stdout is only the URL, HITCH_ENVIRONMENT and a secrets-file binding reach the app, and ctx.log redacts the value", async () => {
    project.write("src/server.ts", LOGGING_SERVER);
    project.write(SECRETS_FILE, `GREETING_SECRET=${DUMMY_SECRET}\n`);
    const dev = await startDev();

    const client = await connect(dev.url);
    const result = await client.callTool({ name: "probe", arguments: {} });
    await client.close();

    expect(result.structuredContent).toEqual({ development: true, bound: true });
    // Only the URL is on stdout: every app log line is on stderr.
    expect(dev.stdout()).toBe(`http://127.0.0.1:${dev.port}/mcp\n`);
    await vi.waitFor(() => expect(dev.stderr()).toContain("probe-plain-console-log"), {
      timeout: 15_000,
    });
    const logLine = dev
      .stderr()
      .split("\n")
      .find((line) => line.includes("probe-ctx-log"));
    expect(logLine, "the ctx.log line reached stderr").toBeDefined();
    expect(logLine).toContain("[REDACTED]");
    expect(dev.stderr()).not.toContain(DUMMY_SECRET);
    expect(dev.stdout()).not.toContain(DUMMY_SECRET);
  });

  it("SIGTERM after the URL exits 0 and leaves no workerd process", async () => {
    const dev = await startDev();
    const pids = workerdBelow(dev.child.pid ?? -1);
    expect(pids.length).toBeGreaterThan(0);
    try {
      dev.child.kill("SIGTERM");

      expect(await dev.exit).toBe(0);
      expect(pids.filter(alive)).toEqual([]);
    } finally {
      for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
    }
  });

  it("two SIGINTs in a row, the second while stopping, end the process with 0 or 130 and leave no workerd process", async () => {
    const dev = await startDev();
    const pids = workerdBelow(dev.child.pid ?? -1);
    expect(pids.length).toBeGreaterThan(0);
    try {
      dev.child.kill("SIGINT");
      // Stopping takes about 50 to 100 ms (workerd shuts down); 20 ms lands the second signal inside it.
      await new Promise((r) => setTimeout(r, 20));
      dev.child.kill("SIGINT");
      const ended = await Promise.race([
        dev.exit,
        new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 30_000)),
      ]);

      // A normal exit (the stop won the race) or Ctrl-C's 130; never killed by the signal (null).
      expect([0, 130]).toContain(ended);
      expect(pids.filter(alive)).toEqual([]);
    } finally {
      for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
    }
  });

  it("a SIGTERM listener added after the wait began still runs, and the process still exits 0", async () => {
    // The preload adds it right after the URL line, which the CLI writes just before it waits.
    project.write(
      "late-listener.mjs",
      `const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const done = write(chunk, ...rest);
  if (String(chunk).startsWith("http://127.0.0.1:")) {
    setImmediate(() => process.on("SIGTERM", () => process.stderr.write("LATE-LISTENER-RAN\\n")));
  }
  return done;
};
`,
    );
    const dev = await startDev(["--import", join(project.dir, "late-listener.mjs")]);
    await new Promise((resolve) => setTimeout(resolve, 500));

    dev.child.kill("SIGTERM");

    expect(await dev.exit).toBe(0);
    expect(dev.stderr()).toContain("LATE-LISTENER-RAN");
  });

  // T7b (S6): rebuild on change, on the real Miniflare and the real file watcher.
  const greet = async (url: URL, name: string): Promise<string | undefined> => {
    const client = await connect(url);
    try {
      const result = await client.callTool({ name: "say_hello", arguments: { name } });
      return (result.structuredContent as { greeting?: string } | undefined)?.greeting;
    } finally {
      await client.close();
    }
  };

  const REBUILT = /^Rebuilt \d{2}:\d{2}:\d{2}$/gm;
  const rebuilds = (stderr: string): number => stderr.match(REBUILT)?.length ?? 0;
  const storeServer = (marker: string) => `import { createApp, z } from "@hitchapps/sdk/server";
// ${marker}
const app = createApp({ name: "hello" });
export const put = app.tool(
  "put",
  {
    title: "Put",
    description: "Remembers a value in the user's store.",
    input: z.object({ value: z.string() }),
    output: z.object({ ok: z.boolean() }),
  },
  async ({ value }, ctx) => {
    await ctx.user?.store.set("remembered", value);
    return { text: "stored", data: { ok: true } };
  },
);
export const peek = app.tool(
  "peek",
  {
    title: "Peek",
    description: "Reads the remembered value.",
    input: z.object({}),
    output: z.object({ value: z.string().nullable() }),
  },
  async (_input, ctx) => {
    const value = (await ctx.user?.store.get<string>("remembered")) ?? null;
    return { text: String(value), data: { value } };
  },
);
export default app;
`;

  it("after a source change and a Rebuilt line, the new tool answer is served; then SIGINT exits 0 and leaves no workerd process", async () => {
    const dev = await startDev();
    const pids = workerdBelow(dev.child.pid ?? -1);
    expect(pids.length).toBeGreaterThan(0);
    try {
      expect(await greet(dev.url, "Ada")).toBe("Hello, Ada!");

      project.write("src/server.ts", SERVER.replaceAll("Hello", "Bonjour"));
      await vi.waitFor(() => expect(rebuilds(dev.stderr())).toBe(1), { timeout: 60_000 });

      expect(await greet(dev.url, "Ada")).toBe("Bonjour, Ada!");
      expect(dev.stdout()).toBe(`http://127.0.0.1:${dev.port}/mcp\n`);

      dev.child.kill("SIGINT");

      expect(await dev.exit).toBe(0);
      expect(pids.filter(alive)).toEqual([]);
      // The reload replaced workerd; no process of the first run or of the reload is left either.
      expect(workerdBelow(dev.child.pid ?? -1)).toEqual([]);
    } finally {
      for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
    }
  });

  it("a rebuild whose module throws at load keeps serving the last good build, not the first one", async () => {
    const dev = await startDev();
    expect(await greet(dev.url, "Ada")).toBe("Hello, Ada!");

    // A good change first: this is the build to fall back to.
    project.write("src/server.ts", SERVER.replaceAll("Hello", "Bonjour"));
    await vi.waitFor(() => expect(rebuilds(dev.stderr())).toBe(1), { timeout: 60_000 });
    expect(await greet(dev.url, "Ada")).toBe("Bonjour, Ada!");

    // esbuild accepts it; workerd refuses to start it (Miniflare's setOptions rejects).
    project.write(
      "src/server.ts",
      SERVER.replace("const app =", 'throw new Error("boom at load");\nconst app ='),
    );
    await vi.waitFor(() => expect(dev.stderr()).toContain("boom at load"), { timeout: 60_000 });

    expect(rebuilds(dev.stderr())).toBe(1);
    // The server still answers with the last good build (setOptions had stopped it; it came back).
    await vi.waitFor(async () => expect(await greet(dev.url, "Ada")).toBe("Bonjour, Ada!"), {
      timeout: 30_000,
    });

    // And the next good change is served.
    project.write("src/server.ts", SERVER.replaceAll("Hello", "Salut"));
    await vi.waitFor(() => expect(rebuilds(dev.stderr())).toBe(2), { timeout: 60_000 });
    expect(await greet(dev.url, "Ada")).toBe("Salut, Ada!");
  });

  it("stores start empty again after a rebuild", async () => {
    project.write("src/server.ts", storeServer("first"));
    const dev = await startDev();
    const client = await connect(dev.url);
    await client.callTool({ name: "put", arguments: { value: "remembered-value" } });
    const before = await client.callTool({ name: "peek", arguments: {} });
    await client.close();
    // Control: the store holds the value before the rebuild.
    expect(before.structuredContent).toEqual({ value: "remembered-value" });

    project.write("src/server.ts", storeServer("second"));
    await vi.waitFor(() => expect(rebuilds(dev.stderr())).toBe(1), { timeout: 60_000 });

    const after = await connect(dev.url);
    const result = await after.callTool({ name: "peek", arguments: {} });
    await after.close();
    expect(result.structuredContent).toEqual({ value: null });
  });
});
