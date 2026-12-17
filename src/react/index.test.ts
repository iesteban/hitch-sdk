import * as extAppsReact from "@modelcontextprotocol/ext-apps/react";
import { render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { createTestHost } from "../../test/widget-host";
import * as sdkReact from "./index";
import { useCallTool, useToolInput, useToolResult, useWidget, WidgetProvider } from "./index";

describe("WidgetProvider", () => {
  it("renders its children", async () => {
    const host = await createTestHost();
    render(
      createElement(WidgetProvider, { name: "lesson", transport: host.transport }, "Lesson card"),
    );

    expect(screen.getByText("Lesson card")).toBeDefined();
  });

  it("gives hooks the same widget client on every render", async () => {
    const host = await createTestHost();
    const { result, rerender } = renderHook(() => useWidget(), {
      wrapper: ({ children }) =>
        createElement(WidgetProvider, { name: "lesson", transport: host.transport }, children),
    });
    const first = result.current;
    rerender();

    expect(result.current).toBe(first);
  });
});

describe("useWidget", () => {
  it("fails with a clear message outside WidgetProvider", () => {
    const message = (): string => {
      try {
        renderHook(() => useWidget());
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };

    // Names the package, the widget hooks and the fix, and keeps the substring older callers match.
    expect(message()).toContain("@hitchapps/sdk");
    expect(message()).toContain("inside <WidgetProvider>");
    expect(message()).toMatch(/hooks/i);
    expect(message()).toMatch(/wrap|mount|render/i);
  });

  it("every hook that reads the widget fails with that same message outside WidgetProvider", () => {
    const messageOf = (hook: () => unknown): string => {
      try {
        renderHook(hook);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    const expected = messageOf(() => useWidget());
    expect(expected).toContain("inside <WidgetProvider>");

    expect(messageOf(() => useCallTool("next_lesson"))).toBe(expected);
    expect(messageOf(() => useToolInput())).toBe(expected);
    expect(messageOf(() => useToolResult())).toBe(expected);
  });
});

describe("ext-apps re-exports", () => {
  it("re-exports ext-apps' style and resize hooks as the same functions", () => {
    expect(sdkReact.useHostStyles).toBe(extAppsReact.useHostStyles);
    expect(sdkReact.useHostStyleVariables).toBe(extAppsReact.useHostStyleVariables);
    expect(sdkReact.useHostFonts).toBe(extAppsReact.useHostFonts);
    expect(sdkReact.useDocumentTheme).toBe(extAppsReact.useDocumentTheme);
    expect(sdkReact.useAutoResize).toBe(extAppsReact.useAutoResize);
  });

  it("does not export useApp, which would open a second host connection", () => {
    expect(Object.keys(sdkReact)).not.toContain("useApp");
  });
});
