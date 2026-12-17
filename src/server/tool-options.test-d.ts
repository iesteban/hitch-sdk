import { describe, expectTypeOf, it } from "vitest";
import { createApp, type InferToolData, type ToolAnnotations, z } from "./index";

const app = createApp({ name: "lingo" });

describe("tool `output` option", () => {
  it("types the handle's data from the output schema", () => {
    const handle = app.tool(
      "next_lesson",
      { description: "d", input: z.object({}), output: z.object({ level: z.number() }) },
      () => ({ text: "ok", data: { level: 1 } }),
    );

    expectTypeOf<InferToolData<typeof handle>>().toEqualTypeOf<{ level: number }>();
  });

  it("rejects handler data that does not match the output schema", () => {
    app.tool(
      "bad_lesson",
      { description: "d", input: z.object({}), output: z.object({ level: z.number() }) },
      // @ts-expect-error data.level must be a number
      () => ({ text: "ok", data: { level: "one" } }),
    );
  });

  it("keeps inferring from the handler's return without `output`", () => {
    const handle = app.tool("plain", { description: "d", input: z.object({}) }, () => ({
      text: "ok",
      data: { n: 1 },
    }));

    expectTypeOf<InferToolData<typeof handle>>().toEqualTypeOf<{ n: number }>();
  });
});

describe("tool `annotations` option", () => {
  it("accepts the MCP ToolAnnotations fields", () => {
    app.tool(
      "annotated",
      {
        description: "d",
        input: z.object({}),
        annotations: {
          title: "T",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      () => ({ text: "ok" }),
    );
  });

  it("rejects an unknown annotation key", () => {
    const annotations: ToolAnnotations = {
      // @ts-expect-error unknown annotation key
      dangerousHint: true,
    };
    void annotations;
  });

  it("exports ToolAnnotations from @hitchapps/sdk/server, the type of the option", () => {
    expectTypeOf<ToolAnnotations>().toEqualTypeOf<
      NonNullable<Parameters<typeof app.tool>[1]["annotations"]>
    >();
  });
});
