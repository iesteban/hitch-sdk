// Type-level tests, checked by `pnpm typecheck` (tsc), not run by Vitest.

import type { App, McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import { describe, expectTypeOf, it } from "vitest";
import type { JsonObject, ToolHandle } from "../core/types";
import type { SafeArea } from "../widget/index";
import {
  type CallOutcome,
  type Optional,
  type UseCallTool,
  type UseDisplayMode,
  useCallTool,
  useDisplayMode,
  useDownloadFile,
  useModelContext,
  useOpenLink,
  useSafeArea,
  useSampling,
  useSendMessage,
  useToolInput,
  useToolResult,
} from "./index";

type NextLesson = ToolHandle<{ language: string }, { level: number; language: string }>;
type NamedLesson = ToolHandle<
  { language: string },
  { level: number; language: string },
  "next_lesson"
>;

describe("hook types follow the tool handle", () => {
  it("useToolResult returns the tool's data type", () => {
    expectTypeOf(useToolResult<NextLesson>).returns.toEqualTypeOf<
      { level: number; language: string } | undefined
    >();
  });

  it("useCallTool takes the tool's input and returns its data", () => {
    // Rewritten from the by-handle form: the name is the argument, the handle only types it.
    expectTypeOf(useCallTool<NextLesson>).returns.toEqualTypeOf<UseCallTool<NextLesson>>();
    expectTypeOf<Parameters<UseCallTool<NextLesson>["call"]>[0]>().toEqualTypeOf<{
      language: string;
    }>();
    expectTypeOf<UseCallTool<NextLesson>["data"]>().toEqualTypeOf<
      { level: number; language: string } | undefined
    >();
    expectTypeOf(useCallTool<NamedLesson>)
      .parameter(0)
      .toEqualTypeOf<"next_lesson">();
    useCallTool<NamedLesson>("next_lesson");
    useCallTool<NextLesson>("any_name_for_a_handle_without_a_literal");
  });

  it('useCallTool("x") without a type argument gives JsonObject data', () => {
    const call = useCallTool("x");

    expectTypeOf(call.data).toEqualTypeOf<JsonObject | undefined>();
    expectTypeOf<Parameters<typeof call.call>[0]>().toEqualTypeOf<unknown>();
  });

  it("call() resolves CallOutcome", () => {
    expectTypeOf<ReturnType<UseCallTool<NamedLesson>["call"]>>().toEqualTypeOf<
      Promise<CallOutcome<NamedLesson>>
    >();
    expectTypeOf<CallOutcome<NamedLesson>>().toEqualTypeOf<{
      data: { level: number; language: string } | undefined;
      error: Error | undefined;
    }>();
  });

  it("a name other than the handle's is a type error", () => {
    // @ts-expect-error "next_lessn" is not the handle's name
    useCallTool<NamedLesson>("next_lessn");
  });
});

describe("useToolInput narrows on partial", () => {
  it("useToolInput gives the full input type only when partial is false", () => {
    const state = useToolInput<NextLesson>();
    if (state.partial) {
      expectTypeOf(state.input).toEqualTypeOf<Partial<{ language: string }>>();
    } else {
      expectTypeOf(state.input).toEqualTypeOf<{ language: string } | undefined>();
    }
  });
});

describe("refetchInterval needs input when the tool's input has a required field", () => {
  type GetState = ToolHandle<Record<string, never>, { level: number }, "get_state">;
  type Filtered = ToolHandle<{ topic?: string }, { level: number }, "get_filtered">;

  it("refetchInterval without input doesn't compile for a tool with a required field", () => {
    // @ts-expect-error next_lesson's input has a required field, so polling needs `input`
    useCallTool<NamedLesson>("next_lesson", { refetchInterval: 2000 });
    useCallTool<NamedLesson>("next_lesson", {
      input: { language: "es" },
      refetchInterval: 2000,
    });
    // Input without refetchInterval is allowed (nothing polls), and so are no options.
    useCallTool<NamedLesson>("next_lesson", { input: { language: "es" } });
    useCallTool<NamedLesson>("next_lesson", {});
    useCallTool<NamedLesson>("next_lesson");
    // @ts-expect-error the input is checked against the tool's input type
    useCallTool<NamedLesson>("next_lesson", { input: { language: 1 }, refetchInterval: 2000 });
  });

  it("refetchInterval may leave input out for a z.object({}) tool", () => {
    useCallTool<GetState>("get_state", { refetchInterval: 2000 });
    useCallTool<GetState>("get_state", { input: {}, refetchInterval: 2000 });
    // An input whose fields are all optional may leave it out too.
    useCallTool<Filtered>("get_filtered", { refetchInterval: 2000 });
    // @ts-expect-error refetchInterval is a number of milliseconds
    useCallTool<GetState>("get_state", { refetchInterval: "2000" });
  });
});

describe("the host action hooks (T7e3)", () => {
  it("useDisplayMode().request takes a mode or a list and resolves the mode the host returned", () => {
    expectTypeOf(useDisplayMode).returns.toEqualTypeOf<UseDisplayMode>();
    expectTypeOf<UseDisplayMode["mode"]>().toEqualTypeOf<McpUiDisplayMode>();
    expectTypeOf<UseDisplayMode["available"]>().toEqualTypeOf<McpUiDisplayMode[]>();
    expectTypeOf<UseDisplayMode["request"]>().parameters.toEqualTypeOf<
      [McpUiDisplayMode | readonly McpUiDisplayMode[]]
    >();
    expectTypeOf<UseDisplayMode["request"]>().returns.toEqualTypeOf<Promise<McpUiDisplayMode>>();
  });

  it("each optional hook returns Optional of the App method it calls", () => {
    expectTypeOf(useSendMessage).returns.toEqualTypeOf<Optional<App["sendMessage"]>>();
    expectTypeOf(useModelContext).returns.toEqualTypeOf<Optional<App["updateModelContext"]>>();
    expectTypeOf(useSampling).returns.toEqualTypeOf<Optional<App["createSamplingMessage"]>>();
    expectTypeOf(useOpenLink).returns.toEqualTypeOf<Optional<App["openLink"]>>();
    expectTypeOf(useDownloadFile).returns.toEqualTypeOf<Optional<App["downloadFile"]>>();
    expectTypeOf<Optional<() => void>>().toEqualTypeOf<{ supported: boolean; call: () => void }>();
  });

  it("useSafeArea returns the widget's SafeArea", () => {
    expectTypeOf(useSafeArea).returns.toEqualTypeOf<SafeArea>();
  });
});
