import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement, StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTestHost,
  nextMacrotask,
  type TestHost,
  trackUnhandledRejections,
} from "../../test/widget-host";
import type { ToolHandle } from "../core/types";
import {
  useHostCapabilities,
  useHostContext,
  useToolInput,
  useToolResult,
  WidgetProvider,
} from "./index";

type NextLesson = ToolHandle<{ language: string }, { level: number }>;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("lang");
  document.documentElement.removeAttribute("style");
});

function renderUnderHost(host: TestHost, card: () => ReturnType<typeof createElement>) {
  return render(
    createElement(
      WidgetProvider,
      { name: "lesson", transport: host.transport },
      createElement(card),
    ),
  );
}

function ResultCard() {
  const data = useToolResult<NextLesson>();
  return createElement("p", null, data ? `level ${data.level}` : "waiting");
}

function InputCard() {
  const state = useToolInput<NextLesson>();
  return createElement(
    "p",
    null,
    `${state.partial ? "partial" : "complete"}:${JSON.stringify(state.input)}`,
  );
}

function ContextCard() {
  const context = useHostContext();
  return createElement("p", null, `${context?.theme ?? "none"} ${context?.locale ?? "none"}`);
}

function CapabilitiesCard() {
  const capabilities = useHostCapabilities();
  return createElement(
    "p",
    null,
    capabilities ? `openLinks:${capabilities.openLinks !== undefined}` : "none",
  );
}

function PlainCard() {
  return createElement("p", null, "card");
}

describe("the state hooks under WidgetProvider", () => {
  it("useToolResult renders the structuredContent the host sends as the tool result", async () => {
    const host = await createTestHost();
    renderUnderHost(host, ResultCard);
    expect(screen.getByText("waiting")).toBeDefined();
    await host.initialized;

    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Lesson 3" }],
      structuredContent: { level: 3 },
    });

    expect(await screen.findByText("level 3")).toBeDefined();
  });

  it("useToolInput reports partial input, then the complete input", async () => {
    const host = await createTestHost();
    renderUnderHost(host, InputCard);
    expect(screen.getByText("complete:undefined")).toBeDefined();
    await host.initialized;

    await host.bridge.sendToolInputPartial({ arguments: { language: "e" } });
    expect(await screen.findByText('partial:{"language":"e"}')).toBeDefined();

    await host.bridge.sendToolInput({ arguments: { language: "es" } });
    expect(await screen.findByText('complete:{"language":"es"}')).toBeDefined();
  });

  it("useHostContext follows host-context-changed", async () => {
    const host = await createTestHost({ hostContext: { theme: "light", locale: "en-US" } });
    renderUnderHost(host, ContextCard);
    expect(await screen.findByText("light en-US")).toBeDefined();

    host.bridge.setHostContext({ theme: "dark", locale: "en-US" });

    expect(await screen.findByText("dark en-US")).toBeDefined();
  });

  it("useHostCapabilities shows what the host declared once the handshake lands", async () => {
    const host = await createTestHost({ capabilities: { serverTools: {}, openLinks: {} } });
    renderUnderHost(host, CapabilitiesCard);
    expect(screen.getByText("none")).toBeDefined();

    expect(await screen.findByText("openLinks:true")).toBeDefined();
  });

  it("WidgetProvider connects once, so the host sees one ui/initialize", async () => {
    const host = await createTestHost();
    renderUnderHost(host, PlainCard);

    await host.initialized;

    await waitFor(() => {
      expect(host.received).toContain("ui/notifications/initialized");
    });
    expect(host.received.filter((method) => method === "ui/initialize")).toHaveLength(1);
  });

  it("WidgetProvider under StrictMode sends one ui/initialize", async () => {
    const host = await createTestHost();

    render(
      createElement(
        StrictMode,
        null,
        createElement(WidgetProvider, { name: "lesson", transport: host.transport }, "card"),
      ),
    );
    await host.initialized;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(host.received.filter((method) => method === "ui/initialize")).toHaveLength(1);
    expect(
      host.received.filter((method) => method === "ui/notifications/initialized"),
    ).toHaveLength(1);
  });
});

describe("a widget that never connects, under StrictMode", () => {
  it("under StrictMode, no unhandled rejection after 5 s", async () => {
    const unhandled = trackUnhandledRejections();
    const host = await createTestHost();
    try {
      // StrictMode builds the client twice; the discarded one is never connected and never used.
      render(
        createElement(
          StrictMode,
          null,
          createElement(WidgetProvider, { name: "lesson", transport: host.transport }, "card"),
        ),
      );
      await host.initialized;
      // The grace is real time here: fake timers would stall React's scheduler and the handshake.
      await new Promise((resolve) => setTimeout(resolve, 5_300));
      await nextMacrotask();

      expect(host.received.filter((method) => method === "ui/initialize")).toHaveLength(1);
      expect(unhandled.reasons).toEqual([]);
    } finally {
      unhandled.stop();
    }
  }, 15_000);
});
