import assets from "virtual:hitch/assets";
import { describe, expect, it } from "vitest";
import type { HitchLogLine, ToolCallLine } from "./contract";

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

// logs-and-observability T4 (S2): the SDK's log line shapes are written once, here, and the tail
// reads them with `parseHitchLine`.
describe("the SDK's log lines", () => {
  const logLine: HitchLogLine = {
    hitch: 1,
    type: "log",
    requestId: "r_42",
    level: "info",
    message: "lesson served",
    fields: { level: 3 },
  };
  const toolCall: ToolCallLine = {
    hitch: 1,
    type: "tool_call",
    requestId: "r_42",
    tool: "next_lesson",
    durationMs: 42,
    status: "ok",
    userId: "probe.u1",
  };

  it("parseHitchLine accepts log and tool_call lines and refuses anything else", async () => {
    const { parseHitchLine, LOG_LEVELS, TOOL_CALL_STATUSES } = await import("./contract");

    expect([...LOG_LEVELS]).toEqual(["debug", "info", "warn", "error"]);
    expect([...TOOL_CALL_STATUSES]).toEqual(["ok", "tool_error", "quota", "error"]);

    const accepted: object[] = [
      logLine,
      { hitch: 1, type: "log", requestId: "r_42", level: "debug", message: "no fields" },
      toolCall,
      // An "auth": "none" app's line.
      { hitch: 1, type: "tool_call", requestId: "r_1", tool: "ping", durationMs: 0, status: "ok" },
      ...LOG_LEVELS.map((level) => ({ ...logLine, level })),
      ...TOOL_CALL_STATUSES.map((status) => ({ ...toolCall, status })),
    ];
    for (const line of accepted) {
      expect(parseHitchLine(JSON.stringify(line)), JSON.stringify(line)).toEqual(line);
    }
    // What `ctx.log` writes when its fields can't be serialized is still a log line.
    expect(
      parseHitchLine(JSON.stringify({ ...logLine, fields: "[unserializable]" })),
    ).toMatchObject({ type: "log", message: "lesson served" });

    const without = (line: object, key: string) =>
      Object.fromEntries(Object.entries(line).filter(([name]) => name !== key));
    const refused = [
      "",
      "lesson served",
      "{",
      `prefix ${JSON.stringify(logLine)}`,
      "null",
      "42",
      '"text"',
      "[]",
      "{}",
      JSON.stringify([logLine]),
      ...[
        without(logLine, "hitch"),
        { ...logLine, hitch: 2 },
        { ...logLine, hitch: "1" },
        without(logLine, "type"),
        { ...logLine, type: "outcome" },
        without(logLine, "requestId"),
        { ...logLine, requestId: 42 },
        without(logLine, "level"),
        { ...logLine, level: "trace" },
        without(logLine, "message"),
        { ...logLine, message: 42 },
        without(toolCall, "requestId"),
        without(toolCall, "tool"),
        { ...toolCall, tool: 42 },
        without(toolCall, "durationMs"),
        { ...toolCall, durationMs: "42" },
        without(toolCall, "status"),
        { ...toolCall, status: "cancelled" },
        { ...toolCall, userId: 42 },
      ].map((line) => JSON.stringify(line)),
    ];
    for (const text of refused) {
      expect(parseHitchLine(text), text).toBeNull();
    }
  });

  it("parseHitchLine returns a fresh line with only the declared keys", async () => {
    const { parseHitchLine } = await import("./contract");
    const extra = { appId: "a_other", accountId: "acc_other", args: { q: "x" }, result: "y" };
    const { userId: _userId, ...anonymous } = toolCall;
    const { fields: _fields, ...bare } = logLine;

    const cases: [input: object, expected: object][] = [
      [{ ...logLine, ...extra, userId: "probe.u1", tool: "t", status: "ok" }, logLine],
      [{ ...bare, ...extra }, bare],
      [{ ...toolCall, ...extra, fields: { a: 1 }, level: "info", message: "m" }, toolCall],
      [{ ...anonymous, ...extra }, anonymous],
    ];

    for (const [input, expected] of cases) {
      const text = JSON.stringify(input);
      // Strict: an absent `userId` or `fields` is no key at all, not an `undefined` one.
      expect(parseHitchLine(text), text).toStrictEqual(expected);
    }
  });

  it("parseHitchLine refuses a durationMs that is negative or not finite", async () => {
    const { parseHitchLine } = await import("./contract");
    // Written as text: `JSON.stringify` turns Infinity into null, and `JSON.parse` reads 1e400 as it.
    const withDuration = (duration: string) =>
      JSON.stringify(toolCall).replace('"durationMs":42', `"durationMs":${duration}`);

    for (const duration of ["-1", "1e400", "-1e400"]) {
      expect(parseHitchLine(withDuration(duration)), duration).toBeNull();
    }
    expect(parseHitchLine(withDuration("0"))).toEqual({ ...toolCall, durationMs: 0 });
  });
});
