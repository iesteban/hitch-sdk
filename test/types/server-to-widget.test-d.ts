// End-to-end type test for ADR 0001: a handle created by `app.tool` on the server types the
// widget's hooks through a type-only import, exactly as an app's widget would use it.
// Lives outside src/ because it deliberately imports both sides; checked by `pnpm typecheck`.
import { describe, expectTypeOf, it } from "vitest";
import { useCallTool, useToolResult } from "../../src/react/index";
import { createApp, z } from "../../src/server/index";

const app = createApp({ name: "lingo" });

const nextLesson = app.tool(
  "next_lesson",
  { description: "Opens the lesson card", input: z.object({ language: z.string() }) },
  ({ language }) => ({ text: `Lesson in ${language}`, data: { level: 1, language } }),
);

describe("server handle → widget hook", () => {
  it("infers the widget's data type from the server tool", () => {
    expectTypeOf(useToolResult<typeof nextLesson>).returns.toEqualTypeOf<
      { level: number; language: string } | undefined
    >();
  });
});

const schema = z.object({ language: z.string() });
const explicitHandle = app.tool<typeof schema, { level: number }>(
  "explicit_tool",
  { description: "Typed with explicit generics", input: schema },
  () => ({ text: "ok", data: { level: 1 } }),
);

const greet = app.tool(
  "greet",
  { description: "Greets", input: z.object({ name: z.string().default("friend") }) },
  ({ name }) => {
    // The handler gets the parsed value: the default has run.
    expectTypeOf(name).toEqualTypeOf<string>();
    return { text: `Hello ${name}`, data: { greeting: name } };
  },
);

describe("server handle → widget useCallTool, by name", () => {
  it("useCallTool<typeof tool>(name) takes the tool's input and returns its data, from an app.tool handle", () => {
    const lesson = useCallTool<typeof nextLesson>("next_lesson");

    expectTypeOf(nextLesson.name).toEqualTypeOf<"next_lesson">();
    expectTypeOf<Parameters<typeof lesson.call>[0]>().toEqualTypeOf<{ language: string }>();
    expectTypeOf(lesson.data).toEqualTypeOf<{ level: number; language: string } | undefined>();
    // @ts-expect-error language is a string
    void lesson.call({ language: 1 });
  });

  it("a name other than the handle's is a type error", () => {
    // @ts-expect-error "next_lessn" is not "next_lesson"
    useCallTool<typeof nextLesson>("next_lessn");
  });

  it("a field with a default is optional in the widget's input (z.input)", () => {
    const greeting = useCallTool<typeof greet>("greet");

    expectTypeOf<Parameters<typeof greeting.call>[0]>().toEqualTypeOf<{
      name?: string | undefined;
    }>();
    void greeting.call({});
    void greeting.call({ name: "Ana" });
  });

  it("a handle from an explicit app.tool<I, D> accepts any name", () => {
    const explicit = useCallTool<typeof explicitHandle>("any_name_at_all");

    expectTypeOf<Parameters<typeof explicit.call>[0]>().toEqualTypeOf<{ language: string }>();
    expectTypeOf(explicit.data).toEqualTypeOf<{ level: number } | undefined>();
  });
});
