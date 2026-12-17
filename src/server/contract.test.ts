import assets from "virtual:hitch/assets";
import { describe, expect, it } from "vitest";

describe("@hitchapps/sdk/contract", () => {
  it("names the virtual asset-map module", async () => {
    const contract = await import("./contract");

    expect(contract.ASSET_MAP_MODULE).toBe("virtual:hitch/assets");
  });

  it("resolves virtual:hitch/assets to the fixture map through the Vitest alias", () => {
    expect(assets.buildId).toBe("b_test");
    expect(Object.keys(assets.widgets).sort()).toEqual(["card", "form", "game", "lesson", "quiz"]);
  });
});
