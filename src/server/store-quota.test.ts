// free-plan-quotas T4a (S3): the SDK names the storage quota error and turns the gateway's
// rejection (RPC keeps only `name` and `message`, ADR 0036) back into `StorageQuotaExceededError`.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HitchStorageCapability } from "./contract";
import { STORAGE_MESSAGES, STORAGE_QUOTA_ERROR_NAME } from "./contract";
import { createApp, StorageQuotaExceededError, ToolError, z } from "./index";
import { createMemoryStorage, createStore } from "./store";

function rejecting(error: unknown, ops: ("set" | "delete")[]): HitchStorageCapability {
  const base = createMemoryStorage();
  const out = { ...base };
  if (ops.includes("set")) out.set = () => Promise.reject(error);
  if (ops.includes("delete")) out.delete = () => Promise.reject(error);
  return out;
}

describe("storage quota contract", () => {
  it("names the quota message and error name", () => {
    expect(STORAGE_MESSAGES.quota).toBe("Storage limit reached for this app");
    expect(STORAGE_QUOTA_ERROR_NAME).toBe("StorageQuotaExceededError");
  });

  it("StorageQuotaExceededError is an Error with the contract's name and message", () => {
    const error = new StorageQuotaExceededError();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe(STORAGE_QUOTA_ERROR_NAME);
    expect(error.message).toBe(STORAGE_MESSAGES.quota);
  });
});

describe("createStore quota mapping", () => {
  it("a set rejected with the quota error's name throws StorageQuotaExceededError with its message", async () => {
    const wire = Object.assign(new Error("anything the wire carried"), {
      name: STORAGE_QUOTA_ERROR_NAME,
    });
    const store = createStore(rejecting(wire, ["set"]), "app");
    const caught = await store.set("k", 1).catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(StorageQuotaExceededError);
    expect((caught as Error).message).toBe("Storage limit reached for this app");
  });

  it("other rejections pass through unchanged", async () => {
    const other = new TypeError("boom");
    const store = createStore(rejecting(other, ["set"]), "user");
    const caught = await store.set("k", 1).catch((e: unknown) => e);
    expect(caught).toBe(other);
  });

  it("a delete rejection passes through unchanged, even one named like the quota error", async () => {
    const wire = Object.assign(new Error("x"), { name: STORAGE_QUOTA_ERROR_NAME });
    const store = createStore(rejecting(wire, ["delete"]), "app");
    const caught = await store.delete("k").catch((e: unknown) => e);
    expect(caught).toBe(wire);
  });

  it("successful set and delete still work", async () => {
    const store = createStore(createMemoryStorage(), "app");
    await store.set("k", { a: 1 });
    expect(await store.get("k")).toEqual({ a: 1 });
    expect(await store.delete("k")).toBe(true);
    expect(await store.get("k")).toBeUndefined();
  });

  it("the development store takes several MB in one store without any quota check", async () => {
    const store = createStore(createMemoryStorage(), "app");
    const big = "x".repeat(100_000);
    for (let i = 0; i < 60; i++) await store.set(`k${i}`, big);
    expect(await store.get("k59")).toBe(big);
  });
});

describe("the quota error through a tool (docs/sdk-design.md §10)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const wireError = () =>
    Object.assign(new Error("anything the wire carried"), { name: STORAGE_QUOTA_ERROR_NAME });

  function appWith(handler: (set: () => Promise<void>) => Promise<{ text: string }>) {
    const app = createApp({ name: "quota" });
    app.tool("save", { description: "Saves", input: z.object({}) }, (_i, ctx) =>
      handler(() => ctx.app.store.set("k", 1)),
    );
    return app;
  }

  async function callSave(app: ReturnType<typeof appWith>, rejection: unknown) {
    const storage: HitchStorageCapability = {
      ...createMemoryStorage(),
      set: () => Promise.reject(rejection),
    };
    const props = { hitch: { version: 1, requestId: "r_q", userId: "quota.u1", storage } };
    const client = new Client(
      { name: "test", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL("https://app.example/mcp"), {
        fetch: (url, init) =>
          app.fetch(new Request(url, init), { HITCH_ENVIRONMENT: "staging" }, {
            waitUntil() {},
            passThroughOnException() {},
            props,
          } as never),
      }),
    );
    return client.callTool({ name: "save", arguments: {} });
  }

  const hitchLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter((args) => typeof args[0] === "string" && args[0].includes('"hitch"'));

  it("hands the handler a StorageQuotaExceededError it can catch", async () => {
    const app = appWith(async (set) => {
      try {
        await set();
        return { text: "stored" };
      } catch (error) {
        return { text: error instanceof StorageQuotaExceededError ? "caught quota" : "other" };
      }
    });
    const result = await callSave(app, wireError());
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: "caught quota" }]);
  });

  it("answers an uncaught quota error as isError with the quota message and one warn line", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const app = appWith(async (set) => {
      await set();
      return { text: "stored" };
    });

    const result = await callSave(app, wireError());

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "Storage limit reached for this app" }]);
    const warned = hitchLines(warn);
    expect(warned).toHaveLength(1);
    expect(String(warned[0]?.[0])).toContain("StorageQuotaExceededError");
    // abuse T30b (S18, L54): what still works while storage is full, and how it ends.
    expect(JSON.parse(String(warned[0]?.[0])).fields.hint).toBe(
      "Storage is full, for the account across its apps or for this user. Only a set that grows a store fails; reads, deletes and other sets work. A full account takes new data again a few minutes after it is below 90% of its limit. To word it differently, catch the error and throw a ToolError.",
    );
    expect(String(warned[0]?.[0])).toContain("save");
    expect(hitchLines(error)).toHaveLength(0);
  });

  it("still answers the generic text for a plain Error and a ToolError's own message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const plain = await callSave(
      appWith(async () => {
        throw new Error("database password is hunter2");
      }),
      wireError(),
    );
    expect(plain.isError).toBe(true);
    expect(plain.content).toEqual([{ type: "text", text: "Tool `save` failed (request r_q)" }]);

    const tool = await callSave(
      appWith(async () => {
        throw new ToolError("No lesson found");
      }),
      wireError(),
    );
    expect(tool.content).toEqual([{ type: "text", text: "No lesson found" }]);
  });
});

describe("StorageQuotaExceededError name type", () => {
  it("is the readonly literal 'StorageQuotaExceededError'", () => {
    const error = new StorageQuotaExceededError();
    const name: "StorageQuotaExceededError" = error.name;
    expect(name).toBe("StorageQuotaExceededError");
    // @ts-expect-error name is readonly
    error.name = "StorageQuotaExceededError";
  });
});
