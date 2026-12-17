// S5: `ctx.user` is possibly undefined in a tool handler, so apps must check it before use
// (docs/sdk-design.md §3.1). sdk-context S2 adds `ctx.user.store`.
import { describe, expectTypeOf, it } from "vitest";
import { createApp, type Store, z } from "../../src/server/index";

describe("ctx.user type", () => {
  it("is { id: string; store: Store } | undefined in a tool handler", () => {
    const app = createApp({ name: "typed" });
    app.tool("who", { description: "Reports the user", input: z.object({}) }, (_input, ctx) => {
      expectTypeOf(ctx.user).toEqualTypeOf<
        { readonly id: string; readonly store: Store } | undefined
      >();
      return { text: ctx.user?.id ?? "anonymous" };
    });
  });
});
