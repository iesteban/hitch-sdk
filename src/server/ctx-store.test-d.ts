// S2: the storage capability contract and the `Store` type of ctx (docs/sdk-design.md §3.2, §8).
import type { HitchProps, HitchStorageCapability } from "@hitchapps/sdk/contract";
import { describe, expectTypeOf, it } from "vitest";
import { createApp, z } from "./index";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

describe("storage capability contract", () => {
  it("exports HitchStorageCapability with get, set, delete and list taking a space", () => {
    expectTypeOf<HitchStorageCapability["get"]>().parameter(0).toEqualTypeOf<"user" | "app">();
    expectTypeOf<HitchStorageCapability["set"]>().parameter(0).toEqualTypeOf<"user" | "app">();
    expectTypeOf<HitchStorageCapability["delete"]>().parameter(0).toEqualTypeOf<"user" | "app">();
    expectTypeOf<HitchStorageCapability["list"]>().parameter(0).toEqualTypeOf<"user" | "app">();
    expectTypeOf<HitchStorageCapability["delete"]>().returns.resolves.toEqualTypeOf<boolean>();
  });

  it("adds optional storage to HitchProps", () => {
    expectTypeOf<HitchProps["storage"]>().toEqualTypeOf<HitchStorageCapability | undefined>();
    const props: HitchProps = { version: 1, requestId: "r_1" };
    void props;
  });
});

describe("ctx stores", () => {
  it("types ctx.app.store and ctx.user?.store as Store", () => {
    const app = createApp({ name: "typed" });
    app.tool("t", { description: "d", input: z.object({}) }, async (_i, ctx) => {
      const store = ctx.app.store;
      expectTypeOf(store.get).parameter(0).toBeString();
      expectTypeOf(store.get("k")).resolves.toEqualTypeOf<JsonValue | undefined>();
      expectTypeOf(store.set).parameters.toEqualTypeOf<[key: string, value: JsonValue]>();
      expectTypeOf(store.set("k", 1)).resolves.toEqualTypeOf<void>();
      expectTypeOf(store.delete("k")).resolves.toEqualTypeOf<boolean>();
      expectTypeOf(store.list()).resolves.toEqualTypeOf<{ keys: string[]; cursor?: string }>();
      expectTypeOf(store.list)
        .parameter(0)
        // T2r item A (L14): each field also accepts undefined, so a paging loop can pass `cursor`.
        .toEqualTypeOf<
          | { prefix?: string | undefined; limit?: number | undefined; cursor?: string | undefined }
          | undefined
        >();
      expectTypeOf(ctx.user?.store).toEqualTypeOf<typeof store | undefined>();
      return { text: "ok" };
    });
  });

  it("keeps ctx.user possibly undefined, so ctx.user.store needs a check", () => {
    const app = createApp({ name: "typed" });
    app.tool("t", { description: "d", input: z.object({}) }, async (_i, ctx) => {
      // @ts-expect-error ctx.user may be undefined
      await ctx.user.store.get("k");
      return { text: "ok" };
    });
  });
});
