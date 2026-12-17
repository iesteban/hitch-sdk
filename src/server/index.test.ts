import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp, ToolError, z } from "./index";

describe("createApp", () => {
  it("returns a handle that carries the tool's name", () => {
    const app = createApp({ name: "lingo" });
    const handle = app.tool(
      "next_lesson",
      { description: "Opens the lesson card", input: z.object({ language: z.string() }) },
      ({ language }) => ({ text: `Lesson in ${language}`, data: { level: 1, language } }),
    );

    expect(handle).toEqual({ name: "next_lesson" });
  });

  it("rejects a tool name that is already registered", () => {
    const app = createApp({ name: "lingo" });
    const definition = { description: "Opens the lesson card", input: z.object({}) };
    app.tool("next_lesson", definition, () => ({ text: "ok" }));

    expect(() => app.tool("next_lesson", definition, () => ({ text: "ok" }))).toThrow(
      /already registered/,
    );
  });

  it("rejects a widget name that is already registered", () => {
    const app = createApp({ name: "lingo" });
    app.widget("lesson", { entry: "widgets/lesson.tsx" });

    expect(() => app.widget("lesson", { entry: "widgets/other.tsx" })).toThrow(
      /already registered/,
    );
  });

  it("serves MCP on POST /mcp instead of answering 501", async () => {
    const app = createApp({ name: "lingo" });
    const response = await app.fetch(
      new Request("http://localhost/mcp", { method: "POST" }),
      {},
      createExecutionContext(),
    );

    // The MCP handler answers a POST without a JSON body with 415, not the old 501 stub.
    expect(response.status).toBe(415);
    expect(await response.text()).not.toContain("not implemented yet");
  });
});

describe("ToolError", () => {
  it("is an Error named ToolError", () => {
    const error = new ToolError("No lesson found");

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ToolError");
    expect(error.message).toBe("No lesson found");
  });
});
