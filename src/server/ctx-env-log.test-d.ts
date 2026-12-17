// S3: types of `ctx.env` and `ctx.log` (docs/sdk-design.md §3.3, §3.4). `Logger` and `JsonObject` are the
// names docs/sdk-design.md uses; both are exported from the server entry point.
import { describe, expectTypeOf, it } from "vitest";
import { createApp, type JsonObject, type Logger, z } from "./index";

describe("ctx.env", () => {
  it("is Readonly<Record<string, unknown>>", () => {
    const app = createApp({ name: "typed" });
    app.tool("t", { description: "d", input: z.object({}) }, async (_i, ctx) => {
      expectTypeOf(ctx.env).toEqualTypeOf<Readonly<Record<string, unknown>>>();
      // @ts-expect-error ctx.env is readonly
      ctx.env.X = 1;
      return { text: "ok" };
    });
  });
});

describe("ctx.log", () => {
  it("is a Logger with debug, info, warn and error(message, fields?: JsonObject)", () => {
    for (const level of ["debug", "info", "warn", "error"] as const) {
      // The whole function type: with exactOptionalPropertyTypes, `.parameters` of an optional
      // parameter is `JsonObject | undefined` and can never equal `[fields?: JsonObject]`.
      expectTypeOf<Logger[typeof level]>().toEqualTypeOf<
        (message: string, fields?: JsonObject) => void
      >();
      expectTypeOf<Logger[typeof level]>().returns.toBeVoid();
    }
    const app = createApp({ name: "typed" });
    app.tool("t", { description: "d", input: z.object({}) }, async (_i, ctx) => {
      expectTypeOf(ctx.log).toEqualTypeOf<Logger>();
      ctx.log.info("hello");
      ctx.log.error("bad", { code: 1, tags: ["a"] });
      // @ts-expect-error fields must be an object, not a string
      ctx.log.warn("x", "y");
      return { text: "ok" };
    });
  });
});
