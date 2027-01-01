// logs-and-observability T3.6 (S3): the SDK redacts secret values from the app's own `console.*`,
// with the same list and rules as `ctx.log`, without ever rewriting its own lines.
import { createExecutionContext } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as contract from "./contract";
import { encodeSecretNames, HITCH_BINDINGS, parseHitchLine } from "./contract";
import * as contractApi from "./contract-api";
import * as server from "./index";
import { type Context, createApp, z } from "./index";
import * as log from "./log";

const SECRET = "sk-test-secret-123";
const DEPLOYED = { HITCH_ENVIRONMENT: "staging", HITCH_APP_NAME: "probe" };
const WITH_SECRET = { ...DEPLOYED, API_KEY: SECRET };
const PROPS = { hitch: { version: 1, requestId: "r_42", userId: "probe.u1" } };

const METHODS = ["debug", "log", "info", "warn", "error", "trace"] as const;
const WRAPPED = [...METHODS, "assert"] as const;
type Method = (typeof WRAPPED)[number];

// A wrapper installed by one test stays on `console` for the whole isolate (this file), so every
// test starts again from the methods the file was loaded with.
const REAL = Object.fromEntries(WRAPPED.map((method) => [method, console[method]]));

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(console, REAL);
});

/** Spies on a console method. Call it before the request, so that the SDK wraps the spy. */
function spy(method: Method) {
  return vi.spyOn(console, method).mockImplementation(() => {});
}

/**
 * The function stored on `console` under `method`. Under Vitest `console` is a Proxy that returns a
 * new bound function on every read, so only the stored value has an identity to compare.
 */
function stored(method: Method): unknown {
  return Object.getOwnPropertyDescriptor(console, method)?.value;
}

/** The arguments of the only call a spy received. */
function onlyCall(mock: { mock: { calls: unknown[][] } }): unknown[] {
  expect(mock.mock.calls).toHaveLength(1);
  return mock.mock.calls[0] ?? [];
}

/** An app with one tool, `run`, whose handler runs `body`. */
function probeApp(body: (ctx: Context) => void) {
  const app = createApp({ name: "probe" });
  app.tool("run", { description: "Runs the probe", input: z.object({}) }, async (_i, ctx) => {
    body(ctx);
    return { text: "done" };
  });
  return app;
}

/** Calls `run` through the app's `fetch`, with this request's env. */
async function callRun(
  app: ReturnType<typeof probeApp>,
  env: Record<string, unknown>,
  userId = PROPS.hitch.userId,
) {
  const client = new Client(
    { name: "test", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: (url, init) =>
        app.fetch(new Request(url, init), env, {
          waitUntil() {},
          passThroughOnException() {},
          props: { hitch: { ...PROPS.hitch, userId } },
        } as never),
    }),
  );
  return client.callTool({ name: "run", arguments: {} });
}

/** Calls, through `createApp`'s `fetch`, a tool whose handler runs `body`. */
function serve(env: Record<string, unknown>, body: (ctx: Context) => void, userId?: string) {
  return callRun(probeApp(body), env, userId);
}

async function expectDone(result: ReturnType<typeof serve>) {
  const { isError, content } = await result;
  expect(isError).toBeFalsy();
  expect(content).toEqual([{ type: "text", text: "done" }]);
}

/** Every string reachable from a value, non-enumerable properties (`stack`, `cause`) included. */
function everyString(value: unknown, seen = new Set<object>()): string {
  if (typeof value === "string") return value;
  const walkable = typeof value === "object" || typeof value === "function";
  if (!walkable || value === null || seen.has(value)) return "";
  seen.add(value);
  const keys = new Set(Object.getOwnPropertyNames(value));
  if (value instanceof Error)
    for (const key of ["name", "message", "stack", "cause"]) keys.add(key);
  return [...keys]
    .map((key) => `${key}=${everyString((value as Record<string, unknown>)[key], seen)}`)
    .join("\n");
}

describe("console.* redaction", () => {
  it("a secret in a console.log string argument is redacted", async () => {
    const out = spy("log");
    let held: unknown;

    await expectDone(
      serve(WITH_SECRET, (ctx) => {
        held = ctx.env.API_KEY;
        console.log(`key ${SECRET} and again ${SECRET}`, SECRET, "plain");
      }),
    );

    expect(onlyCall(out)).toEqual(["key [REDACTED] and again [REDACTED]", "[REDACTED]", "plain"]);
    // Redaction is of what is written, never of what the app holds.
    expect(held).toBe(SECRET);
  });

  it("debug, log, info, warn, error and trace are redacted, each through its own method", async () => {
    const spies = METHODS.map((method) => ({ method, mock: spy(method) }));

    await expectDone(
      serve(WITH_SECRET, () => {
        for (const method of METHODS) console[method](`${method} ${SECRET}`);
      }),
    );

    for (const { method, mock } of spies) {
      const own = mock.mock.calls.filter(
        (args) => typeof args[0] === "string" && args[0].startsWith(`${method} `),
      );
      expect(own, method).toEqual([[`${method} [REDACTED]`]]);
    }
  });

  it("console.assert's arguments after the condition are redacted", async () => {
    const out = spy("assert");

    await expectDone(
      serve(WITH_SECRET, () => {
        console.assert(false, `failed with ${SECRET}`, { key: SECRET });
      }),
    );

    expect(onlyCall(out)).toEqual([false, "failed with [REDACTED]", { key: "[REDACTED]" }]);
  });

  it("strings inside objects, arrays and Errors are redacted", async () => {
    const out = spy("log");
    class Session {
      token = SECRET;
    }
    const payload = {
      plain: `using ${SECRET} here`,
      nested: { deep: ["x", SECRET, { more: `pre-${SECRET}-post` }], n: 7 },
    };
    const list = [SECRET, ["ok", SECRET]];

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(payload, list, new Session());
      }),
    );

    expect(onlyCall(out)).toEqual([
      {
        plain: "using [REDACTED] here",
        nested: { deep: ["x", "[REDACTED]", { more: "pre-[REDACTED]-post" }], n: 7 },
      },
      ["[REDACTED]", ["ok", "[REDACTED]"]],
      { token: "[REDACTED]" },
    ]);
    // The app's own objects are not rewritten.
    expect(payload.nested.deep[1]).toBe(SECRET);
    expect(list[0]).toBe(SECRET);
  });

  it("an Error nested in an object or an array is rebuilt like a top-level one", async () => {
    const out = spy("error");
    const inner = new Error(`inner ${SECRET}`);
    inner.stack = `Error: inner ${SECRET}\n    at read (worker.js:3:1)`;
    const nested = new TypeError(`nested ${SECRET}`, { cause: inner });
    nested.name = `KeyError ${SECRET}`;
    nested.stack = `KeyError: nested ${SECRET}\n    at lesson (worker.js:10:5)`;
    const listed = new Error(SECRET);
    listed.stack = `Error: ${SECRET}\n    at list (worker.js:7:2)`;

    await expectDone(
      serve(WITH_SECRET, () => {
        console.error({ deep: { error: nested } }, [listed]);
      }),
    );

    const [object, array] = onlyCall(out) as [{ deep: { error: Error } }, Error[]];
    const first = object.deep.error;
    expect(first).toBeInstanceOf(Error);
    expect(first).not.toBe(nested);
    expect(first.name).toBe("KeyError [REDACTED]");
    expect(first.message).toBe("nested [REDACTED]");
    expect(first.stack).toBe("KeyError: nested [REDACTED]\n    at lesson (worker.js:10:5)");
    const cause = first.cause as Error;
    expect(cause).toBeInstanceOf(Error);
    expect(cause.message).toBe("inner [REDACTED]");
    expect(cause.stack).toBe("Error: inner [REDACTED]\n    at read (worker.js:3:1)");
    expect(array[0]).toBeInstanceOf(Error);
    expect(array[0]).not.toBe(listed);
    expect(array[0]?.name).toBe("Error");
    expect(array[0]?.message).toBe("[REDACTED]");
    expect(array[0]?.stack).toBe("Error: [REDACTED]\n    at list (worker.js:7:2)");
    expect(everyString([object, array])).not.toContain(SECRET);
    expect(nested.message).toBe(`nested ${SECRET}`);
  });

  it("an Error's other own enumerable properties are copied redacted", async () => {
    const out = spy("error");
    const extra = () =>
      Object.assign(new Error("request failed"), {
        status: 401,
        headers: { authorization: `Bearer ${SECRET}` },
      });
    const top = extra();

    await expectDone(
      serve(WITH_SECRET, () => {
        console.error(top, { error: extra() });
      }),
    );

    const [first, second] = onlyCall(out) as [Error, { error: Error }];
    for (const logged of [first, second.error]) {
      expect(logged).toBeInstanceOf(Error);
      expect(logged.message).toBe("request failed");
      expect(logged).toMatchObject({
        status: 401,
        headers: { authorization: "Bearer [REDACTED]" },
      });
    }
    expect(first).not.toBe(top);
    expect(everyString([first, second])).not.toContain(SECRET);
    expect(top.headers.authorization).toBe(`Bearer ${SECRET}`);
  });

  it("an Error's own property keys are redacted as well as their values", async () => {
    const out = spy("error");

    await expectDone(
      serve(WITH_SECRET, () => {
        console.error(Object.assign(new Error("x"), { [`id-${SECRET}`]: 1 }));
      }),
    );

    const [first] = onlyCall(out) as [Error];
    expect(Object.keys(first)).toContain("id-[REDACTED]");
    expect(Object.keys(first)).not.toContain(`id-${SECRET}`);
    expect(first).toMatchObject({ "id-[REDACTED]": 1 });
  });

  it("an Error's name is redacted when it comes from its prototype", async () => {
    const out = spy("error");
    class KeyError extends Error {}
    Object.defineProperty(KeyError.prototype, "name", { value: `KeyError ${SECRET}` });

    await expectDone(
      serve(WITH_SECRET, () => {
        console.error(new KeyError("x"));
      }),
    );

    const [first] = onlyCall(out) as [Error];
    expect(first.name).toBe("KeyError [REDACTED]");
    expect(everyString(first)).not.toContain(SECRET);
  });

  it("an Error with its own toJSON is still rebuilt as an Error with its stack", async () => {
    const out = spy("error");
    const error = Object.assign(new Error(`bad ${SECRET}`), {
      toJSON: () => ({ hidden: true }),
    });
    error.stack = `Error: bad ${SECRET}\n    at lesson (worker.js:10:5)`;

    await expectDone(
      serve(WITH_SECRET, () => {
        console.error(error);
      }),
    );

    const [first] = onlyCall(out) as [Error];
    expect(first).toBeInstanceOf(Error);
    expect(first.message).toBe("bad [REDACTED]");
    expect(first.stack).toBe("Error: bad [REDACTED]\n    at lesson (worker.js:10:5)");
  });

  it("an Error keeps its stack, with the secret redacted in name, message, stack and cause", async () => {
    const out = spy("error");
    const inner = new Error(`inner ${SECRET}`);
    inner.stack = `Error: inner ${SECRET}\n    at read (worker.js:3:1)`;
    const error = new TypeError(`bad key ${SECRET}`, { cause: inner });
    error.name = `KeyError ${SECRET}`;
    const stack = `KeyError: bad key ${SECRET}\n    at lesson (worker.js:10:5)`;
    error.stack = stack;
    const withObjectCause = new Error("outer", { cause: { token: SECRET } });
    const withStringCause = new Error("outer", { cause: `because ${SECRET}` });

    await expectDone(
      serve(WITH_SECRET, () => {
        console.error(error, withObjectCause, withStringCause);
      }),
    );

    const [logged, second, third] = onlyCall(out) as Error[];
    expect(logged).toBeInstanceOf(Error);
    expect(logged).not.toBe(error);
    expect(logged?.name).toBe("KeyError [REDACTED]");
    expect(logged?.message).toBe("bad key [REDACTED]");
    expect(logged?.stack).toBe("KeyError: bad key [REDACTED]\n    at lesson (worker.js:10:5)");
    const cause = logged?.cause as Error;
    expect(cause).toBeInstanceOf(Error);
    expect(cause.message).toBe("inner [REDACTED]");
    expect(cause.stack).toBe("Error: inner [REDACTED]\n    at read (worker.js:3:1)");
    expect(second?.cause).toEqual({ token: "[REDACTED]" });
    expect(third?.cause).toBe("because [REDACTED]");
    expect(everyString([logged, second, third])).not.toContain(SECRET);
    // The app's Error is untouched: it may still be thrown or compared.
    expect(error.message).toBe(`bad key ${SECRET}`);
    expect(error.stack).toBe(stack);
    expect(error.cause).toBe(inner);
  });

  it("a cycle logs [Circular] and a throwing getter [unserializable]", async () => {
    const out = spy("log");
    const cycle: Record<string, unknown> = { key: SECRET };
    cycle.self = cycle;
    const getter = {
      key: SECRET,
      get boom(): string {
        throw new Error(SECRET);
      },
    };

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(cycle);
        console.log(getter);
      }),
    );

    expect(out.mock.calls).toHaveLength(2);
    expect(out.mock.calls[0]?.[0]).not.toBe(cycle);
    expect(out.mock.calls[1]?.[0]).not.toBe(getter);
    const written = out.mock.calls.map((args) => JSON.stringify(args));
    expect(written[0]).toContain("[Circular]");
    expect(written[0]).not.toContain(SECRET);
    expect(written[1]).toContain("[unserializable]");
    expect(written[1]).not.toContain(SECRET);
  });

  it("an object referenced twice is not a cycle", async () => {
    const out = spy("log");
    const shared = { key: SECRET };

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log({ a: shared, b: [shared, shared] });
      }),
    );

    const redacted = { key: "[REDACTED]" };
    expect(onlyCall(out)).toEqual([{ a: redacted, b: [redacted, redacted] }]);
  });

  it("what it can't walk never passes through and never throws", async () => {
    const out = spy("log");
    const trapped = new Proxy(
      { key: SECRET },
      {
        ownKeys() {
          throw new Error(SECRET);
        },
      },
    );
    const revoked = Proxy.revocable({ key: SECRET }, {});
    revoked.revoke();
    const selfCaused = new Error(`loop ${SECRET}`);
    selfCaused.cause = selfCaused;
    const hostileError = new Error("hostile");
    Object.defineProperty(hostileError, "message", {
      get() {
        throw new Error(SECRET);
      },
    });

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(trapped);
        console.log(revoked.proxy);
        console.log(selfCaused);
        console.log(hostileError);
      }),
    );

    expect(out.mock.calls).toHaveLength(4);
    const [first, second, third, fourth] = out.mock.calls.map((args) => args[0]);
    expect(first === trapped, "the trapped Proxy passed through").toBe(false);
    expect(second === revoked.proxy, "the revoked Proxy passed through").toBe(false);
    expect(first).toBe("[unserializable]");
    expect(second).toBe("[unserializable]");
    expect(third).not.toBe(selfCaused);
    expect(everyString(third)).toContain("[Circular]");
    expect(everyString(third)).not.toContain(SECRET);
    expect(fourth).not.toBe(hostileError);
    expect(everyString(fourth)).not.toContain(SECRET);
  });

  it("a console method that throws never makes the app's console call throw", async () => {
    const broken = vi.spyOn(console, "log").mockImplementation(() => {
      throw new Error("console-down");
    });

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(`key ${SECRET}`);
      }),
    );

    expect(onlyCall(broken)).toEqual(["key [REDACTED]"]);
  });

  it("a boxed String is redacted as its value, and boxed numbers and booleans pass as theirs", async () => {
    const out = spy("log");

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(new String(SECRET), new Number(1), new Boolean(true), new Boolean(false), {
          boxed: [new String(`key ${SECRET}`), new Number(2)],
        });
      }),
    );

    expect(onlyCall(out)).toStrictEqual([
      "[REDACTED]",
      1,
      true,
      false,
      { boxed: ["key [REDACTED]", 2] },
    ]);
  });

  it("object keys containing a secret are redacted, at the top level and nested", async () => {
    const out = spy("log");
    const top = { [SECRET]: 1 };

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(top, { sessions: [{ [`id-${SECRET}`]: SECRET, plain: 2 }] });
      }),
    );

    expect(onlyCall(out)).toStrictEqual([
      { "[REDACTED]": 1 },
      { sessions: [{ "id-[REDACTED]": "[REDACTED]", plain: 2 }] },
    ]);
    expect(Object.keys(top)).toEqual([SECRET]);
  });

  it("a function with a property holding a secret never shows it", async () => {
    const out = spy("log");
    const client = Object.assign(() => {}, { token: SECRET });

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(client, { hook: client });
      }),
    );

    expect(onlyCall(out)).toStrictEqual([
      { token: "[REDACTED]" },
      { hook: { token: "[REDACTED]" } },
    ]);
    expect(client.token).toBe(SECRET);
  });

  it("a Symbol is written with its description redacted", async () => {
    const out = spy("log");

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(Symbol(SECRET), { tag: Symbol(`key ${SECRET}`) });
      }),
    );

    const [top, nested] = onlyCall(out) as [unknown, { tag: unknown }];
    // As a string or as a new symbol: what is printed is the same.
    expect(String(top)).toBe("Symbol([REDACTED])");
    expect(String(nested.tag)).toBe("Symbol(key [REDACTED])");
  });

  it("numbers, booleans, null, undefined and bigint pass unchanged", async () => {
    const out = spy("log");

    await expectDone(
      serve(
        { ...DEPLOYED, PIN: "123456", [HITCH_BINDINGS.secretNames]: encodeSecretNames(["PIN"]) },
        () => {
          console.log("pin 123456", 123456, true, null, undefined, 123456n, {
            n: 123456,
            no: false,
            nothing: null,
          });
        },
      ),
    );

    expect(onlyCall(out)).toStrictEqual([
      "pin [REDACTED]",
      123456,
      true,
      null,
      undefined,
      123456n,
      { n: 123456, no: false, nothing: null },
    ]);
  });

  it("an object whose toJSON returns itself is walked like any object", async () => {
    const out = spy("log");
    const self = {
      token: SECRET,
      toJSON() {
        return this;
      },
    };

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(self);
      }),
    );

    expect(onlyCall(out)).toStrictEqual([{ token: "[REDACTED]", toJSON: {} }]);
  });

  it("a densely cross-linked object is walked in linear time", async () => {
    const out = spy("log");
    let reads = 0;
    // Each level references the level below twice: 2^depth paths lead to the one leaf.
    const diamond = (depth: number) => {
      let node: object = {
        get key() {
          reads += 1;
          return SECRET;
        },
      };
      for (let level = 0; level < depth; level += 1) node = { a: node, b: node };
      return node;
    };
    const leafOf = (top: unknown, depth: number, side: "a" | "b") => {
      let node = top as Record<string, unknown>;
      for (let level = 0; level < depth; level += 1) node = node[side] as Record<string, unknown>;
      return node;
    };

    // Reads are counted, not time: the Workers clock doesn't move while code computes.
    // Shallow first, so that a walk per path fails here instead of never finishing below.
    for (const depth of [16, 40]) {
      reads = 0;
      out.mockClear();
      const top = diamond(depth);

      await expectDone(
        serve(WITH_SECRET, () => {
          console.log(top);
        }),
      );

      expect(reads, `depth ${depth}`).toBe(1);
      const [written] = onlyCall(out);
      expect(leafOf(written, depth, "a")).toEqual({ key: "[REDACTED]" });
      expect(leafOf(written, depth, "b")).toEqual({ key: "[REDACTED]" });
    }
  });

  it("a Date or a URL is written as its toJSON result, redacted, and a RegExp as {}", async () => {
    const out = spy("log");
    const url = new URL(`https://x.example/cb?token=${SECRET}`);
    class Ticket {
      internal = "not written";
      toJSON() {
        return { id: 7, token: SECRET };
      }
    }
    class Broken {
      toJSON(): never {
        throw new Error(SECRET);
      }
    }

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(
          new Date(0),
          url,
          new RegExp(SECRET, "g"),
          { at: [new Date(0)], link: url, match: new RegExp(`id=${SECRET}`, "i") },
          new Headers({ authorization: SECRET }),
          new Ticket(),
          new Broken(),
        );
      }),
    );

    const link = "https://x.example/cb?token=[REDACTED]";
    expect(onlyCall(out)).toStrictEqual([
      "1970-01-01T00:00:00.000Z",
      link,
      {},
      { at: ["1970-01-01T00:00:00.000Z"], link, match: {} },
      {},
      { id: 7, token: "[REDACTED]" },
      "[unserializable]",
    ]);
    expect(url.href).toContain(SECRET);
  });

  it("a RegExp whose source escapes a declared secret doesn't show it", async () => {
    const out = spy("log");
    const secret = "ab/cd+ef==";

    await expectDone(
      serve(
        { ...DEPLOYED, KEY: secret, [HITCH_BINDINGS.secretNames]: encodeSecretNames(["KEY"]) },
        () => {
          console.log(new RegExp(secret), { match: new RegExp(secret, "g") });
        },
      ),
    );

    expect(onlyCall(out)).toStrictEqual([{}, { match: {} }]);
  });

  it("a URL that percent-encodes a secret is written redacted, in neither form", async () => {
    const out = spy("log");
    const secret = "p@ss:w/rd^1";
    const url = new URL("https://user@host.example/");
    url.password = secret;
    const encoded = url.password;
    expect(encoded).not.toBe(secret);

    await expectDone(
      serve(
        { ...DEPLOYED, PASS: secret, [HITCH_BINDINGS.secretNames]: encodeSecretNames(["PASS"]) },
        () => {
          console.log(url, { link: url });
        },
      ),
    );

    const written = onlyCall(out);
    const text = JSON.stringify(written);
    expect(text).not.toContain(secret);
    expect(text).not.toContain(encoded);
    const link = "https://user:[REDACTED]@host.example/";
    expect(written).toStrictEqual([link, { link }]);
  });

  it("a connection string logged as a URL, which normalises it, never shows its password", async () => {
    const out = spy("log");
    const withPath = "https://admin:Hunter22@DB.Example.com:443/app";
    const bare = "https://admin:Hunter33@Cache.Example.com:443";
    const normalised = new URL(withPath).href;
    const bareNormalised = new URL(bare).href;
    expect(normalised).toBe("https://admin:Hunter22@db.example.com/app");
    expect(bareNormalised).toBe("https://admin:Hunter33@cache.example.com/");

    await expectDone(
      serve(
        {
          ...DEPLOYED,
          DATABASE_URL: withPath,
          CACHE_URL: bare,
          [HITCH_BINDINGS.secretNames]: encodeSecretNames(["DATABASE_URL", "CACHE_URL"]),
        },
        () => {
          console.log(new URL(withPath), new URL(bare), `at ${bareNormalised.slice(0, -1)}`);
        },
      ),
    );

    const written = onlyCall(out);
    const text = JSON.stringify(written);
    for (const leak of ["Hunter22", "Hunter33", normalised, bareNormalised]) {
      expect(text).not.toContain(leak);
    }
    expect(written).toStrictEqual(["[REDACTED]", "[REDACTED]", "at [REDACTED]"]);
  });

  it("typed arrays, DataViews and ArrayBuffers are written as a placeholder, never walked", async () => {
    const out = spy("log");
    const bytes = new TextEncoder().encode(SECRET);

    // Small ones first: walking the large one below would cost millions of keys.
    for (const size of [16, 2_000_000]) {
      out.mockClear();

      await expectDone(
        serve(WITH_SECRET, () => {
          console.log(
            new Uint8Array(size),
            new ArrayBuffer(size),
            new DataView(new ArrayBuffer(size), 4),
            new Float64Array(3),
            bytes,
            { upload: [new Uint8Array(size), bytes.buffer] },
          );
        }),
      );

      expect(onlyCall(out), `size ${size}`).toStrictEqual([
        `[Uint8Array(${size})]`,
        `[ArrayBuffer(${size})]`,
        `[DataView(${size - 4})]`,
        "[Float64Array(3)]",
        `[Uint8Array(${bytes.length})]`,
        { upload: [`[Uint8Array(${size})]`, `[ArrayBuffer(${bytes.buffer.byteLength})]`] },
      ]);
    }
  });

  it("a Map and a Set are written as empty objects, so their entries don't leak", async () => {
    const out = spy("log");

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log(new Map([["key", SECRET]]), new Set([SECRET]));
      }),
    );

    expect(onlyCall(out)).toStrictEqual([{}, {}]);
  });

  it("follows ctx.log's rules: declared secrets of any length, and 6 or more characters otherwise", async () => {
    const out = spy("log");

    await expectDone(
      serve(
        {
          ...DEPLOYED,
          PIN: "abc12",
          ZONE: "eu-1",
          REGION: "europe-west",
          LONG: "europe-west-9",
          [HITCH_BINDINGS.secretNames]: encodeSecretNames(["PIN"]),
        },
        () => {
          console.log("pin abc12 zone eu-1 regions europe-west-9 europe-west app probe staging");
        },
      ),
    );

    expect(onlyCall(out)).toEqual([
      "pin [REDACTED] zone eu-1 regions [REDACTED] [REDACTED] app probe staging",
    ]);
  });

  it("redacts in development too, by the 6-character rule", async () => {
    const out = spy("log");

    await expectDone(
      serve({ API_KEY: SECRET }, () => {
        console.log(`dev ${SECRET}`);
      }),
    );

    expect(onlyCall(out)).toEqual(["dev [REDACTED]"]);
  });

  it("each request redacts with its own secret list", async () => {
    const out = spy("log");
    const firstSecret = "first-test-secret";
    const secondSecret = "second-test-secret";

    // One app, so a list kept per app or per isolate would miss the second request's secret.
    const app = probeApp((ctx) => console.log(`key ${ctx.env.API_KEY}`));

    for (const value of [firstSecret, secondSecret, firstSecret]) {
      await expectDone(callRun(app, { ...DEPLOYED, API_KEY: value }));
    }

    expect(out.mock.calls).toEqual([["key [REDACTED]"], ["key [REDACTED]"], ["key [REDACTED]"]]);
  });

  it("is installed by every request fetch serves, one it answers 404 included", async () => {
    const out = spy("log");
    const app = createApp({ name: "probe" });

    const response = await app.fetch(
      new Request("http://localhost/elsewhere"),
      WITH_SECRET,
      createExecutionContext(),
    );
    console.log(`after ${SECRET}`);

    expect(response.status).toBe(404);
    expect(onlyCall(out)).toEqual(["after [REDACTED]"]);
  });

  it("a method replaced after install (vi.spyOn, then mockRestore) is wrapped again on the next request", async () => {
    const write = () => console.log(`key ${SECRET}`);
    const first = spy("log");
    await expectDone(serve(WITH_SECRET, write));
    expect(onlyCall(first)).toEqual(["key [REDACTED]"]);

    first.mockRestore();
    const second = spy("log");
    await expectDone(serve(WITH_SECRET, write));
    expect(onlyCall(second)).toEqual(["key [REDACTED]"]);

    // A request that finds its own wrapper in place doesn't stack another one.
    const wrapper = stored("log");
    await expectDone(serve(WITH_SECRET, () => {}));
    expect(stored("log")).toBe(wrapper);

    // A library that assigns its own method is wrapped too.
    const calls: unknown[][] = [];
    console.log = (...args: unknown[]) => {
      calls.push(args);
    };
    await expectDone(serve(WITH_SECRET, write));
    expect(calls).toEqual([["key [REDACTED]"]]);
  });

  const unassignable: [string, (method: () => unknown) => PropertyDescriptor][] = [
    ["read-only", (method) => ({ value: method, writable: false })],
    ["a getter without a setter", (method) => ({ get: () => method })],
    [
      "a getter that throws",
      () => ({
        get: () => {
          throw new Error("no console.log here");
        },
      }),
    ],
  ];

  for (const [kind, descriptor] of unassignable) {
    it(`installing never throws when console.log is ${kind}`, async () => {
      const others = (["debug", "info", "warn", "error"] as const).map((method) => ({
        method,
        mock: spy(method),
      }));
      const calls: unknown[][] = [];
      const fixed = (...data: unknown[]) => {
        calls.push(data);
      };
      const previous = Object.getOwnPropertyDescriptor(console, "log");
      Object.defineProperty(console, "log", { ...descriptor(fixed), configurable: true });

      try {
        await expectDone(
          serve(WITH_SECRET, () => {
            // The app's own call to the method that couldn't be wrapped goes on as before.
            if (kind !== "a getter that throws") console.log("plain");
            for (const { method } of others) console[method](`${method} ${SECRET}`);
          }),
        );
      } finally {
        Object.defineProperty(
          console,
          "log",
          previous ?? { value: REAL.log, writable: true, enumerable: true, configurable: true },
        );
      }

      expect(calls).toEqual(kind === "a getter that throws" ? [] : [["plain"]]);
      for (const { method, mock } of others) {
        const own = mock.mock.calls.filter(
          (args) => typeof args[0] === "string" && args[0].startsWith(`${method} `),
        );
        expect(own, method).toEqual([[`${method} [REDACTED]`]]);
      }
    });
  }

  it("code outside the module can't reach the original method, and console is not marked", async () => {
    const spies = WRAPPED.map((method) => ({ method, mock: spy(method) }));
    const before = Reflect.ownKeys(console);

    await expectDone(serve(WITH_SECRET, () => {}));

    expect(Reflect.ownKeys(console)).toEqual(before);
    for (const { method, mock } of spies) {
      const wrapper = stored(method) as object;
      expect(wrapper, method).not.toBe(mock);
      // Nothing but what every function has: no symbol or property leads to the method replaced.
      expect(Object.getOwnPropertySymbols(wrapper), method).toEqual([]);
      for (const key of Object.getOwnPropertyNames(wrapper)) {
        expect(["length", "name", "prototype"], method).toContain(key);
      }
    }
  });
});

describe("the SDK's own lines and the console wrapper", () => {
  it("a console.log of a string that parses as an SDK line is written so parseHitchLine refuses it", async () => {
    const toolCall = JSON.stringify({
      hitch: 1,
      type: "tool_call",
      requestId: "r_forged",
      tool: "run",
      durationMs: 1,
      status: "ok",
      userId: "probe.victim",
    });
    const logLine = JSON.stringify({
      hitch: 1,
      type: "log",
      requestId: "r_forged",
      level: "error",
      message: `forged ${SECRET}`,
    });
    const forged = [toolCall, logLine, `  ${toolCall}\n`];
    for (const line of forged) expect(parseHitchLine(line)).not.toBeNull();
    const spies = WRAPPED.map((method) => ({ method, mock: spy(method) }));

    await expectDone(
      serve(WITH_SECRET, () => {
        for (const line of forged) {
          for (const method of METHODS) console[method](line);
          console.assert(false, line);
        }
      }),
    );

    for (const { method, mock } of spies) {
      const written = mock.mock.calls
        .map((args) => args[method === "assert" ? 1 : 0])
        .filter((text): text is string => typeof text === "string" && text.includes("r_forged"));
      // The app's line is still written, only no longer as an SDK line.
      expect(written, method).toHaveLength(forged.length);
      for (const text of written) {
        expect(parseHitchLine(text), method).toBeNull();
        expect(text, method).not.toContain(SECRET);
      }
    }
  });

  it("a method chained over the wrapper after install still writes parseable ctx.log and tool_call lines", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const info = spy("info");
    const warn = spy("warn");
    const forged = JSON.stringify({
      hitch: 1,
      type: "tool_call",
      requestId: "r_forged",
      tool: "run",
      durationMs: 1,
      status: "ok",
    });
    /** What a logging library does: keeps the method it finds and calls it from its own. */
    const chain = (method: "info" | "warn") => {
      const previous = stored(method) as (...data: unknown[]) => void;
      console[method] = (...data: unknown[]) => {
        // Its own line, written while the SDK may be writing one, is still the app's.
        previous(forged);
        previous(...data);
      };
    };
    await expectDone(serve(WITH_SECRET, () => {}));
    info.mockClear();

    chain("info");
    await expectDone(
      serve(WITH_SECRET, (ctx) => {
        ctx.log.info(`key ${SECRET}`);
        console.info(forged);
        // Chained during the request: no install has seen this method yet.
        chain("warn");
        ctx.log.warn("late");
      }),
    );

    const split = (mock: typeof info) => {
      const written = mock.mock.calls.map((args) => args[0] as string);
      return {
        sdk: written.filter((text) => !text.includes("r_forged")),
        app: written.filter((text) => text.includes("r_forged")),
      };
    };
    expect(split(info).sdk).toEqual([
      '{"hitch":1,"type":"log","requestId":"r_42","level":"info","message":"key [REDACTED]"}',
      '{"hitch":1,"type":"tool_call","requestId":"r_42","tool":"run","durationMs":0,"status":"ok","userId":"probe.u1"}',
    ]);
    expect(split(warn).sdk).toEqual([
      '{"hitch":1,"type":"log","requestId":"r_42","level":"warn","message":"late"}',
    ]);
    for (const text of [...split(info).sdk, ...split(warn).sdk]) {
      expect(parseHitchLine(text), text).not.toBeNull();
    }
    const appLines = [...split(info).app, ...split(warn).app];
    expect(appLines.length).toBeGreaterThan(0);
    for (const text of appLines) {
      expect(parseHitchLine(text), text).toBeNull();
      expect(text).toContain(forged);
    }
  });

  it("the pass for an SDK line ends with its write, even when the console throws", async () => {
    const error = spy("error").mockImplementationOnce(() => {
      throw new Error("console-down");
    });
    const line = '{"hitch":1,"type":"log","requestId":"r_42","level":"error","message":"lost"}';

    await expectDone(
      serve(WITH_SECRET, (ctx) => {
        ctx.log.error("lost");
        console.error(line);
        ctx.log.error("lost");
        console.error(line);
      }),
    );

    const written = error.mock.calls.map((args) => parseHitchLine(args[0] as string) !== null);
    // The lost write, the app's copy, the SDK's own line, the app's copy again.
    expect(error.mock.calls[0]).toEqual([line]);
    expect(written).toEqual([true, false, true, false]);
  });

  it("a ctx.log line with a 1-char declared secret stays valid JSON", async () => {
    const out = spy("info");

    await expectDone(
      serve(
        { ...DEPLOYED, ONE: "e", [HITCH_BINDINGS.secretNames]: encodeSecretNames(["ONE"]) },
        (ctx) => {
          ctx.log.info("hello", { k: "see" });
        },
      ),
    );

    // Both of the SDK's lines went past the wrapper the request installed.
    expect(stored("info")).not.toBe(out);
    const lines = out.mock.calls.map((args) => parseHitchLine(args[0] as string));
    expect(lines).toEqual([
      {
        hitch: 1,
        type: "log",
        requestId: "r_42",
        level: "info",
        message: "h[REDACTED]llo",
        fields: { k: "s[REDACTED][REDACTED]" },
      },
      expect.objectContaining({
        type: "tool_call",
        requestId: "r_42",
        tool: "run",
        status: "ok",
        userId: "probe.u1",
      }),
    ]);
  });

  it("SDK lines are redacted once", async () => {
    const info = spy("info");
    const app = spy("log");

    await expectDone(
      serve(
        // A secret that "[REDACTED]" itself contains shows a second pass.
        { ...DEPLOYED, PART: "DACT", [HITCH_BINDINGS.secretNames]: encodeSecretNames(["PART"]) },
        (ctx) => {
          ctx.log.info("key DACT", { k: "DACT" });
          console.log("key DACT");
        },
      ),
    );

    expect(onlyCall(app)).toEqual(["key [REDACTED]"]);
    expect(info.mock.calls[0]).toEqual([
      '{"hitch":1,"type":"log","requestId":"r_42","level":"info","message":"key [REDACTED]","fields":{"k":"[REDACTED]"}}',
    ]);
  });

  it("ctx.log and tool_call lines pass the wrapper unchanged and are redacted once", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const spies = {
      debug: spy("debug"),
      info: spy("info"),
      warn: spy("warn"),
      error: spy("error"),
    };

    await expectDone(
      serve(
        {
          ...DEPLOYED,
          // Substrings of the envelope, of the tool name and of the user ID.
          A: "hitch",
          B: "r_42",
          C: "run",
          D: "member42",
          [HITCH_BINDINGS.secretNames]: encodeSecretNames(["A", "B", "C", "D"]),
        },
        (ctx) => {
          for (const level of ["debug", "info", "warn", "error"] as const) {
            ctx.log[level]("run by member42");
          }
        },
        "probe.member42",
      ),
    );

    const logLine = (level: string) =>
      `{"hitch":1,"type":"log","requestId":"r_42","level":"${level}","message":"[REDACTED] by [REDACTED]"}`;
    for (const level of ["debug", "warn", "error"] as const) {
      expect(spies[level].mock.calls, level).toEqual([[logLine(level)]]);
      expect(stored(level), level).not.toBe(spies[level]);
    }
    expect(spies.info.mock.calls).toEqual([
      [logLine("info")],
      [
        '{"hitch":1,"type":"tool_call","requestId":"r_42","tool":"run","durationMs":0,"status":"ok","userId":"probe.member42"}',
      ],
    ]);
    expect(stored("info")).not.toBe(spies.info);
  });
});

describe("unchanged behavior", () => {
  it("ctx.log and tool_call lines are byte-identical for a request with no secret in them", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const info = spy("info");

    await expectDone(
      serve(WITH_SECRET, (ctx) => {
        ctx.log.info("lesson served", { level: 3 });
      }),
    );

    expect(info.mock.calls).toEqual([
      [
        '{"hitch":1,"type":"log","requestId":"r_42","level":"info","message":"lesson served","fields":{"level":3}}',
      ],
      [
        '{"hitch":1,"type":"tool_call","requestId":"r_42","tool":"run","durationMs":0,"status":"ok","userId":"probe.u1"}',
      ],
    ]);
  });

  it("console arguments with no secret in them are written as before", async () => {
    const out = spy("log");

    await expectDone(
      serve(WITH_SECRET, () => {
        console.log("lesson %s", "served", { level: 3, tags: ["a", { b: null }] });
      }),
    );

    expect(onlyCall(out)).toEqual(["lesson %s", "served", { level: 3, tags: ["a", { b: null }] }]);
  });
});

describe("the public exports", () => {
  it("installConsoleRedaction isn't exported from @hitchapps/sdk/server", () => {
    // It exists, internally.
    expect(typeof (log as Record<string, unknown>).installConsoleRedaction).toBe("function");
    for (const entry of [server, contract, contractApi]) {
      expect(Object.keys(entry)).not.toContain("installConsoleRedaction");
    }
  });
});
