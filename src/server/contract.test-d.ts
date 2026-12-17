import assets from "virtual:hitch/assets";
import type { AssetMap as PublicAssetMap } from "@hitchapps/sdk/contract";
import { describe, expectTypeOf, it } from "vitest";
import fixture from "../../test/fixtures/assets";
import type { AssetMap } from "./contract";

describe("AssetMap", () => {
  it("is exported from the @hitchapps/sdk/contract entry point", () => {
    expectTypeOf<PublicAssetMap>().toEqualTypeOf<AssetMap>();
  });

  it("is satisfied by the fixture map (inline entries only)", () => {
    expectTypeOf(fixture).toMatchTypeOf<AssetMap>();
  });

  it("rejects an entry without html", () => {
    // @ts-expect-error an entry must be { html }
    const bad: AssetMap = { buildId: "b", widgets: { lesson: {} } };
    void bad;
  });

  it("rejects a { js, css } entry (ADR 0014)", () => {
    const shell: AssetMap = {
      buildId: "b",
      // @ts-expect-error a { js, css } entry is not an asset map entry
      widgets: { lesson: { js: ["a.js"], css: [] } },
    };
    void shell;
  });

  it("rejects an entry that puts js or css next to html (ADR 0014)", () => {
    const withJs: AssetMap = {
      buildId: "b",
      // @ts-expect-error js next to html is not an asset map entry
      widgets: { lesson: { js: ["a.js"], html: "<!doctype html>" } },
    };
    const withCss: AssetMap = {
      buildId: "b",
      // @ts-expect-error css next to html is not an asset map entry
      widgets: { lesson: { css: [], html: "<!doctype html>" } },
    };
    void withJs;
    void withCss;
  });

  it("types the default export of virtual:hitch/assets as exactly AssetMap", () => {
    expectTypeOf(assets).toEqualTypeOf<AssetMap>();
  });
});
