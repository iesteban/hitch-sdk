import assets from "virtual:hitch/assets";
import {
  type HitchLogLine,
  type LogLevel,
  type LogLine,
  type AssetMap as PublicAssetMap,
  parseHitchLine,
  type ToolCallLine,
  type ToolCallStatus,
} from "@hitchapps/sdk/contract";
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

describe("the SDK's log lines", () => {
  const toolCall = {
    hitch: 1,
    type: "tool_call",
    requestId: "r_42",
    tool: "next_lesson",
    durationMs: 42,
    status: "ok",
  } as const;

  it("names the levels and the statuses", () => {
    expectTypeOf<LogLevel>().toEqualTypeOf<"debug" | "info" | "warn" | "error">();
    expectTypeOf<ToolCallStatus>().toEqualTypeOf<"ok" | "tool_error" | "quota" | "error">();
  });

  it("a tool_call line has no args or result", () => {
    // @ts-expect-error a tool_call line never holds the arguments
    const withArgs: ToolCallLine = { ...toolCall, args: {} };
    // @ts-expect-error a tool_call line never holds the result
    const withResult: ToolCallLine = { ...toolCall, result: "x" };
    void withArgs;
    void withResult;
  });

  it("userId is optional", () => {
    const anonymous: ToolCallLine = toolCall;
    void anonymous;
    expectTypeOf<ToolCallLine["userId"]>().toEqualTypeOf<string | undefined>();
  });

  it("HitchLogLine narrows on type to ToolCallLine and LogLine", () => {
    const narrow = (line: HitchLogLine) => {
      if (line.type === "tool_call") expectTypeOf(line).toEqualTypeOf<ToolCallLine>();
      else expectTypeOf(line).toEqualTypeOf<LogLine>();
    };
    void narrow;
    expectTypeOf<LogLine["type"]>().toEqualTypeOf<"log">();
    expectTypeOf<LogLine["level"]>().toEqualTypeOf<LogLevel>();
  });

  it("parseHitchLine returns a line or null", () => {
    expectTypeOf(parseHitchLine).returns.toEqualTypeOf<HitchLogLine | null>();
  });
});
