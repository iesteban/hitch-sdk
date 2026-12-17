// S2: `ctx.user.store` and `ctx.app.store` (docs/sdk-design.md §3.2, §8, §11; ADR 0020). Stores reach the
// gateway's storage capability in `props.hitch.storage`; in development they live in memory.
// Capability call shape under test: `get(space, key)`, `set(space, key, value)`,
// `delete(space, key)`, `list(space, options)`.
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { createApp, z } from "./index";

const ORIGIN = "http://localhost";

type Space = "user" | "app";
type Call = { method: string; args: unknown[] };

/** A fake capability: the fake, not the SDK, decides isolation (it keys on space alone). */
function fakeStorage() {
  const calls: Call[] = [];
  const data = new Map<string, unknown>();
  const k = (space: Space, key: string) => `${space}:${key}`;
  const capability = {
    async get(space: Space, key: string) {
      calls.push({ method: "get", args: [space, key] });
      return data.get(k(space, key));
    },
    async set(space: Space, key: string, value: unknown) {
      calls.push({ method: "set", args: [space, key, value] });
      data.set(k(space, key), value);
    },
    async delete(space: Space, key: string) {
      calls.push({ method: "delete", args: [space, key] });
      return data.delete(k(space, key));
    },
    async list(space: Space, options?: { prefix?: string; limit?: number; cursor?: string }) {
      calls.push({ method: "list", args: [space, options] });
      return { keys: ["a", "b"], cursor: "b" };
    },
  };
  return { capability, calls };
}

type Probe = (ctx: Record<string, unknown>) => Promise<unknown>;

function probeApp(run: Probe) {
  const app = createApp({ name: "probe" });
  app.tool("run", { description: "Runs the probe", input: z.object({}) }, async (_i, ctx) => ({
    text: JSON.stringify((await run(ctx as unknown as Record<string, unknown>)) ?? null),
  }));
  return app;
}

type Store = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list(o?: { prefix?: string; limit?: number; cursor?: string }): Promise<unknown>;
};
const userStore = (ctx: Record<string, unknown>) =>
  (ctx.user as { store: Store } | undefined)?.store as Store;
const appStore = (ctx: Record<string, unknown>) => (ctx.app as { store: Store }).store;

function connect(
  app: { fetch: (r: Request, e: unknown, c: never) => Promise<Response> },
  options: { env?: unknown; props?: unknown },
) {
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (url, init) =>
      app.fetch(
        new Request(url, init),
        options.env ?? {},
        (options.props === undefined
          ? createExecutionContext()
          : { waitUntil() {}, passThroughOnException() {}, props: options.props }) as never,
      ),
  });
  return client.connect(transport).then(() => client);
}

async function call(client: Client) {
  const result = await client.callTool({ name: "run", arguments: {} });
  const text = (result.content as { text: string }[])[0]?.text ?? "";
  return { isError: result.isError === true, text };
}

const DEPLOYED = { HITCH_ENVIRONMENT: "staging" };
const hitch = (extra: Record<string, unknown> = {}) => ({
  hitch: { version: 1, requestId: "r_1", userId: "probe.u1", ...extra },
});

describe("S2 stores against the gateway capability", () => {
  it("routes ctx.user.store to the capability with space 'user'", async () => {
    const { capability, calls } = fakeStorage();
    const app = probeApp(async (ctx) => {
      const s = userStore(ctx);
      await s.set("k", { n: 1 });
      const got = await s.get("k");
      const deleted = await s.delete("k");
      return { got, deleted };
    });
    const client = await connect(app, {
      env: DEPLOYED,
      props: hitch({ storage: capability }),
    });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual({ got: { n: 1 }, deleted: true });
    expect(calls).toEqual([
      { method: "set", args: ["user", "k", { n: 1 }] },
      { method: "get", args: ["user", "k"] },
      { method: "delete", args: ["user", "k"] },
    ]);
  });

  it("routes ctx.app.store to the capability with space 'app'", async () => {
    const { capability, calls } = fakeStorage();
    const app = probeApp(async (ctx) => {
      const s = appStore(ctx);
      await s.set("total", 3);
      return { got: await s.get("total"), deleted: await s.delete("total") };
    });
    const client = await connect(app, {
      env: DEPLOYED,
      props: hitch({ storage: capability }),
    });

    const out = await call(client);

    expect(JSON.parse(out.text)).toEqual({ got: 3, deleted: true });
    expect(calls).toEqual([
      { method: "set", args: ["app", "total", 3] },
      { method: "get", args: ["app", "total"] },
      { method: "delete", args: ["app", "total"] },
    ]);
  });

  it("get of a missing key is undefined and delete of a missing key is false", async () => {
    const { capability } = fakeStorage();
    const app = probeApp(async (ctx) => ({
      got: (await appStore(ctx).get("nope")) === undefined,
      deleted: await appStore(ctx).delete("nope"),
    }));
    const client = await connect(app, {
      env: DEPLOYED,
      props: hitch({ storage: capability }),
    });

    expect(JSON.parse((await call(client)).text)).toEqual({ got: true, deleted: false });
  });

  it("passes list options through and returns { keys, cursor }", async () => {
    const { capability, calls } = fakeStorage();
    const app = probeApp(async (ctx) =>
      appStore(ctx).list({ prefix: "p:", limit: 2, cursor: "a" }),
    );
    const client = await connect(app, {
      env: DEPLOYED,
      props: hitch({ storage: capability }),
    });

    const out = await call(client);

    expect(JSON.parse(out.text)).toEqual({ keys: ["a", "b"], cursor: "b" });
    expect(calls).toEqual([
      { method: "list", args: ["app", { prefix: "p:", limit: 2, cursor: "a" }] },
    ]);
  });

  it("never passes a user id or app id to the capability", async () => {
    const { capability, calls } = fakeStorage();
    const app = probeApp(async (ctx) => {
      await userStore(ctx).set("k", "v");
      await userStore(ctx).list({ prefix: "x" });
      await appStore(ctx).get("k");
    });
    const client = await connect(app, {
      env: DEPLOYED,
      props: hitch({ storage: capability }),
    });

    await call(client);

    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls)).not.toContain("probe.u1");
    expect(JSON.stringify(calls)).not.toContain("probe");
    for (const c of calls) expect(["user", "app"]).toContain(c.args[0]);
  });

  it("without userId: ctx.user is undefined and ctx.app.store still works", async () => {
    const { capability, calls } = fakeStorage();
    const app = probeApp(async (ctx) => {
      await appStore(ctx).set("k", 1);
      return { hasUser: ctx.user !== undefined };
    });
    const client = await connect(app, {
      env: DEPLOYED,
      props: { hitch: { version: 1, requestId: "r_1", storage: capability } },
    });

    const out = await call(client);

    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text)).toEqual({ hasUser: false });
    expect(calls).toEqual([{ method: "set", args: ["app", "k", 1] }]);
  });
});

describe("S2 development stores", () => {
  it("keeps data across tool calls on the same app instance, for user and app stores", async () => {
    let step = 0;
    const app = probeApp(async (ctx) => {
      if (step++ === 0) {
        await userStore(ctx).set("k", "mine");
        await appStore(ctx).set("k", "shared");
        return null;
      }
      return {
        user: await userStore(ctx).get("k"),
        app: await appStore(ctx).get("k"),
        listed: await userStore(ctx).list({ prefix: "k" }),
        missing: (await userStore(ctx).get("zzz")) === undefined,
      };
    });
    const client = await connect(app, {});

    await call(client);
    const out = await call(client);

    expect(JSON.parse(out.text)).toEqual({
      user: "mine",
      app: "shared",
      listed: { keys: ["k"] },
      missing: true,
    });
  });

  it("keeps the user store apart from the app store, and ctx.user belongs to dev-user", async () => {
    const app = probeApp(async (ctx) => {
      await userStore(ctx).set("k", "user-value");
      return {
        user: ctx.user,
        app: (await appStore(ctx).get("k")) === undefined,
        deleted: await userStore(ctx).delete("k"),
        again: await userStore(ctx).delete("k"),
      };
    });
    const client = await connect(app, { env: { HITCH_ENVIRONMENT: "development" } });

    expect(JSON.parse((await call(client)).text)).toEqual({
      user: { id: "dev-user" },
      app: true,
      deleted: true,
      again: false,
    });
  });
});

describe("S2 deployed without props.hitch.storage", () => {
  const MESSAGE = "Hitch storage is unavailable: this app must run behind the Hitch gateway";

  it("throws the exact message from every store call", async () => {
    const app = probeApp(async (ctx) => {
      const messages: string[] = [];
      for (const op of [
        () => userStore(ctx).get("k"),
        () => userStore(ctx).set("k", 1),
        () => userStore(ctx).delete("k"),
        () => userStore(ctx).list(),
        () => appStore(ctx).get("k"),
        () => appStore(ctx).set("k", 1),
        () => appStore(ctx).delete("k"),
        () => appStore(ctx).list(),
      ]) {
        try {
          await op();
          messages.push("no error");
        } catch (error) {
          messages.push((error as Error).message);
        }
      }
      return messages;
    });
    const client = await connect(app, { env: DEPLOYED, props: hitch() });

    const out = await call(client);

    expect(JSON.parse(out.text)).toEqual(Array.from({ length: 8 }, () => MESSAGE));
  });

  it("surfaces as the generic tool error: the model does not see the message", async () => {
    const app = probeApp((ctx) => appStore(ctx).get("k"));
    const client = await connect(app, { env: DEPLOYED, props: hitch() });

    const out = await call(client);

    expect(out.isError).toBe(true);
    expect(out.text).toBe("Tool `run` failed (request r_1)");
    expect(out.text).not.toContain("storage");
  });
});

describe("S2 existing ctx behavior still holds", () => {
  it("keeps ctx.user.id and ctx.requestId from props.hitch next to the stores", async () => {
    const { capability } = fakeStorage();
    const app = probeApp(async (ctx) => ({ user: ctx.user, requestId: ctx.requestId }));
    const client = await connect(app, {
      env: DEPLOYED,
      props: hitch({ requestId: "r_123", userId: "probe.u1", storage: capability }),
    });

    const out = await call(client);

    const seen = JSON.parse(out.text) as { user: { id: string }; requestId: string };
    expect(seen.user.id).toBe("probe.u1");
    expect(seen.requestId).toBe("r_123");
  });
});
