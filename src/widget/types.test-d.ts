// Type-level tests, checked by `pnpm typecheck` (tsc), not run by Vitest.
import { describe, expectTypeOf, it } from "vitest";
import type { WidgetProviderProps } from "../react/provider";
import type {
  App,
  InferToolName,
  JsonObject,
  McpUiDisplayMode,
  McpUiHostCapabilities,
  PollOptions,
  SafeArea,
  ToolHandle,
  Widget,
  WidgetActionName,
  WidgetActions,
} from "./index";
import { createWidget } from "./index";

type NextLesson = ToolHandle<{ language: string }, { level: number }, "next_lesson">;

declare const widget: Widget;

describe("Widget.callTool is typed by the handle and called by name", () => {
  it("widget.callTool<typeof tool>(name, input) types the input and data from the root", () => {
    expectTypeOf(widget.callTool<NextLesson>).parameters.toEqualTypeOf<
      ["next_lesson", { language: string }]
    >();
    expectTypeOf(widget.callTool<NextLesson>).returns.toEqualTypeOf<
      Promise<{ level: number } | undefined>
    >();
    // @ts-expect-error "next_lessn" is not the handle's name
    widget.callTool<NextLesson>("next_lessn", { language: "es" });
    // @ts-expect-error language is a string
    widget.callTool<NextLesson>("next_lesson", { language: 1 });
  });

  it("widget.callTool without a type argument takes any name and gives JsonObject data", () => {
    expectTypeOf(widget.callTool("anything", { whatever: 1 })).toEqualTypeOf<
      Promise<JsonObject | undefined>
    >();
  });

  it("InferToolName of a hand-written ToolHandle<I, D> is string", () => {
    expectTypeOf<InferToolName<ToolHandle<{ a: string }, { b: number }>>>().toEqualTypeOf<string>();
    expectTypeOf<InferToolName<NextLesson>>().toEqualTypeOf<"next_lesson">();
  });
});

describe("Widget.poll is typed by the handle", () => {
  it("widget.poll<typeof tool> types its input and onData", () => {
    expectTypeOf(widget.poll<NextLesson>).parameters.toEqualTypeOf<
      ["next_lesson", { language: string }, PollOptions<NextLesson>]
    >();
    expectTypeOf(widget.poll<NextLesson>).returns.toEqualTypeOf<() => void>();
    expectTypeOf<Parameters<PollOptions<NextLesson>["onData"]>>().toEqualTypeOf<
      [{ level: number } | undefined]
    >();
    expectTypeOf<Parameters<PollOptions<NextLesson>["onError"]>>().toEqualTypeOf<[Error]>();
    expectTypeOf<PollOptions<NextLesson>["intervalMs"]>().toEqualTypeOf<number>();
    widget.poll<NextLesson>(
      "next_lesson",
      // @ts-expect-error language is a string
      { language: 1 },
      { intervalMs: 1, onData() {}, onError() {} },
    );
    widget.poll<NextLesson>(
      // @ts-expect-error "next_lessn" is not the handle's name
      "next_lessn",
      { language: "es" },
      { intervalMs: 1, onData() {}, onError() {} },
    );
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      {
        intervalMs: 1000,
        onData(data) {
          expectTypeOf(data).toEqualTypeOf<{ level: number } | undefined>();
        },
        onError(error) {
          expectTypeOf(error).toEqualTypeOf<Error>();
        },
      },
    );
  });
});

describe("Widget host actions (T7e3)", () => {
  it("requestDisplayMode takes a mode or a list and resolves the mode the host returned", () => {
    expectTypeOf(widget.requestDisplayMode).parameters.toEqualTypeOf<
      [McpUiDisplayMode | readonly McpUiDisplayMode[]]
    >();
    expectTypeOf(widget.requestDisplayMode).returns.toEqualTypeOf<Promise<McpUiDisplayMode>>();
    void widget.requestDisplayMode("fullscreen");
    void widget.requestDisplayMode(["pip", "fullscreen"] as const);
    // @ts-expect-error "sideways" is not a display mode
    void widget.requestDisplayMode("sideways");
  });

  it("supports takes a host capability name and returns a boolean", () => {
    expectTypeOf(widget.supports).parameters.toEqualTypeOf<[keyof McpUiHostCapabilities]>();
    expectTypeOf(widget.supports).returns.toEqualTypeOf<boolean>();
    widget.supports("openLinks");
    // @ts-expect-error "teleport" is not a host capability
    widget.supports("teleport");
  });

  it("actions are the App's methods of the same name, with the same signatures", () => {
    expectTypeOf<WidgetActionName>().toEqualTypeOf<
      "sendMessage" | "updateModelContext" | "createSamplingMessage" | "openLink" | "downloadFile"
    >();
    expectTypeOf<WidgetActions>().toEqualTypeOf<{
      readonly [K in WidgetActionName]: App[K];
    }>();
    expectTypeOf(widget.actions).toEqualTypeOf<WidgetActions>();
    expectTypeOf(widget.actions.sendMessage).toEqualTypeOf<App["sendMessage"]>();
    expectTypeOf(widget.actions.updateModelContext).toEqualTypeOf<App["updateModelContext"]>();
    expectTypeOf(widget.actions.createSamplingMessage).toEqualTypeOf<
      App["createSamplingMessage"]
    >();
    expectTypeOf(widget.actions.openLink).toEqualTypeOf<App["openLink"]>();
    expectTypeOf(widget.actions.downloadFile).toEqualTypeOf<App["downloadFile"]>();
  });

  it("getSafeArea returns a SafeArea of four numbers", () => {
    expectTypeOf<SafeArea>().toEqualTypeOf<{
      top: number;
      right: number;
      bottom: number;
      left: number;
    }>();
    expectTypeOf(widget.getSafeArea).returns.toEqualTypeOf<SafeArea>();
  });

  it("getAvailableDisplayModes returns the display modes", () => {
    expectTypeOf(widget.getAvailableDisplayModes).returns.toEqualTypeOf<McpUiDisplayMode[]>();
    expectTypeOf(widget.getAvailableDisplayModes).parameters.toEqualTypeOf<[]>();
  });
});

describe("displayModes is a readonly list (S4)", () => {
  it("createWidget and WidgetProvider take displayModes as a readonly list: an as const list fits both (app.widget's side: server/widget-options.test-d.ts)", () => {
    const modes = ["inline", "fullscreen"] as const;

    createWidget({ name: "lesson", displayModes: modes });
    const props: WidgetProviderProps = { name: "lesson", displayModes: modes };

    expectTypeOf(props.displayModes).toEqualTypeOf<readonly McpUiDisplayMode[] | undefined>();
    // @ts-expect-error an unknown mode is still refused
    createWidget({ name: "lesson", displayModes: ["sideways"] });
  });
});
