// T2r: PR2 close-review corrections, type level (items A and B).
import { describe, expectTypeOf, it } from "vitest";
import { createApp, type Store, type StoreListOptions, z } from "./index";

describe("A: paging under exactOptionalPropertyTypes", () => {
  it("compiles the documented paging loop", () => {
    const app = createApp({ name: "typed" });
    app.tool("t", { description: "d", input: z.object({}) }, async (_i, ctx) => {
      let cursor: string | undefined;
      do {
        const page = await ctx.app.store.list({ prefix: "s:", cursor });
        cursor = page.cursor;
      } while (cursor);
      return { text: "ok" };
    });
  });

  it("exports StoreListOptions as the list options type", () => {
    expectTypeOf<Parameters<Store["list"]>[0]>().toEqualTypeOf<StoreListOptions | undefined>();
    const explicit: StoreListOptions = { prefix: undefined, limit: undefined, cursor: undefined };
    void explicit;
  });
});

describe("B: docs/sdk-design.md §2.1 server example", () => {
  it("compiles with ctx.user guarded and a typed store get", () => {
    const app = createApp({ name: "lingo" });
    app.widget("lesson", { entry: "widgets/lesson.tsx" });
    app.tool(
      "next_lesson",
      {
        description: "Opens the lesson card with the user's next lesson",
        input: z.object({ language: z.string() }),
        widget: "lesson",
      },
      async ({ language }, ctx) => {
        if (!ctx.user) throw new Error("sign in first");
        const progress = (await ctx.user.store.get<{ level: number }>("progress")) ?? { level: 1 };
        return {
          text: `Level ${progress.level} ${language} lesson`,
          data: { level: progress.level, language },
        };
      },
    );
  });
});
