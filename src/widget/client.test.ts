import type { CallToolResult, Transport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTestHost,
  nextMacrotask,
  recordActions,
  serveDisplayModes,
  trackUnhandledRejections,
} from "../../test/widget-host";
import type { ToolHandle } from "../core/types";
import { App, createWidget, type McpUiHostContext, ToolCallError } from "./index";

type NextLesson = ToolHandle<{ language: string }, { level: number }, "next_lesson">;

type StyleVariables = NonNullable<NonNullable<McpUiHostContext["styles"]>["variables"]>;
// The type lists every host variable; a host may send any subset.
const variables = (background: string) =>
  ({ "--color-background-primary": background }) as StyleVariables;

const FONTS = "@font-face { font-family: 'Host Sans'; src: url(https://host.example/sans.woff2); }";
const HOST_CONTEXT: McpUiHostContext = {
  theme: "light",
  locale: "en-US",
  platform: "desktop",
  displayMode: "inline",
  availableDisplayModes: ["inline", "fullscreen"],
  styles: {
    variables: variables("#ffffff"),
    css: { fonts: FONTS },
  },
};

function resetDocument(): void {
  const root = document.documentElement;
  root.removeAttribute("data-theme");
  root.removeAttribute("lang");
  root.removeAttribute("style");
  document.getElementById("__mcp-host-fonts")?.remove();
  for (const element of document.querySelectorAll('meta[name="hitch-display-modes"]')) {
    element.remove();
  }
}

beforeEach(resetDocument);
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  // The test host announces a granted display mode after its answer: let a straggling notification
  // land (and write the safe-area variables) before the document is reset, not during the next test.
  await nextMacrotask();
  resetDocument();
});

describe("createWidget connected to a host", () => {
  it("a tool result the host sends right after initialization reaches getState", async () => {
    const host = await createTestHost();
    // The host answers the handshake with tool-input and tool-result at once, as the spec's flow does.
    host.bridge.addEventListener("initialized", () => {
      void host.bridge.sendToolInput({ arguments: { language: "es" } });
      void host.bridge.sendToolResult({
        content: [{ type: "text", text: "Lesson 1" }],
        structuredContent: { level: 1 },
      });
    });
    const widget = createWidget({ name: "lesson" });

    await widget.connect(host.transport);

    await vi.waitFor(() => {
      expect(widget.getState().toolData).toEqual({ level: 1 });
    });
    expect(widget.getState().toolInput).toEqual({ language: "es" });
    expect(widget.getState().toolInputPartial).toBe(false);
  });

  it("a tool result with isError or without structuredContent leaves toolData undefined", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    await host.initialized;

    // Each clearing result follows a valid one, so a state that never took data can't pass.
    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Lesson 1" }],
      structuredContent: { level: 1 },
    });
    await vi.waitFor(() => {
      expect(widget.getState().toolData).toEqual({ level: 1 });
    });

    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Boom" }],
      structuredContent: { level: 9 },
      isError: true,
    });
    await vi.waitFor(() => {
      expect(widget.getState().toolData).toBeUndefined();
    });

    await host.bridge.sendToolResult({
      content: [{ type: "text", text: "Lesson 2" }],
      structuredContent: { level: 2 },
    });
    await vi.waitFor(() => {
      expect(widget.getState().toolData).toEqual({ level: 2 });
    });

    await host.bridge.sendToolResult({ content: [{ type: "text", text: "Text only" }] });
    await vi.waitFor(() => {
      expect(widget.getState().toolData).toBeUndefined();
    });
  });

  it("toolinputpartial sets toolInputPartial, and toolinput replaces it with the complete input", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    await host.initialized;

    await host.bridge.sendToolInputPartial({ arguments: { lang: "e" } });
    await vi.waitFor(() => {
      expect(widget.getState().toolInputPartial).toBe(true);
    });
    expect(widget.getState().toolInput).toEqual({ lang: "e" });

    await host.bridge.sendToolInput({ arguments: { language: "es" } });
    await vi.waitFor(() => {
      expect(widget.getState().toolInputPartial).toBe(false);
    });
    expect(widget.getState().toolInput).toEqual({ language: "es" });
  });

  it("connect declares displayModes as availableDisplayModes in ui/initialize", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson", displayModes: ["inline", "fullscreen"] });

    await widget.connect(host.transport);
    await host.initialized;

    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
  });

  it("ui/initialize declares only the widget's display modes: the WebMCP bridge adds no tools capability for a widget without WebMCP tools", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson", displayModes: ["inline", "fullscreen"] });

    await widget.connect(host.transport);
    await host.initialized;

    expect(host.bridge.getAppCapabilities()).toEqual({
      availableDisplayModes: ["inline", "fullscreen"],
    });
  });

  it("connect declares the served page's display modes as availableDisplayModes when createWidget has none (S4)", async () => {
    serveDisplayModes(["inline", "fullscreen"]);
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });

    await widget.connect(host.transport);
    await host.initialized;

    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
  });

  it("the served page's display modes narrow getAvailableDisplayModes and requestDisplayMode (S4)", async () => {
    serveDisplayModes(["inline"]);
    const host = await createTestHost({
      hostContext: HOST_CONTEXT,
      resourceUi: { availableDisplayModes: ["inline"] },
    });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    await host.initialized;

    // The host offers fullscreen, but the served list holds only inline: available is the intersection.
    await vi.waitFor(() => {
      expect(widget.getAvailableDisplayModes()).toEqual(["inline"]);
    });
    await expect(widget.requestDisplayMode("fullscreen")).resolves.toBe("inline");
    expect(requests.displayModes).toEqual([]);
  });

  it("the served list wins over createWidget's displayModes, with one warning naming both lists; the same modes in another order warn nothing (S4)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serveDisplayModes(["inline", "fullscreen"]);

    const host = await createTestHost();
    const differing = createWidget({ name: "lesson", displayModes: ["inline"] });
    await differing.connect(host.transport);
    await host.initialized;

    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '@hitchapps/sdk: the widget "lesson" was given displayModes ["inline"], but its server declares ["inline","fullscreen"] in app.widget; it uses the server\'s list. Remove displayModes from WidgetProvider or createWidget, or make it match.',
    );

    warn.mockClear();
    const reordered = await createTestHost();
    const same = createWidget({ name: "lesson", displayModes: ["fullscreen", "inline"] });
    await same.connect(reordered.transport);
    await reordered.initialized;

    expect(reordered.bridge.getAppCapabilities()?.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("the served list, not createWidget's displayModes, narrows getAvailableDisplayModes and requestDisplayMode (S4)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serveDisplayModes(["inline"]);
    const host = await createTestHost({
      hostContext: HOST_CONTEXT,
      resourceUi: { availableDisplayModes: ["inline"] },
    });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson", displayModes: ["fullscreen"] });
    await widget.connect(host.transport);
    await host.initialized;

    await vi.waitFor(() => {
      expect(widget.getAvailableDisplayModes()).toEqual(["inline"]);
    });
    await expect(widget.requestDisplayMode("fullscreen")).resolves.toBe("inline");
    expect(requests.displayModes).toEqual([]);
  });

  it("createWidget's displayModes with no served list warn nothing (S4)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson", displayModes: ["inline"] });
    await widget.connect(host.transport);
    await host.initialized;

    expect(host.bridge.getAppCapabilities()?.availableDisplayModes).toEqual(["inline"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("connect sets up size-changed notifications (autoResize on)", async () => {
    const setup = vi.spyOn(App.prototype, "setupSizeChangedNotifications");
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });

    await widget.connect(host.transport);

    expect(setup).toHaveBeenCalledTimes(1);
  });

  it("a second connect reuses the connection, so the host sees one ui/initialize", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });

    const first = widget.connect(host.transport);
    const second = widget.connect(host.transport);
    await Promise.all([first, second]);
    await widget.connect(host.transport);
    await host.initialized;

    expect(host.received.filter((method) => method === "ui/initialize")).toHaveLength(1);
    expect(
      host.received.filter((method) => method === "ui/notifications/initialized"),
    ).toHaveLength(1);
  });

  it("connected turns true once ui/notifications/initialized is sent", async () => {
    const host = await createTestHost({
      capabilities: { serverTools: {}, openLinks: {} },
      hostContext: HOST_CONTEXT,
    });
    const widget = createWidget({ name: "lesson" });
    const listener = vi.fn();
    widget.subscribe(listener);
    expect(widget.getState().connected).toBe(false);
    expect(widget.getState().hostCapabilities).toBeUndefined();

    await widget.connect(host.transport);
    await host.initialized;

    const state = widget.getState();
    expect(state.connected).toBe(true);
    expect(state.connectionError).toBeUndefined();
    expect(state.hostCapabilities).toMatchObject({ serverTools: {}, openLinks: {} });
    expect(state.hostContext).toMatchObject({ theme: "light", locale: "en-US" });
    expect(listener).toHaveBeenCalled();
  });

  it("host-context-changed merges into hostContext and re-applies the theme, style variables and lang", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const widget = createWidget({ name: "lesson" });

    await widget.connect(host.transport);
    await host.initialized;

    const root = document.documentElement;
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(root.style.getPropertyValue("--color-background-primary")).toBe("#ffffff");
    expect(document.getElementById("__mcp-host-fonts")?.textContent).toBe(FONTS);
    expect(root.lang).toBe("en-US");

    host.bridge.setHostContext({
      ...HOST_CONTEXT,
      theme: "dark",
      locale: "fr-FR",
      styles: { variables: variables("#000000") },
    });

    await vi.waitFor(() => {
      expect(root.getAttribute("data-theme")).toBe("dark");
    });
    expect(root.style.getPropertyValue("--color-background-primary")).toBe("#000000");
    expect(root.lang).toBe("fr-FR");
    // The client reads the merged context, so what the partial update left out is still there.
    expect(widget.getState().hostContext).toMatchObject({
      theme: "dark",
      locale: "fr-FR",
      platform: "desktop",
      availableDisplayModes: ["inline", "fullscreen"],
    });
  });

  it("applyHostStyles false applies no theme, style variables, fonts or lang", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const widget = createWidget({ name: "lesson", applyHostStyles: false });

    await widget.connect(host.transport);
    await host.initialized;
    host.bridge.setHostContext({ ...HOST_CONTEXT, theme: "dark", locale: "fr-FR" });
    await vi.waitFor(() => {
      expect(widget.getState().hostContext?.theme).toBe("dark");
    });

    const root = document.documentElement;
    expect(root.hasAttribute("data-theme")).toBe(false);
    expect(root.style.getPropertyValue("--color-background-primary")).toBe("");
    expect(document.getElementById("__mcp-host-fonts")).toBeNull();
    expect(root.hasAttribute("lang")).toBe(false);
    // The host's context still reaches the state.
    expect(widget.getState().hostContext?.locale).toBe("fr-FR");
  });

  it("getState returns a new snapshot only when something changed", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    await host.initialized;
    const listener = vi.fn();
    widget.subscribe(listener);

    const before = widget.getState();
    expect(widget.getState()).toBe(before);

    await host.bridge.sendToolInput({ arguments: { language: "es" } });
    await vi.waitFor(() => {
      expect(widget.getState()).not.toBe(before);
    });
    const after = widget.getState();
    expect(after.toolInput).toEqual({ language: "es" });
    expect(before.toolInput).toBeUndefined();
    expect(widget.getState()).toBe(after);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("has no toolCancelled in its state and ignores tool cancellation (Q8)", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    await host.initialized;
    const before = widget.getState();
    expect(before).not.toHaveProperty("toolCancelled");

    await host.bridge.sendToolCancelled({ reason: "user" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(widget.getState()).toBe(before);
  });
});

describe("a connection that fails", () => {
  it("a failed handshake rejects connect, sets connectionError, logs once with console.error and isn't retried", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const start = vi.fn(async () => {
      throw new Error("no host answered");
    });
    const transport: Transport = {
      start,
      send: async () => {},
      close: async () => {},
    };
    const widget = createWidget({ name: "lesson" });

    await expect(widget.connect(transport)).rejects.toThrow("no host answered");
    await expect(widget.connect(transport)).rejects.toThrow("no host answered");

    expect(start).toHaveBeenCalledTimes(1);
    const state = widget.getState();
    expect(state.connected).toBe(false);
    expect(state.connectionError).toBeInstanceOf(Error);
    expect(state.connectionError?.message).toContain("no host answered");
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(
        "@hitchapps/sdk: the widget couldn't connect to the host: no host answered",
      ),
    );
  });
});

describe("a widget whose connect() is called late or never", () => {
  it("a connect() after the 5 s grace still connects", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const unhandled = trackUnhandledRejections();
    try {
      const host = await createTestHost();
      const widget = createWidget({ name: "lesson" });

      await vi.advanceTimersByTimeAsync(5_001);
      await widget.connect(host.transport);
      await host.initialized;
      await nextMacrotask();

      expect(widget.getState().connected).toBe(true);
      expect(widget.getState().connectionError).toBeUndefined();
      expect(unhandled.reasons).toEqual([]);
    } finally {
      unhandled.stop();
    }
  });

  it("a connect() after the grace connects, and later calls reach the host", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const unhandled = trackUnhandledRejections();
    try {
      const host = await createTestHost({
        callTool: () => ({
          content: [{ type: "text", text: "ok" }],
          structuredContent: { level: 3 },
        }),
      });
      const widget = createWidget({ name: "lesson" });

      await vi.advanceTimersByTimeAsync(5_001);
      await widget.connect(host.transport);
      await host.initialized;
      const data = await widget.callTool<NextLesson>("next_lesson", { language: "es" });
      await nextMacrotask();

      expect(widget.getState().connected).toBe(true);
      expect(widget.getState().connectionError).toBeUndefined();
      expect(data).toEqual({ level: 3 });
      expect(host.calls).toHaveLength(1);
      expect(host.calls[0]).toMatchObject({ name: "next_lesson", arguments: { language: "es" } });
      expect(unhandled.reasons).toEqual([]);
    } finally {
      unhandled.stop();
    }
  });

  it("a callTool during a handshake that outlasts the grace waits for it instead of rejecting", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 4 },
      }),
    });
    let releaseHandshake!: () => void;
    const handshakeMayStart = new Promise<void>((resolve) => {
      releaseHandshake = resolve;
    });
    const widget = createWidget({ name: "lesson" });

    const connected = widget.connect(startAfter(host.transport, handshakeMayStart));
    let outcome: unknown = "pending";
    const call = widget.callTool<NextLesson>("next_lesson", { language: "es" }).then(
      (data) => {
        outcome = data;
      },
      (error: unknown) => {
        outcome = error;
      },
    );
    // The handshake takes longer than the 5 s grace, but connect() was called, so the call waits.
    await vi.advanceTimersByTimeAsync(6_000);
    await nextMacrotask();
    expect(outcome).toBe("pending");
    expect(host.calls).toEqual([]);

    releaseHandshake();
    await connected;
    await call;

    expect(outcome).toEqual({ level: 4 });
    expect(host.calls).toHaveLength(1);
  });

  it("a callTool between the end of the grace and a late connect() rejects at once", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const widget = createWidget({ name: "lesson" });
    await vi.advanceTimersByTimeAsync(5_001);

    let outcome: unknown = "pending";
    void widget.callTool<NextLesson>("next_lesson", { language: "es" }).then(
      (data) => {
        outcome = data;
      },
      (error: unknown) => {
        outcome = error;
      },
    );
    // No timer advances and no connect() happens: the rejection must not wait for either.
    await nextMacrotask();

    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain("isn't connected");
  });
});

describe("Widget.callTool", () => {
  it("callTool sends tools/call with the name and input and resolves with structuredContent", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "Lesson 2" }],
        structuredContent: { level: 2 },
      }),
    });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    const data = await widget.callTool<NextLesson>("next_lesson", { language: "es" });

    expect(data).toEqual({ level: 2 });
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toMatchObject({ name: "next_lesson", arguments: { language: "es" } });
  });

  it("callTool resolves undefined for a result without structuredContent", async () => {
    const host = await createTestHost({
      callTool: () => ({ content: [{ type: "text", text: "Done" }] }),
    });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    await expect(widget.callTool<NextLesson>("next_lesson", { language: "es" })).resolves.toBe(
      undefined,
    );
    expect(host.calls).toHaveLength(1);
  });

  it("callTool before connect reaches the host only after ui/notifications/initialized", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    const widget = createWidget({ name: "lesson" });

    const pending = widget.callTool<NextLesson>("next_lesson", { language: "es" });
    await nextMacrotask();
    expect(host.calls).toEqual([]);
    expect(host.received).toEqual([]);

    await widget.connect(host.transport);
    await expect(pending).resolves.toEqual({ level: 1 });

    expect(host.received.indexOf("ui/notifications/initialized")).toBeGreaterThanOrEqual(0);
    expect(host.received.indexOf("tools/call")).toBeGreaterThan(
      host.received.indexOf("ui/notifications/initialized"),
    );
    expect(host.calls).toHaveLength(1);
  });

  it("an isError result rejects with ToolCallError carrying its text", async () => {
    const host = await createTestHost({
      callTool: () => ({ isError: true, content: [{ type: "text", text: "No lessons left" }] }),
    });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    const error = await widget
      .callTool<NextLesson>("next_lesson", { language: "es" })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ToolCallError);
    expect(error).toBeInstanceOf(Error);
    expect((error as ToolCallError).name).toBe("ToolCallError");
    expect((error as ToolCallError).tool).toBe("next_lesson");
    expect((error as ToolCallError).message).toBe("No lessons left");
  });

  it("an isError result without text content rejects with '<tool> failed'", async () => {
    const host = await createTestHost({ callTool: () => ({ isError: true, content: [] }) });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    const error = await widget
      .callTool<NextLesson>("next_lesson", { language: "es" })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).message).toBe("next_lesson failed");
  });

  it("a JSON-RPC error rejects with ext-apps' error, not a ToolCallError", async () => {
    const host = await createTestHost({
      callTool: () => {
        throw new Error("Unknown tool: next_lesson");
      },
    });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    const error = await widget
      .callTool<NextLesson>("next_lesson", { language: "es" })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ToolCallError);
    expect((error as Error).message).toContain("Unknown tool: next_lesson");
    // ext-apps' own error, not a re-wrapped Error: it keeps its JSON-RPC code and its own class.
    expect(error?.constructor).not.toBe(Error);
    expect((error as { code?: unknown }).code).toBeTypeOf("number");
  });

  it("callTool with no connect() rejects after 5 s, saying how to fix it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const widget = createWidget({ name: "lesson" });
    let outcome: unknown = "pending";
    void widget.callTool<NextLesson>("next_lesson", { language: "es" }).then(
      (data) => {
        outcome = data;
      },
      (error: unknown) => {
        outcome = error;
      },
    );

    await vi.advanceTimersByTimeAsync(4_999);
    await nextMacrotask();
    expect(outcome).toBe("pending");

    await vi.advanceTimersByTimeAsync(2);
    await nextMacrotask();
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain("@hitchapps/sdk: the widget isn't connected");
    expect((outcome as Error).message).toContain("Call widget.connect() once at startup");
    expect((outcome as Error).message).toContain("inside <WidgetProvider>");
  });

  it("callTool after a failed connect rejects with connectionError", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const transport: Transport = {
      start: async () => {
        throw new Error("no host answered");
      },
      send: async () => {},
      close: async () => {},
    };
    const widget = createWidget({ name: "lesson" });
    await expect(widget.connect(transport)).rejects.toThrow("no host answered");

    await expect(widget.callTool<NextLesson>("next_lesson", { language: "es" })).rejects.toBe(
      widget.getState().connectionError,
    );
  });
});

/** The same transport, whose start() waits for `wait`: a handshake that takes as long as the test wants. */
function startAfter(inner: Transport, wait: Promise<void>): Transport {
  return new Proxy(inner, {
    get(target, property) {
      if (property === "start") {
        return async () => {
          await wait;
          return target.start();
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
}

// Polling tests fake only the timers (docs: "Driving a host in tests"), so InMemoryTransport's microtasks
// still deliver. vi.waitFor and Testing Library's waitFor poll with the faked timers, so they would
// stall: this file settles with real macrotasks (setImmediate) instead.
async function settle(rounds = 5): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    await nextMacrotask();
  }
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** A host whose tool answers by hand, in the order the calls arrived. */
function manualHost() {
  const pending: Array<(result: CallToolResult) => void> = [];
  const callTool = () =>
    new Promise<CallToolResult>((resolve) => {
      pending.push(resolve);
    });
  return {
    callTool,
    pending,
    answer(index: number, level: number) {
      pending[index]?.({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level },
      });
    },
  };
}

describe("Widget.poll", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    setVisibility("visible");
  });

  it("poll calls once the handshake is done and every interval, skips while the document is hidden or a call is pending, and stops when cancelled", async () => {
    const manual = manualHost();
    const host = await createTestHost({ callTool: manual.callTool });
    const widget = createWidget({ name: "lesson" });
    const onData = vi.fn();
    const onError = vi.fn();
    await widget.connect(host.transport);
    await host.initialized;

    const stop = widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError },
    );
    await settle();

    // Once, as soon as the handshake is done, before the first interval (D-A7).
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toMatchObject({ name: "next_lesson", arguments: { language: "es" } });

    // A tick while the previous call is pending sends nothing: calls never overlap.
    await tick(3000);
    expect(host.calls).toHaveLength(1);

    manual.answer(0, 1);
    await settle();
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onData).toHaveBeenLastCalledWith({ level: 1 });

    await tick(1000);
    expect(host.calls).toHaveLength(2);
    manual.answer(1, 2);
    await settle();
    expect(onData).toHaveBeenLastCalledWith({ level: 2 });

    // Hidden: ticks are skipped; visible again: the next tick polls.
    setVisibility("hidden");
    await tick(3000);
    expect(host.calls).toHaveLength(2);
    setVisibility("visible");
    await tick(1000);
    expect(host.calls).toHaveLength(3);

    // Cancelled while a call is pending: no more calls, and the late result is dropped.
    stop();
    manual.answer(2, 3);
    await settle();
    expect(onData).toHaveBeenCalledTimes(2);
    await tick(5000);
    expect(host.calls).toHaveLength(3);
    expect(onError).not.toHaveBeenCalled();
  });

  it("poll before connect() sends nothing until ui/notifications/initialized", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    const widget = createWidget({ name: "lesson" });
    const onData = vi.fn();
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError: vi.fn() },
    );
    await tick(3000);
    expect(host.calls).toEqual([]);

    await widget.connect(host.transport);
    await settle();

    expect(host.calls).toHaveLength(1);
    expect(host.received.indexOf("tools/call")).toBeGreaterThan(
      host.received.indexOf("ui/notifications/initialized"),
    );
    expect(onData).toHaveBeenCalledWith({ level: 1 });
  });

  it("an isError result goes to onError as a ToolCallError and polling goes on", async () => {
    let failing = true;
    const host = await createTestHost({
      callTool: () =>
        failing
          ? { isError: true, content: [{ type: "text", text: "No lessons left" }] }
          : { content: [{ type: "text", text: "ok" }], structuredContent: { level: 4 } },
    });
    const widget = createWidget({ name: "lesson" });
    const onData = vi.fn();
    const onError = vi.fn();
    await widget.connect(host.transport);
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError },
    );
    await settle();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(ToolCallError);
    expect(onError.mock.calls[0]?.[0].message).toBe("No lessons left");
    expect(onData).not.toHaveBeenCalled();

    failing = false;
    await tick(1000);
    expect(host.calls).toHaveLength(2);
    expect(onData).toHaveBeenCalledWith({ level: 4 });
  });

  it("a JSON-RPC error goes to onError and polling goes on", async () => {
    const host = await createTestHost({
      callTool: () => {
        throw new Error("Unknown tool: next_lesson");
      },
    });
    const widget = createWidget({ name: "lesson" });
    const onData = vi.fn();
    const onError = vi.fn();
    await widget.connect(host.transport);
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError },
    );
    await settle();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect(onError.mock.calls[0]?.[0].message).toContain("Unknown tool: next_lesson");
    expect(onData).not.toHaveBeenCalled();

    await tick(1000);
    expect(host.calls).toHaveLength(2);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("poll after a failed connect reports connectionError through onError", async () => {
    const failing: Transport = {
      start: async () => {
        throw new Error("no host answered");
      },
      send: async () => {},
      close: async () => {},
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const widget = createWidget({ name: "lesson" });
    const onError = vi.fn();
    await widget.connect(failing).catch(() => {});

    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError },
    );
    await settle();

    expect(onError).toHaveBeenCalled();
    expect(onError.mock.calls[0]?.[0]).toBe(widget.getState().connectionError);
  });

  it("ui/resource-teardown gets {} and stops every poll", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    const widget = createWidget({ name: "lesson" });
    const first = vi.fn();
    const second = vi.fn();
    await widget.connect(host.transport);
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: first, onError: vi.fn() },
    );
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "fr" },
      { intervalMs: 2000, onData: second, onError: vi.fn() },
    );
    await settle();
    expect(host.calls).toHaveLength(2);

    const answer = await host.bridge.teardownResource({});
    expect(answer).toEqual({});

    const before = host.calls.length;
    const seen = [first.mock.calls.length, second.mock.calls.length];
    await tick(10_000);
    expect(host.calls).toHaveLength(before);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual(seen);
  });

  it("a callTool still works after the poll was cancelled (one poll's stop touches no other call)", async () => {
    const host = await createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    const stop = widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError: vi.fn() },
    );
    await settle();
    stop();

    await expect(widget.callTool<NextLesson>("next_lesson", { language: "es" })).resolves.toEqual({
      level: 1,
    });
  });
});

// L58: the correction batch. Same timer setup and helpers as "Widget.poll" above.
describe("Widget.poll, L58 rules", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    setVisibility("visible");
  });

  const okHost = () =>
    createTestHost({
      callTool: () => ({
        content: [{ type: "text", text: "ok" }],
        structuredContent: { level: 1 },
      }),
    });

  it("poll throws a RangeError, and sends nothing, for an intervalMs that is not finite, below 1000 or above 2147483647", async () => {
    const host = await okHost();
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    for (const intervalMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 999, 2147483648]) {
      let thrown: unknown;
      try {
        widget.poll<NextLesson>(
          "next_lesson",
          { language: "es" },
          { intervalMs, onData: vi.fn(), onError: vi.fn() },
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `intervalMs ${intervalMs}`).toBeInstanceOf(RangeError);
      const message = (thrown as RangeError).message;
      expect(message).toContain("@hitchapps/sdk");
      expect(message).toContain(String(intervalMs));
      // It says how to stop polling: the stop function poll returns.
      expect(message).toMatch(/stop/i);
    }
    await settle();
    await tick(5000);
    expect(host.calls).toEqual([]);

    // The floor itself is accepted.
    const stop = widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError: vi.fn() },
    );
    await settle();
    expect(host.calls).toHaveLength(1);
    stop();
  });

  it("a poll stopped before the handshake ends sends no tools/call", async () => {
    const host = await okHost();
    const widget = createWidget({ name: "lesson" });
    const onData = vi.fn();
    const stop = widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError: vi.fn() },
    );
    stop();

    await widget.connect(host.transport);
    await settle();
    await tick(5000);

    expect(host.calls).toEqual([]);
    expect(onData).not.toHaveBeenCalled();
  });

  it("after ui/resource-teardown, a new poll sends nothing and returns a callable stop function", async () => {
    const host = await okHost();
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);
    await host.bridge.teardownResource({});
    await settle();

    const onData = vi.fn();
    const stop = widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError: vi.fn() },
    );
    await settle();
    await tick(5000);

    expect(host.calls).toEqual([]);
    expect(onData).not.toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
  });

  it("after a failed connect, a poll started before the failure reports connectionError once and no more over later ticks", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: Transport = {
      start: async () => {
        throw new Error("no host answered");
      },
      send: async () => {},
      close: async () => {},
    };
    const widget = createWidget({ name: "lesson" });
    const onError = vi.fn();
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError },
    );
    await widget.connect(failing).catch(() => {});
    await settle();
    await tick(10_000);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(widget.getState().connectionError);
  });

  it("after a failed connect, a poll started later reports connectionError once and no more over later ticks", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: Transport = {
      start: async () => {
        throw new Error("no host answered");
      },
      send: async () => {},
      close: async () => {},
    };
    const widget = createWidget({ name: "lesson" });
    await widget.connect(failing).catch(() => {});
    const onError = vi.fn();
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError },
    );
    await settle();
    await tick(10_000);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(widget.getState().connectionError);
  });

  it("a throw from onData is not passed to onError and doesn't stop polling", async () => {
    const host = await okHost();
    const widget = createWidget({ name: "lesson" });
    const onError = vi.fn();
    const onData = vi.fn(() => {
      throw new Error("render exploded");
    });
    const tracker = trackUnhandledRejections();
    await widget.connect(host.transport);
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError },
    );
    await settle();
    await tick(1000);
    tracker.stop();

    expect(onData).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
    expect(host.calls).toHaveLength(2);
  });

  it("a throw from onError causes no unhandled rejection (tracked with process 'unhandledRejection')", async () => {
    const host = await createTestHost(); // the default tool answers isError
    const widget = createWidget({ name: "lesson" });
    const onError = vi.fn(() => {
      throw new Error("handler exploded");
    });
    const tracker = trackUnhandledRejections();
    await widget.connect(host.transport);
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError },
    );
    await settle();
    await tick(1000);
    await nextMacrotask();
    tracker.stop();

    expect(onError).toHaveBeenCalledTimes(2);
    expect(tracker.reasons).toEqual([]);
  });

  it("a late isError after stop() doesn't reach onError", async () => {
    const manual = manualHost();
    const host = await createTestHost({ callTool: manual.callTool });
    const widget = createWidget({ name: "lesson" });
    const onError = vi.fn();
    await widget.connect(host.transport);
    const stop = widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError },
    );
    await settle();
    stop();
    manual.pending[0]?.({ isError: true, content: [{ type: "text", text: "late" }] });
    await settle();

    expect(onError).not.toHaveBeenCalled();
  });

  it("the interval counts from the first call's answer, even when the handshake outlasts it", async () => {
    const manual = manualHost();
    const host = await createTestHost({ callTool: manual.callTool });
    const widget = createWidget({ name: "lesson" });
    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData: vi.fn(), onError: vi.fn() },
    );
    // The handshake starts 3.5 s after poll(): three intervals pass first (under the 5 s grace).
    await tick(3500);
    await widget.connect(host.transport);
    await settle();
    expect(host.calls).toHaveLength(1);
    manual.answer(0, 1);
    await settle();

    await tick(600);
    expect(host.calls).toHaveLength(1); // 600 ms after the answer: not yet
    await tick(400);
    expect(host.calls).toHaveLength(2); // a full intervalMs after the answer
  });

  it("the first call goes out while document.visibilityState is hidden", async () => {
    const host = await okHost();
    const widget = createWidget({ name: "lesson" });
    const onData = vi.fn();
    await widget.connect(host.transport);
    setVisibility("hidden");

    widget.poll<NextLesson>(
      "next_lesson",
      { language: "es" },
      { intervalMs: 1000, onData, onError: vi.fn() },
    );
    await settle();

    expect(host.calls).toHaveLength(1);
    expect(onData).toHaveBeenCalledWith({ level: 1 });
    await tick(3000);
    expect(host.calls).toHaveLength(1); // ticks still skip while hidden
  });
});

const MOBILE_CONTEXT: McpUiHostContext = {
  ...HOST_CONTEXT,
  platform: "mobile",
  displayMode: "fullscreen",
  safeAreaInsets: { top: 10, right: 2, bottom: 34, left: 3 },
};

const ACTION_PARAMS = {
  message: { role: "user", content: [{ type: "text", text: "Next lesson, please" }] },
  modelContext: { content: [{ type: "text", text: "Lesson 3 is open" }] },
  sampling: {
    messages: [{ role: "user", content: { type: "text", text: "Translate hola" } }],
    maxTokens: 50,
  },
  link: { url: "https://example.com/lesson" },
  download: {
    contents: [
      {
        type: "resource",
        resource: { uri: "file:///lesson.txt", mimeType: "text/plain", text: "Hola" },
      },
    ],
  },
} as const;

/** One call of each action with ACTION_PARAMS, started together. */
function callEveryAction(widget: ReturnType<typeof createWidget>) {
  return Promise.all([
    widget.actions.sendMessage({
      ...ACTION_PARAMS.message,
      content: [...ACTION_PARAMS.message.content],
    }),
    widget.actions.updateModelContext({ content: [...ACTION_PARAMS.modelContext.content] }),
    widget.actions.createSamplingMessage({
      messages: [...ACTION_PARAMS.sampling.messages],
      maxTokens: ACTION_PARAMS.sampling.maxTokens,
    }),
    widget.actions.openLink(ACTION_PARAMS.link),
    widget.actions.downloadFile({ contents: [...ACTION_PARAMS.download.contents] }),
  ]);
}

const ACTION_METHODS = [
  "ui/message",
  "ui/update-model-context",
  "sampling/createMessage",
  "ui/open-link",
  "ui/download-file",
];

describe("Widget.requestDisplayMode (T7e3)", () => {
  it("requestDisplayMode sends only a mode the host offers and resolves with the mode the host returned", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    // "pip" isn't in the host's availableDisplayModes: nothing is sent, the current mode comes back.
    await expect(widget.requestDisplayMode("pip")).resolves.toBe("inline");
    expect(requests.displayModes).toEqual([]);

    // An offered mode is sent, and the answer is the mode the host returned.
    await expect(widget.requestDisplayMode("fullscreen")).resolves.toBe("fullscreen");
    expect(requests.displayModes).toEqual(["fullscreen"]);
  });

  it("requestDisplayMode resolves the mode the host returned when it refuses or grants another one", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const asked: string[] = [];
    // Claude's refusal: the existing mode comes back (here, no recent click).
    host.bridge.onrequestdisplaymode = async ({ mode }) => {
      asked.push(mode);
      return { mode: "inline" };
    };
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    await expect(widget.requestDisplayMode("fullscreen")).resolves.toBe("inline");
    expect(asked).toEqual(["fullscreen"]);

    // A host granting a different mode than the requested one: the caller gets the granted one.
    host.bridge.onrequestdisplaymode = async () => ({ mode: "pip" });
    await expect(widget.requestDisplayMode("fullscreen")).resolves.toBe("pip");
  });

  it("requestDisplayMode called before connect waits for the host context, then requests fullscreen", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson" });

    // Before the handshake the widget has no availableDisplayModes: nothing may be sent or decided yet.
    const pending = widget.requestDisplayMode("fullscreen");
    await nextMacrotask();
    expect(host.received).toEqual([]);

    await widget.connect(host.transport);

    await expect(pending).resolves.toBe("fullscreen");
    expect(requests.displayModes).toEqual(["fullscreen"]);
    expect(host.received.indexOf("ui/request-display-mode")).toBeGreaterThan(
      host.received.indexOf("ui/notifications/initialized"),
    );
    expect(host.received.indexOf("ui/notifications/initialized")).toBeGreaterThan(-1);
  });

  it("a list of modes requests the first one the host offers", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    // "pip" isn't offered; "fullscreen" is the first that is, and "inline" is never asked for.
    await expect(widget.requestDisplayMode(["pip", "fullscreen", "inline"])).resolves.toBe(
      "fullscreen",
    );
    expect(requests.displayModes).toEqual(["fullscreen"]);

    // The host announces the move after its answer: wait for it, then no mode of the list is offered, so
    // the current mode comes back and nothing is sent.
    await vi.waitFor(() => {
      expect(widget.getState().hostContext?.displayMode).toBe("fullscreen");
    });
    await expect(widget.requestDisplayMode(["pip"])).resolves.toBe("fullscreen");
    expect(requests.displayModes).toEqual(["fullscreen"]);
  });

  it("requestDisplayMode only offers the modes the widget declared in displayModes", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson", displayModes: ["inline"] });
    await widget.connect(host.transport);

    // The host offers fullscreen, but the widget declared only inline: available is the intersection.
    await expect(widget.requestDisplayMode("fullscreen")).resolves.toBe("inline");
    expect(requests.displayModes).toEqual([]);
  });

  it("requestDisplayMode called after connect rejects with the connection error when connect failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const widget = createWidget({ name: "lesson" });
    const failing: Transport = {
      start: async () => {},
      send: async () => {
        throw new Error("transport down");
      },
      close: async () => {},
    };
    await expect(widget.connect(failing)).rejects.toThrow();

    await expect(widget.requestDisplayMode("fullscreen")).rejects.toBe(
      widget.getState().connectionError,
    );
    await expect(
      widget.actions.sendMessage({
        ...ACTION_PARAMS.message,
        content: [...ACTION_PARAMS.message.content],
      }),
    ).rejects.toBe(widget.getState().connectionError);
  });
});

describe("Widget.actions (T7e3)", () => {
  it("an action called before connect reaches the host only after ui/notifications/initialized", async () => {
    const host = await createTestHost();
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson" });

    const results = callEveryAction(widget);
    await nextMacrotask();
    // Nothing reaches the host before the handshake: not even ui/initialize has been sent.
    expect(host.received).toEqual([]);

    await widget.connect(host.transport);
    const [message, modelContext, sampling, link, download] = await results;

    const initialized = host.received.indexOf("ui/notifications/initialized");
    expect(initialized).toBeGreaterThan(-1);
    for (const method of ACTION_METHODS) {
      expect(host.received.indexOf(method), method).toBeGreaterThan(initialized);
    }
    // Each action returns the host's answer, and the host got the arguments it was given.
    expect(message).toEqual({});
    expect(modelContext).toEqual({});
    expect(sampling).toMatchObject({
      model: "test-model",
      content: { type: "text", text: "Hola" },
    });
    expect(link).toEqual({});
    expect(download).toEqual({});
    expect(requests.messages).toEqual([ACTION_PARAMS.message]);
    expect(requests.modelContexts).toEqual([ACTION_PARAMS.modelContext]);
    expect(requests.samplings).toEqual([ACTION_PARAMS.sampling]);
    expect(requests.links).toEqual([ACTION_PARAMS.link]);
    expect(requests.downloads).toEqual([ACTION_PARAMS.download]);
  });

  it("an action called after connect reaches the host without waiting for a timer", async () => {
    // Timers are faked and never advanced: a request that waited for one (a setTimeout between the
    // click and the host) would lose the click's user gesture, and here it would never arrive.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const requests = recordActions(host);
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    void callEveryAction(widget);
    void widget.requestDisplayMode("fullscreen");
    await nextMacrotask();

    expect(requests.messages).toHaveLength(1);
    expect(requests.modelContexts).toHaveLength(1);
    expect(requests.samplings).toHaveLength(1);
    expect(requests.links).toHaveLength(1);
    expect(requests.downloads).toHaveLength(1);
    expect(requests.displayModes).toEqual(["fullscreen"]);
  });
});

describe("Widget.supports (T7e3)", () => {
  it("supports follows the capabilities the host declared", async () => {
    const host = await createTestHost({
      capabilities: { serverTools: {}, openLinks: {}, message: { text: {} } },
    });
    const widget = createWidget({ name: "lesson" });

    // Before the handshake the host has declared nothing.
    expect(widget.supports("openLinks")).toBe(false);

    await widget.connect(host.transport);

    // "The host declared it": a declared capability counts even when its value is empty.
    expect(widget.supports("openLinks")).toBe(true);
    expect(widget.supports("serverTools")).toBe(true);
    expect(widget.supports("message")).toBe(true);
    expect(widget.supports("downloadFile")).toBe(false);
    expect(widget.supports("sampling")).toBe(false);
    expect(widget.supports("updateModelContext")).toBe(false);
  });
});

describe("Widget.supports and the message capability (S6)", () => {
  it('widget.supports("message") still reports the capability itself, with or without text', async () => {
    for (const message of [{}, { image: {} }, { text: {} }]) {
      const host = await createTestHost({ capabilities: { serverTools: {}, message } });
      const widget = createWidget({ name: "lesson" });

      await widget.connect(host.transport);

      expect(widget.supports("message"), JSON.stringify(message)).toBe(true);
      expect(widget.getState().hostCapabilities?.message, JSON.stringify(message)).toEqual(message);
    }
  });
});

describe("the safe area (T7e3)", () => {
  const variable = (name: string) => document.documentElement.style.getPropertyValue(name);

  it("the safe-area CSS variables follow the host context, also with applyHostStyles false", async () => {
    const host = await createTestHost({ hostContext: MOBILE_CONTEXT });
    const widget = createWidget({ name: "lesson", applyHostStyles: false });
    // No host context before the handshake: zeros.
    expect(widget.getSafeArea()).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });

    await widget.connect(host.transport);

    // Fullscreen on mobile: the top is lifted to the 56 px gap.
    expect(variable("--hitch-safe-top")).toBe("56px");
    expect(variable("--hitch-safe-right")).toBe("2px");
    expect(variable("--hitch-safe-bottom")).toBe("34px");
    expect(variable("--hitch-safe-left")).toBe("3px");
    expect(widget.getSafeArea()).toEqual({ top: 56, right: 2, bottom: 34, left: 3 });
    // applyHostStyles false still applies none of the host's look (existing behavior, unchanged).
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(variable("--color-background-primary")).toBe("");
    expect(document.documentElement.hasAttribute("lang")).toBe(false);

    // The host moves the view inline with new insets: the variables and getSafeArea follow.
    host.setHostContext({
      ...MOBILE_CONTEXT,
      displayMode: "inline",
      safeAreaInsets: { top: 12, right: 0, bottom: 20, left: 0 },
    });
    await vi.waitFor(() => {
      expect(variable("--hitch-safe-top")).toBe("12px");
    });
    expect(variable("--hitch-safe-right")).toBe("0px");
    expect(variable("--hitch-safe-bottom")).toBe("20px");
    expect(variable("--hitch-safe-left")).toBe("0px");
    expect(widget.getSafeArea()).toEqual({ top: 12, right: 0, bottom: 20, left: 0 });
  });

  it("the safe-area CSS variables are set with applyHostStyles true too", async () => {
    const host = await createTestHost({ hostContext: MOBILE_CONTEXT });
    const widget = createWidget({ name: "lesson" });

    await widget.connect(host.transport);

    expect(variable("--hitch-safe-top")).toBe("56px");
    expect(variable("--hitch-safe-bottom")).toBe("34px");
  });

  it("with no platform in the host context, getSafeArea reads window.matchMedia('(pointer: coarse)')", async () => {
    const queries: string[] = [];
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
      queries.push(query);
      return { matches: query === "(pointer: coarse)" } as MediaQueryList;
    });
    const { platform: _platform, ...withoutPlatform } = MOBILE_CONTEXT;
    const host = await createTestHost({ hostContext: withoutPlatform });
    const widget = createWidget({ name: "lesson" });

    await widget.connect(host.transport);

    expect(queries).toContain("(pointer: coarse)");
    expect(widget.getSafeArea().top).toBe(56);
    expect(variable("--hitch-safe-top")).toBe("56px");
  });
});

describe("Widget.getAvailableDisplayModes (L66)", () => {
  it("is empty before the handshake, then the host's list", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const widget = createWidget({ name: "lesson" });

    expect(widget.getAvailableDisplayModes()).toEqual([]);

    await widget.connect(host.transport);

    expect(widget.getAvailableDisplayModes()).toEqual(["inline", "fullscreen"]);
  });

  it("is narrowed to the declared displayModes", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const widget = createWidget({ name: "lesson", displayModes: ["inline", "pip"] });
    await widget.connect(host.transport);

    // fullscreen is offered but not declared; pip is declared but not offered.
    expect(widget.getAvailableDisplayModes()).toEqual(["inline"]);
  });

  it("follows a host-context-changed", async () => {
    const host = await createTestHost({ hostContext: HOST_CONTEXT });
    const widget = createWidget({ name: "lesson" });
    await widget.connect(host.transport);

    host.setHostContext({ ...HOST_CONTEXT, availableDisplayModes: ["inline", "pip"] });

    await vi.waitFor(() => {
      expect(widget.getAvailableDisplayModes()).toEqual(["inline", "pip"]);
    });
  });
});
