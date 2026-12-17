import { describe, expect, it } from "vitest";

describe("sdk-cli project environment", () => {
  it("runs in Node, where node:fs is available", async () => {
    const fs = await import("node:fs");
    expect(process.versions.node).toBeDefined();
    expect(typeof fs.readFileSync).toBe("function");
  });
});
