import { App as ExtAppsApp } from "@modelcontextprotocol/ext-apps";
import { describe, expect, it } from "vitest";
import { createTestHost } from "../../test/widget-host";
import { App, createWidget } from "./index";

describe("createWidget", () => {
  it("wraps an ext-apps App", () => {
    const widget = createWidget({ name: "lesson" });

    expect(widget.app).toBeInstanceOf(App);
  });

  it("starts with empty state", () => {
    const widget = createWidget({ name: "lesson" });

    expect(widget.getState()).toMatchObject({
      toolInput: undefined,
      toolData: undefined,
      hostContext: undefined,
    });
  });

  it("lets listeners unsubscribe", () => {
    const widget = createWidget({ name: "lesson" });
    const unsubscribe = widget.subscribe(() => {});

    expect(typeof unsubscribe).toBe("function");
    unsubscribe();
  });

  it("connects to the host and reports connected", async () => {
    const host = await createTestHost();
    const widget = createWidget({ name: "lesson" });

    await expect(widget.connect(host.transport)).resolves.toBeUndefined();
    await host.initialized;

    expect(widget.getState().connected).toBe(true);
  });
});

describe("ext-apps re-exports", () => {
  it("re-exports App unchanged", () => {
    expect(App).toBe(ExtAppsApp);
  });
});
