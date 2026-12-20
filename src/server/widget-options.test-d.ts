import type { McpUiResourceMeta } from "@modelcontextprotocol/ext-apps";
import { describe, expectTypeOf, it } from "vitest";
import { createApp } from "./index";
import type { WidgetResource } from "./widget";

const app = createApp({ name: "lingo" });

describe("app.widget options", () => {
  it('app.widget takes preferredDisplayMode "fullscreen" and refuses "inline" and "pip"', () => {
    app.widget("lesson", { entry: "widgets/lesson.tsx", preferredDisplayMode: "fullscreen" });
    // @ts-expect-error "inline" is both hosts' default, not an option value
    app.widget("a", { entry: "widgets/a.tsx", preferredDisplayMode: "inline" });
    // @ts-expect-error neither host documents "pip" for this key
    app.widget("b", { entry: "widgets/b.tsx", preferredDisplayMode: "pip" });
  });

  it("ext-apps' McpUiResourceMeta, the read item's `_meta.ui` type, takes availableDisplayModes and preferredDisplayMode (S5)", () => {
    expectTypeOf<McpUiResourceMeta>().toHaveProperty("availableDisplayModes");
    expectTypeOf<McpUiResourceMeta>().toHaveProperty("preferredDisplayMode");
    // The read item's `_meta.ui` is ext-apps' type itself, with no local extension (S5).
    expectTypeOf<WidgetResource["readMeta"]["ui"]>().toEqualTypeOf<McpUiResourceMeta>();
    const ui: McpUiResourceMeta = {
      availableDisplayModes: ["inline", "fullscreen"],
      preferredDisplayMode: "fullscreen",
    };
    expectTypeOf(ui.availableDisplayModes).toEqualTypeOf<
      ("inline" | "fullscreen" | "pip")[] | undefined
    >();
    // @ts-expect-error a mode outside the draft's three is refused
    const bad: McpUiResourceMeta = { preferredDisplayMode: "sideways" };
    void bad;
  });

  it("app.widget takes displayModes of inline, fullscreen and pip, an as const list included, and refuses other strings", () => {
    app.widget("c", { entry: "widgets/c.tsx", displayModes: ["inline", "fullscreen", "pip"] });
    const modes = ["inline", "fullscreen"] as const;
    app.widget("d", {
      entry: "widgets/d.tsx",
      displayModes: modes,
      preferredDisplayMode: "fullscreen",
    });
    // @ts-expect-error a mode outside the draft's three is refused
    app.widget("e", { entry: "widgets/e.tsx", displayModes: ["inline", "sideways"] });
    // @ts-expect-error the option is a list, not one mode
    app.widget("f", { entry: "widgets/f.tsx", displayModes: "inline" });
  });
});
