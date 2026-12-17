import { describe, expect, it } from "vitest";
import { createApp, z } from "./index";

const definition = { description: "A tool", input: z.object({}) };
const handler = () => ({ text: "ok" });

describe("app.tool name rule (MCP 2026-07-28: 1-128 chars of A-Z a-z 0-9 _ - .)", () => {
  it.each([
    ["an empty name", ""],
    ["a name of 129 characters", "a".repeat(129)],
    ["a name with a space", "next lesson"],
    ["a name with a comma", "next,lesson"],
    ["a name with a slash", "next/lesson"],
  ])("rejects %s at registration", (_label, name) => {
    const app = createApp({ name: "lingo" });

    expect(() => app.tool(name, definition, handler)).toThrow(/tool name/i);
  });

  it("names the offending tool in the error", () => {
    const app = createApp({ name: "lingo" });

    expect(() => app.tool("next lesson", definition, handler)).toThrow(/next lesson/);
  });

  it.each([
    ["128 characters", "a".repeat(128)],
    ["a dotted name", "admin.tools.list"],
    ["upper case, digits and underscore", "DATA_EXPORT_v2"],
    ["a hyphenated name", "get-user"],
  ])("accepts %s", (_label, name) => {
    const app = createApp({ name: "lingo" });

    expect(app.tool(name, definition, handler)).toEqual({ name });
  });
});

describe("app.tool widget link", () => {
  it("rejects a tool whose widget is not registered yet, naming the tool and the widget", () => {
    const app = createApp({ name: "lingo" });

    const register = () => app.tool("next_lesson", { ...definition, widget: "lesson" }, handler);

    expect(register).toThrow(/next_lesson/);
    expect(register).toThrow(/widget "lesson"/);
    expect(register).toThrow(/app\.widget/);
    expect(register).toThrow(/no widgets are registered/i);
  });

  it("lists the registered widgets, so a typo in the widget name shows", () => {
    const app = createApp({ name: "lingo" });
    app.widget("lesson", { entry: "widgets/lesson.tsx" });
    app.widget("card", { entry: "widgets/card.tsx" });

    const register = () => app.tool("next_lesson", { ...definition, widget: "lessson" }, handler);

    expect(register).toThrow(/widget "lessson"/);
    expect(register).toThrow(/registered widgets: "lesson", "card"/i);
  });

  it("accepts a tool registered after its widget", () => {
    const app = createApp({ name: "lingo" });
    app.widget("lesson", { entry: "widgets/lesson.tsx" });

    expect(app.tool("next_lesson", { ...definition, widget: "lesson" }, handler)).toEqual({
      name: "next_lesson",
    });
  });

  it("still accepts a tool without a widget", () => {
    const app = createApp({ name: "lingo" });

    expect(app.tool("plain", definition, handler)).toEqual({ name: "plain" });
  });
});
